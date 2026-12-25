import { StorageApiError, StorageError } from '../common/errors'
import type { ResumableUploadBody, ResumableUploadOptions, ResumableUploadResult } from '../types'
import { delay, readOffset, request, retryable, uploadMetadata, uploadUrl } from './protocol'
import { uploadKey, UploadRegistry } from './store'

const DEFAULT_CHUNK_SIZE = 6 * 1024 * 1024
const RETRY_DELAYS = [0, 3000, 5000, 10000, 20000]

/** One sequential request loop owns the upload, including pauses and retries. */
export class TusUpload {
  readonly id: string
  private readonly key: string
  private readonly endpoint: string
  private readonly size: number
  private readonly source: Blob | Uint8Array
  private readonly controller = new AbortController()
  private paused: Promise<void> | undefined
  private wake: (() => void) | undefined
  private needsHead = false
  private url: string | undefined
  private upsert: boolean

  constructor(
    baseUrl: string,
    private readonly bucket: string,
    private readonly path: string,
    file: ResumableUploadBody,
    private readonly options: ResumableUploadOptions,
    private readonly registry: UploadRegistry,
    private readonly fetcher: typeof fetch,
    private readonly getHeaders: () => Record<string, string>
  ) {
    this.id = options.uploadId ?? crypto.randomUUID()
    this.key = uploadKey(baseUrl, bucket, this.id)
    this.endpoint = baseUrl + '/upload/resumable' + (options.token === undefined ? '' : '/sign')
    this.source = file instanceof ArrayBuffer ? new Uint8Array(file) : file
    this.size = this.source instanceof Uint8Array ? this.source.byteLength : this.source.size
    this.upsert = options.upsert ?? false
  }

  pause() {
    if (!this.paused && !this.controller.signal.aborted) {
      this.paused = new Promise((resolve) => {
        this.wake = resolve
      })
    }
  }

  resume() {
    if (!this.paused) return
    this.needsHead = true
    this.wake?.()
    this.paused = this.wake = undefined
  }

  cancel() {
    this.controller.abort()
    this.resume()
  }

  async run(): Promise<ResumableUploadResult> {
    if (this.registry.active.has(this.key)) throw new StorageError('This upload is already running')
    this.registry.active.add(this.key)
    const { signal, chunkSize = DEFAULT_CHUNK_SIZE } = this.options
    const cancel = () => this.cancel()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    try {
      if (!Number.isSafeInteger(this.size) || typeof this.source.slice !== 'function') {
        throw new StorageError('Resumable uploads require a Blob, ArrayBuffer or Uint8Array')
      }
      if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
        throw new StorageError('chunkSize must be a positive integer')
      }
      const metadata = await this.prepare()
      return await this.transfer(metadata, chunkSize)
    } catch (error) {
      if (!this.controller.signal.aborted) throw error
      if (this.url) {
        // Termination cannot use the already aborted transfer signal.
        await Promise.allSettled([
          this.send('DELETE', this.url, AbortSignal.timeout(5000)),
          this.registry.remove(this.key),
        ])
      }
      const cancelled = new StorageError('Resumable upload cancelled')
      cancelled.name = 'AbortError'
      throw cancelled
    } finally {
      signal?.removeEventListener('abort', cancel)
      this.registry.active.delete(this.key)
    }
  }

  private async prepare() {
    if (this.options.uploadId === undefined) {
      const type =
        this.source instanceof Uint8Array
          ? 'text/plain;charset=UTF-8'
          : this.source.type || 'application/octet-stream'
      return uploadMetadata(this.bucket, this.path, type, this.options)
    }
    const record = await this.registry.read(this.key)
    if (
      !record ||
      record.id !== this.id ||
      record.bucket !== this.bucket ||
      record.path !== this.path ||
      record.size !== this.size ||
      record.signed !== (this.options.token !== undefined)
    ) {
      throw new StorageError('No matching resumable upload for this file and destination')
    }
    this.url = uploadUrl(record.url, this.endpoint)
    this.needsHead = true
    this.upsert = record.upsert
    return record.metadata
  }

  private async send(
    method: 'POST' | 'PATCH' | 'HEAD' | 'DELETE',
    url: string,
    signal: AbortSignal,
    fields: Record<string, string> = {},
    body: BodyInit | null = null
  ) {
    // Use the supplied authenticated fetch on every request, including retries.
    const headers = new Headers(this.getHeaders())
    for (const [name, value] of Object.entries(this.options.headers ?? {})) headers.set(name, value)
    headers.set('Tus-Resumable', '1.0.0')
    headers.delete('x-upsert')
    headers.delete('x-signature')
    if (this.options.token !== undefined) {
      headers.set('x-signature', this.options.token)
    } else if (this.upsert && (method === 'POST' || method === 'PATCH')) {
      headers.set('x-upsert', 'true')
    }
    for (const [name, value] of Object.entries(fields)) headers.set(name, value)
    return request(this.fetcher, url, { method, headers, signal, body })
  }

  private async create(metadata: string) {
    const headers = await this.send('POST', this.endpoint, this.controller.signal, {
      'Upload-Length': String(this.size),
      'Upload-Metadata': metadata,
    })
    if (this.size === 0 && this.committed(headers)) return this.finish(headers)
    this.url = uploadUrl(headers.get('Location'), this.endpoint)
    await this.registry.save(this.key, {
      id: this.id,
      bucket: this.bucket,
      path: this.path,
      size: this.size,
      url: this.url,
      createdAt: Date.now(),
      metadata,
      upsert: this.upsert,
      signed: this.options.token !== undefined,
    })
    return null
  }

  private committed(headers: Headers) {
    // Browsers can receive the completion IDs without being allowed to read Tus-Complete.
    return (
      headers.get('Tus-Complete') === '1' ||
      (headers.has('Supabase-Object-Id') && headers.has('Supabase-Object-Version-Id'))
    )
  }

  private async finish(headers: Headers) {
    const id = headers.get('Supabase-Object-Id')
    const versionId = headers.get('Supabase-Object-Version-Id')
    if (this.url) await this.registry.remove(this.key)
    if (!id || !versionId) {
      throw new StorageError('All bytes were received but the object commit could not be confirmed')
    }
    this.options.onProgress?.(this.size, this.size)
    return { path: this.path, fullPath: this.bucket + '/' + this.path, id, versionId }
  }

  private async transfer(metadata: string, chunkSize: number) {
    const { onProgress, retryDelays = RETRY_DELAYS, retryTimeout = 120000 } = this.options
    const { signal } = this.controller
    let offset = 0
    let retry: { attempt: number; deadline: number; error: unknown } | undefined
    let restarted = false

    for (;;) {
      while (this.paused) await this.paused
      if (signal.aborted) throw signal.reason
      if (!this.url) {
        const result = await this.create(metadata)
        if (result) return result
        continue
      }

      const method = this.needsHead || offset === this.size ? 'HEAD' : 'PATCH'
      this.needsHead = false
      const end = Math.min(this.size, offset + chunkSize)
      // The retry budget also bounds a pending resync or retransmission.
      const remaining = retry ? retry.deadline - Date.now() : 0
      if (retry && remaining <= 0) throw retry.error
      const requestSignal = retry
        ? AbortSignal.any([signal, AbortSignal.timeout(remaining)])
        : signal
      let headers: Headers
      try {
        headers =
          method === 'HEAD'
            ? await this.send('HEAD', this.url, requestSignal)
            : await this.send(
                'PATCH',
                this.url,
                requestSignal,
                {
                  'Upload-Offset': String(offset),
                  'Content-Type': 'application/offset+octet-stream',
                },
                this.source.slice(offset, end)
              )
      } catch (error) {
        if (signal.aborted) throw error
        if (retry && requestSignal.aborted) throw retry.error
        if (error instanceof StorageApiError && (error.status === 404 || error.status === 410)) {
          await this.registry.remove(this.key)
          this.url = undefined
          // A new URL that is immediately gone usually indicates a misconfigured proxy.
          // Do not create an unbounded series of resources without making progress.
          if (restarted) throw error
          restarted = true
          retry = undefined
          offset = 0
          onProgress?.(0, this.size)
          continue
        }
        if (!retryable(error, method)) throw error
        retry ??= { attempt: 0, deadline: Date.now() + retryTimeout, error }
        retry.error = error
        const wait = retryDelays[retry.attempt++]
        if (wait === undefined || Date.now() + wait >= retry.deadline) throw error
        this.needsHead = true
        if (wait) await delay(wait, signal)
        continue
      }

      if (signal.aborted) throw signal.reason
      offset = readOffset(headers, this.size)
      if (method === 'PATCH') {
        if (offset !== end) throw new StorageError('Unexpected offset after uploading a chunk')
        retry = undefined
        restarted = false
      } else if (headers.get('Upload-Length') !== String(this.size)) {
        throw new StorageError('Resumable upload length does not match the file')
      }
      // A lost final response is resolved by HEAD. A full byte count alone
      // does not prove that Storage committed the object.
      if (offset === this.size && (method === 'HEAD' || this.committed(headers))) {
        return this.finish(headers)
      }
      if (offset < this.size) onProgress?.(offset, this.size)
    }
  }
}
