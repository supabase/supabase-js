import { StorageApiError, StorageError } from '../common/errors'
import type { ResumableUploadBody, ResumableUploadOptions, ResumableUploadResult } from '../types'
import { delay, readOffset, request, retryable, uploadMetadata, uploadUrl } from './protocol'
import { UploadRegistry } from './store'

const DEFAULT_CHUNK_SIZE = 6 * 1024 * 1024
const RETRY_DELAYS = [0, 3000, 5000, 10000, 20000]
const activeUploads = new Set<string>()

/** One sequential request loop owns the upload, including pauses and retries. */
export class TusUpload {
  readonly id: string
  private key = ''
  private readonly endpoint: string
  private readonly size: number
  private readonly source: Blob | Uint8Array
  private readonly controller = new AbortController()
  private task?: Promise<ResumableUploadResult>
  private cancellation?: Promise<void>
  private paused: Promise<void> | undefined
  private wake: (() => void) | undefined
  private needsHead = false
  private url: string | undefined
  private upsert: boolean

  constructor(
    private readonly baseUrl: string,
    private readonly bucket: string,
    private readonly path: string,
    file: ResumableUploadBody,
    private readonly options: ResumableUploadOptions,
    private readonly registry: UploadRegistry,
    private readonly fetcher: typeof fetch,
    private readonly getHeaders: () => Record<string, string>
  ) {
    this.id = options.uploadId ?? globalThis.crypto?.randomUUID?.() ?? ''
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
    this.needsHead = this.url !== undefined
    this.wake?.()
    this.paused = this.wake = undefined
  }

  cancel() {
    this.controller.abort()
    this.resume()
    return (this.cancellation ??= this.discardAfterFailure())
  }

  private async discardAfterFailure() {
    try {
      await this.task
    } catch {
      // Active cancellation already terminates in start(). After a failure the
      // handle must reacquire ownership before touching the saved upload.
      if (!this.url) return
      await this.withLock(async () => {
        const record = await this.registry.read(this.key)
        if (record?.url === this.url) await this.terminate()
      })
    }
  }

  run() {
    return (this.task = this.execute())
  }

  private async execute(): Promise<ResumableUploadResult> {
    if (this.options.uploadId === undefined && !this.id) {
      throw new StorageError('Creating a resumable upload requires crypto.randomUUID()')
    }
    this.key = await this.registry.key(this.baseUrl, this.bucket, this.id)
    const result = await this.withLock(() => this.start())
    if (!result) throw new StorageError('This upload is already running')
    return result
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (activeUploads.has(this.key)) return
    activeUploads.add(this.key)
    try {
      // The same IndexedDB record can also be opened in another tab.
      let entered = false
      try {
        if (typeof window !== 'undefined' && window.navigator?.locks) {
          return await window.navigator.locks.request(
            'supabase.tus:' + this.id,
            { ifAvailable: true },
            (lock) => {
              if (!lock) return
              entered = true
              return operation()
            }
          )
        }
      } catch (error) {
        // Sandboxed frames can deny access to both Web Locks and IndexedDB.
        // Only fall back before starting a transfer, never replay a failed one.
        if (entered || !(error instanceof DOMException && error.name === 'SecurityError'))
          throw error
      }
      return await operation()
    } finally {
      activeUploads.delete(this.key)
    }
  }

  private async start(): Promise<ResumableUploadResult> {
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
      await this.terminate()
      const cancelled = new StorageError('Resumable upload cancelled')
      cancelled.name = 'AbortError'
      throw cancelled
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }

  private async terminate() {
    if (!this.url) return
    // Termination cannot use the already aborted transfer signal.
    const url = this.url
    this.url = undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      await Promise.allSettled([
        this.send('DELETE', url, controller.signal),
        this.registry.remove(this.key),
      ])
    } finally {
      clearTimeout(timer)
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
    const headers = new Headers(this.getHeaders())
    // The Storage tus preflight allows Authorization and apikey, but not the
    // SDK's default X-Client-Info. Explicit upload headers still take precedence.
    if (typeof location !== 'undefined' && new URL(url).origin !== location.origin) {
      headers.delete('x-client-info')
    }
    for (const [name, value] of Object.entries(this.options.headers ?? {})) headers.set(name, value)
    // Resolve the account and its credentials together for every request, including retries.
    if (this.key !== (await this.registry.key(this.baseUrl, this.bucket, this.id, headers))) {
      throw new StorageError('The account changed during the resumable upload')
    }
    if (signal.aborted) throw signal.reason
    headers.set('Tus-Resumable', '1.0.0')
    for (const name of [
      'x-upsert',
      'x-signature',
      'Upload-Offset',
      'Upload-Length',
      'Upload-Metadata',
      'Content-Type',
      'Content-Length',
    ]) {
      headers.delete(name)
    }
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
    try {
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
    } catch (error) {
      await this.terminate()
      throw error
    }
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
    if (this.url) {
      this.url = undefined
      await this.registry.remove(this.key)
    }
    if (!id || !versionId) {
      throw new StorageError('All bytes were received but the object commit could not be confirmed')
    }
    void this.reportProgress(this.size)
    return { path: this.path, fullPath: this.bucket + '/' + this.path, id, versionId }
  }

  // Listeners observe server progress. Their errors cannot undo a committed upload.
  private async reportProgress(offset: number) {
    try {
      await this.options.onProgress?.(offset, this.size)
    } catch (error) {
      console.error('Resumable upload progress callback failed', error)
    }
  }

  private async transfer(metadata: string, chunkSize: number) {
    const { retryDelays = RETRY_DELAYS, retryTimeout = 120000 } = this.options
    const { signal } = this.controller
    let offset = 0
    let retry: { attempt: number; deadline: number; error: unknown } | undefined
    let lastExpiredOffset = -1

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
      const deadline = retry ? new AbortController() : undefined
      const abort = () => deadline?.abort()
      const timer = deadline ? setTimeout(abort, remaining) : undefined
      if (deadline) signal.addEventListener('abort', abort, { once: true })
      const requestSignal = deadline?.signal ?? signal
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
          // Replaying the same prefix on every replacement is not progress.
          if (offset <= lastExpiredOffset) throw error
          lastExpiredOffset = offset
          retry = undefined
          offset = 0
          void this.reportProgress(0)
          continue
        }
        if (error instanceof StorageApiError && error.code === 'KeyAlreadyExists') {
          this.url = undefined
          await this.registry.remove(this.key)
        }
        if (!retryable(error, method)) throw error
        retry ??= { attempt: 0, deadline: Date.now() + retryTimeout, error }
        retry.error = error
        const wait = retryDelays[retry.attempt++]
        if (wait === undefined || Date.now() + wait >= retry.deadline) throw error
        this.needsHead = true
        if (wait) await delay(wait, signal)
        continue
      } finally {
        clearTimeout(timer)
        if (deadline) signal.removeEventListener('abort', abort)
      }

      if (signal.aborted) throw signal.reason
      offset = readOffset(headers, this.size)
      if (method === 'PATCH') {
        if (offset !== end) throw new StorageError('Unexpected offset after uploading a chunk')
      } else if (headers.get('Upload-Length') !== String(this.size)) {
        throw new StorageError('Resumable upload length does not match the file')
      }
      // A HEAD can confirm the entire previous PATCH even if its response was lost.
      // A partial or unchanged offset still belongs to the same retry budget.
      if (offset >= end) retry = undefined
      // A lost final response is resolved by HEAD. A full byte count alone
      // does not prove that Storage committed the object.
      if (offset === this.size && (method === 'HEAD' || this.committed(headers))) {
        return this.finish(headers)
      }
      if (offset < this.size) void this.reportProgress(offset)
    }
  }
}
