import type { UploadProgressCallback } from '../types'

type Fetch = typeof fetch

/**
 * Request init as storage-js passes it down the fetch chain for an upload that wants progress.
 * Wrappers such as supabase-js's auth fetch spread `init` through, so the field reaches the
 * transport at the bottom of the chain.
 */
type UploadRequestInit = RequestInit & {
  onUploadProgress?: UploadProgressCallback
  duplex?: string
}

/**
 * Wraps a fetch so that a request carrying `onUploadProgress` is sent with `XMLHttpRequest`
 * when it is available, because `fetch` gives browsers no upload progress events.
 * Every other request goes to `baseFetch` unchanged.
 *
 * Use it as the transport at the bottom of a fetch chain (below any wrapper that adds headers),
 * so headers added by the wrappers above are still sent.
 *
 * @param baseFetch - Fetch used for everything that doesn't need upload progress. Defaults to the global fetch, resolved per call.
 * @returns Fetch-compatible function
 */
export function withUploadProgress(baseFetch?: Fetch): Fetch {
  const send: Fetch = (input, init) => (baseFetch ? baseFetch(input, init) : fetch(input, init))
  return (input, init) => {
    const onUploadProgress = (init as UploadRequestInit | undefined)?.onUploadProgress
    if (!onUploadProgress) return send(input, init)

    const rest: UploadRequestInit = { ...init }
    delete rest.onUploadProgress
    // XMLHttpRequest can't send stream bodies (sent with `duplex`), can't leave out same-origin
    // cookies (`credentials: 'omit'`), and would lose the method, body and headers of a `Request`
    // input, so those go to fetch, and the callback is called once on completion.
    if (
      typeof XMLHttpRequest !== 'undefined' &&
      (typeof input === 'string' || input instanceof URL) &&
      !rest.duplex &&
      rest.credentials !== 'omit'
    ) {
      return xhrFetch(input, rest, onUploadProgress)
    }
    return send(input, rest)
  }
}

function xhrFetch(
  input: string | URL,
  init: RequestInit,
  onUploadProgress: UploadProgressCallback
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const signal = init.signal
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const xhr = new XMLHttpRequest()
    // Honor `init.signal` like fetch does.
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.open(init.method ?? 'GET', String(input))
    // Without credentials (or 'same-origin'), XMLHttpRequest sends cookies only to the same origin, like fetch.
    xhr.withCredentials = init.credentials === 'include'
    xhr.responseType = 'arraybuffer'
    new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value))

    xhr.upload.onprogress = (event) =>
      onUploadProgress({
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : undefined,
      })
    xhr.onload = () => {
      const headers = new Headers()
      for (const line of xhr
        .getAllResponseHeaders()
        .trim()
        .split(/[\r\n]+/)) {
        const separator = line.indexOf(':')
        if (separator > 0) {
          headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
        }
      }
      // Null-body statuses (204, 205, 304) can't be constructed with a body.
      const body = [204, 205, 304].includes(xhr.status) ? null : xhr.response
      resolve(new Response(body, { status: xhr.status, statusText: xhr.statusText, headers }))
    }
    xhr.onerror = () => reject(new TypeError('Network request failed'))
    xhr.onabort = () => reject(signal?.reason ?? new TypeError('Network request aborted'))
    xhr.ontimeout = () => reject(new TypeError('Network request timed out'))

    xhr.send((init.body ?? null) as XMLHttpRequestBodyInit | null)
  })
}
