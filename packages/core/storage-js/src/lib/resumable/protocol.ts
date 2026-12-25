import { StorageApiError, StorageError, StorageUnknownError } from '../common/errors'
import { isPlainObject } from '../common/helpers'
import { validateStorageUrl } from '../common/url'
import type { ResumableUploadOptions } from '../types'

function base64(value: string) {
  let binary = ''
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function uploadMetadata(
  bucket: string,
  path: string,
  type: string,
  options: ResumableUploadOptions
) {
  const fields: Record<string, string> = {
    bucketName: bucket,
    objectName: path,
    contentType: options.contentType ?? type,
    cacheControl: options.cacheControl ?? '3600',
  }
  if (options.contentEncoding !== undefined) fields.contentEncoding = options.contentEncoding
  if (options.metadata !== undefined) {
    // Storage silently drops malformed custom metadata rather than rejecting the upload.
    try {
      if (!isPlainObject(options.metadata)) throw new TypeError()
      const json = JSON.stringify(options.metadata)
      if (!json.startsWith('{')) throw new TypeError()
      fields.metadata = json
    } catch {
      throw new StorageError('Upload metadata must be a JSON object')
    }
  }
  return Object.entries(fields)
    .map(([key, value]) => key + ' ' + base64(value))
    .join(',')
}

// Location and saved records both supply destinations for authenticated requests.
export function uploadUrl(location: string | null, endpoint: string): string {
  if (location) {
    try {
      const url = new URL(location)
      if (!url.username && !url.password) return validateStorageUrl(url.href, new URL(endpoint))
    } catch {
      // Never forward the API key, token or file to an untrusted URL.
    }
  }
  throw new StorageError('Invalid resumable upload URL')
}

export function readOffset(headers: Headers, size: number): number {
  const raw = headers.get('Upload-Offset')
  const offset = Number(raw)
  if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(offset) || offset > size) {
    throw new StorageError('Invalid Upload-Offset in resumable upload response')
  }
  return offset
}

export async function request(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit
): Promise<Headers> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, redirect: 'manual' })
  } catch (cause) {
    throw new StorageUnknownError('Resumable upload request failed', cause)
  }
  if (response.ok) return response.headers

  // tus serves plain text, including for finalization errors on the last PATCH.
  const { status } = response
  const message = (await response.text().catch(() => '')).trim() || response.statusText
  const code =
    status === 413
      ? 'EntityTooLarge'
      : status === 409 && message === 'The resource already exists'
        ? 'KeyAlreadyExists'
        : undefined
  throw new StorageApiError(message || 'HTTP ' + status, status, String(status), 'storage', code)
}

export function retryable(error: unknown, method: 'HEAD' | 'PATCH') {
  if (error instanceof StorageUnknownError) return true
  if (!(error instanceof StorageApiError)) return false
  const { status } = error
  return (
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    (method === 'PATCH' && status === 409 && !error.code)
  )
}

export function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}
