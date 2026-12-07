import { StorageClient } from '../src/index'
import { StorageApiError, StorageUnknownError } from '../src/lib/common/errors'
import { withUploadProgress } from '../src/lib/common/uploadProgress'
import { Readable } from 'node:stream'

/**
 * Minimal XMLHttpRequest stand-in: records the request, reports progress for the body,
 * then answers with the configured response (or a network error).
 */
export class FakeXMLHttpRequest {
  static instances: FakeXMLHttpRequest[] = []
  static response: { status: number; body: string; headers: string } | 'network-error'

  method = ''
  url = ''
  responseType = ''
  withCredentials = false
  requestHeaders: Record<string, string> = {}
  body: unknown
  status = 0
  statusText = ''
  response: ArrayBuffer | null = null
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  ontimeout: (() => void) | null = null
  private responseHeaders = ''

  constructor() {
    FakeXMLHttpRequest.instances.push(this)
  }

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  setRequestHeader(key: string, value: string) {
    this.requestHeaders[key.toLowerCase()] = value
  }

  getAllResponseHeaders() {
    return this.responseHeaders
  }

  private timer: ReturnType<typeof setTimeout> | undefined

  abort() {
    clearTimeout(this.timer)
    this.onabort?.()
  }

  send(body: unknown) {
    this.body = body
    this.timer = setTimeout(() => {
      for (const loaded of [40, 100]) {
        this.upload.onprogress?.({ loaded, total: 100, lengthComputable: true } as ProgressEvent)
      }
      const reply = FakeXMLHttpRequest.response
      if (reply === 'network-error') {
        this.onerror?.()
        return
      }
      this.status = reply.status
      this.responseHeaders = reply.headers
      this.response = new TextEncoder().encode(reply.body).buffer as ArrayBuffer
      this.onload?.()
    }, 0)
  }
}

const OK_BODY = JSON.stringify({ Id: 'object-id', Key: 'bucket/sample.bin' })
const JSON_HEADERS = 'content-type: application/json\r\nx-request-id: abc\r\n'
const okResponse = () => new Response(OK_BODY, { headers: { 'content-type': 'application/json' } })

describe.each(['upload', 'update', 'signed'] as const)('%s with onUploadProgress', (operation) => {
  const originalFetch = globalThis.fetch
  let globalFetch: jest.MockedFunction<typeof fetch>

  beforeEach(() => {
    FakeXMLHttpRequest.instances = []
    FakeXMLHttpRequest.response = { status: 200, body: OK_BODY, headers: JSON_HEADERS }
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    globalFetch = jest.fn().mockImplementation(async () => okResponse())
    globalThis.fetch = globalFetch
  })

  afterEach(() => {
    delete (globalThis as any).XMLHttpRequest
    globalThis.fetch = originalFetch
  })

  function upload(
    files: ReturnType<StorageClient['from']>,
    body: Parameters<ReturnType<StorageClient['from']>['upload']>[1],
    options: object
  ) {
    return operation === 'signed'
      ? files.uploadToSignedUrl('sample.bin', 'upload-token', body, options)
      : files[operation]('sample.bin', body, options)
  }

  const defaultClient = () =>
    new StorageClient('http://localhost/storage/v1', { apikey: 'key' }).from('bucket')

  describe('default transport', () => {
    test('sends with XMLHttpRequest and reports progress', async () => {
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), new Blob(['upload payload']), {
        onUploadProgress,
        upsert: true,
      })

      expect(result.error).toBeNull()
      expect(result.data).toMatchObject({ path: 'sample.bin', fullPath: 'bucket/sample.bin' })
      expect(globalFetch).not.toHaveBeenCalled()
      expect(onUploadProgress.mock.calls).toEqual([
        [{ loaded: 40, total: 100 }],
        [{ loaded: 100, total: 100 }],
      ])

      const [xhr] = FakeXMLHttpRequest.instances
      expect(xhr.method).toBe(operation === 'upload' ? 'POST' : 'PUT')
      expect(xhr.url).toBe(
        operation === 'signed'
          ? 'http://localhost/storage/v1/object/upload/sign/bucket/sample.bin?token=upload-token'
          : 'http://localhost/storage/v1/object/bucket/sample.bin'
      )
      expect(xhr.requestHeaders).toMatchObject({
        apikey: 'key',
        // update() is a PUT, which never sends x-upsert
        ...(operation !== 'update' && { 'x-upsert': 'true' }),
      })
      expect(xhr.body).toBeInstanceOf(FormData)
    })

    test('sends raw bodies with their headers', async () => {
      const result = await upload(defaultClient(), new Uint8Array([1, 2, 3]), {
        onUploadProgress: jest.fn(),
        contentType: 'application/octet-stream',
        metadata: { a: 1 },
      })

      expect(result.error).toBeNull()
      const [xhr] = FakeXMLHttpRequest.instances
      expect(xhr.body).toEqual(new Uint8Array([1, 2, 3]))
      expect(xhr.requestHeaders).toMatchObject({
        'content-type': 'application/octet-stream',
        'cache-control': 'max-age=3600',
        'x-metadata': expect.any(String),
      })
    })

    test('maps an error response to StorageApiError', async () => {
      FakeXMLHttpRequest.response = {
        status: 400,
        body: JSON.stringify({ statusCode: '409', error: 'Duplicate', message: 'already exists' }),
        headers: JSON_HEADERS,
      }
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), new Blob(['x']), { onUploadProgress })

      expect(result.data).toBeNull()
      expect(result.error).toBeInstanceOf(StorageApiError)
      expect(result.error).toMatchObject({ message: 'already exists', status: 400 })
    })

    test('reports the bytes sent even when the server then rejects the upload', async () => {
      FakeXMLHttpRequest.response = {
        status: 403,
        body: JSON.stringify({ statusCode: '403', message: 'new row violates row-level security' }),
        headers: JSON_HEADERS,
      }
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), new Blob(['x']), { onUploadProgress })

      expect(result.error).toMatchObject({ status: 403 })
      expect(onUploadProgress).toHaveBeenLastCalledWith({ loaded: 100, total: 100 })
    })

    test('logs an error thrown by the callback and finishes the upload', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
      const thrown = new Error('progress bar unmounted')

      const result = await upload(defaultClient(), new Blob(['x']), {
        onUploadProgress: () => {
          throw thrown
        },
      })

      expect(result.error).toBeNull()
      expect(consoleError).toHaveBeenCalledWith(thrown)
      consoleError.mockRestore()
    })

    test('maps a network failure to StorageUnknownError', async () => {
      FakeXMLHttpRequest.response = 'network-error'

      const result = await upload(defaultClient(), new Blob(['x']), {
        onUploadProgress: jest.fn(),
      })

      expect(result.data).toBeNull()
      expect(result.error).toBeInstanceOf(StorageUnknownError)
    })

    test('uses fetch when onUploadProgress is not set', async () => {
      const result = await upload(defaultClient(), new Blob(['x']), {})

      expect(result.error).toBeNull()
      expect(globalFetch).toHaveBeenCalledTimes(1)
      expect(FakeXMLHttpRequest.instances).toHaveLength(0)
    })
  })

  describe('without upload progress events, calls the callback once on completion', () => {
    test('stream bodies, which XMLHttpRequest cannot send', async () => {
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), Readable.from([Buffer.from('x')]), {
        onUploadProgress,
      })

      expect(result.error).toBeNull()
      expect(globalFetch).toHaveBeenCalledTimes(1)
      expect(FakeXMLHttpRequest.instances).toHaveLength(0)
      expect(onUploadProgress.mock.calls).toEqual([[{ loaded: 0, total: undefined }]])
    })

    test('where XMLHttpRequest is not available', async () => {
      delete (globalThis as any).XMLHttpRequest
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), new Blob(['12345']), { onUploadProgress })

      expect(result.error).toBeNull()
      expect(globalFetch).toHaveBeenCalledTimes(1)
      expect(onUploadProgress.mock.calls).toEqual([[{ loaded: 5, total: 5 }]])
    })

    test('with a custom fetch, which is kept', async () => {
      const customFetch = jest.fn().mockImplementation(async () => okResponse())
      const files = new StorageClient('http://localhost/storage/v1', {}, customFetch).from('bucket')
      const onUploadProgress = jest.fn()

      const result = await upload(files, new Uint8Array(8), { onUploadProgress })

      expect(result.error).toBeNull()
      expect(customFetch).toHaveBeenCalledTimes(1)
      expect(FakeXMLHttpRequest.instances).toHaveLength(0)
      expect(onUploadProgress.mock.calls).toEqual([[{ loaded: 8, total: 8 }]])
    })

    test('logs an error thrown by the callback and keeps the successful result', async () => {
      delete (globalThis as any).XMLHttpRequest
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)

      const result = await upload(defaultClient(), new Blob(['x']), {
        onUploadProgress: () => {
          throw new Error('boom')
        },
      })

      expect(result.error).toBeNull()
      expect(result.data).toMatchObject({ path: 'sample.bin' })
      expect(consoleError).toHaveBeenCalledTimes(1)
      consoleError.mockRestore()
    })

    test('not on failure', async () => {
      delete (globalThis as any).XMLHttpRequest
      globalFetch.mockImplementation(async () => new Response('{}', { status: 500 }))
      const onUploadProgress = jest.fn()

      const result = await upload(defaultClient(), new Blob(['x']), { onUploadProgress })

      expect(result.error).not.toBeNull()
      expect(onUploadProgress).not.toHaveBeenCalled()
    })
  })
})

describe('withUploadProgress', () => {
  afterEach(() => {
    delete (globalThis as any).XMLHttpRequest
  })

  test('keeps headers added by wrappers above it', async () => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    FakeXMLHttpRequest.instances = []
    FakeXMLHttpRequest.response = { status: 200, body: OK_BODY, headers: JSON_HEADERS }
    const transport = withUploadProgress(jest.fn())
    const authWrapper: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', 'Bearer user-jwt')
      return transport(input, { ...init, headers })
    }

    await authWrapper('http://localhost/upload', {
      method: 'POST',
      body: 'x',
      onUploadProgress: jest.fn(),
    } as RequestInit)

    expect(FakeXMLHttpRequest.instances[0].requestHeaders.authorization).toBe('Bearer user-jwt')
  })

  test('aborts the request when init.signal aborts, like fetch', async () => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    FakeXMLHttpRequest.response = { status: 200, body: OK_BODY, headers: JSON_HEADERS }
    const controller = new AbortController()
    const request = withUploadProgress()('http://localhost/upload', {
      method: 'POST',
      body: 'x',
      signal: controller.signal,
      onUploadProgress: jest.fn(),
    } as RequestInit)

    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('rejects at once for an already aborted signal', async () => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    FakeXMLHttpRequest.instances = []

    const request = withUploadProgress()('http://localhost/upload', {
      method: 'POST',
      signal: AbortSignal.abort(),
      onUploadProgress: jest.fn(),
    } as RequestInit)

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(FakeXMLHttpRequest.instances).toHaveLength(0)
  })

  test.each([
    ['include', true],
    ['same-origin', false],
    [undefined, false],
  ] as const)('sends credentials %s like fetch', async (credentials, withCredentials) => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    FakeXMLHttpRequest.instances = []
    FakeXMLHttpRequest.response = { status: 200, body: OK_BODY, headers: JSON_HEADERS }

    await withUploadProgress(jest.fn())('http://localhost/upload', {
      method: 'POST',
      body: 'x',
      credentials,
      onUploadProgress: jest.fn(),
    } as RequestInit)

    expect(FakeXMLHttpRequest.instances[0].withCredentials).toBe(withCredentials)
  })

  test.each<[string, RequestInfo, RequestInit]>([
    ['a Request input', new Request('http://localhost/upload', { method: 'POST', body: 'x' }), {}],
    [
      'credentials: omit',
      'http://localhost/upload',
      { method: 'POST', body: 'x', credentials: 'omit' },
    ],
  ])('sends %s with the base fetch', async (_, request, init) => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    FakeXMLHttpRequest.instances = []
    const base = jest.fn().mockResolvedValue(new Response('ok'))

    await withUploadProgress(base)(request, { ...init, onUploadProgress: jest.fn() } as RequestInit)

    expect(FakeXMLHttpRequest.instances).toHaveLength(0)
    expect(base).toHaveBeenCalledWith(request, init)
  })

  test('passes other requests to the base fetch unchanged', async () => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
    const base = jest.fn().mockResolvedValue(new Response('ok'))
    const init = { method: 'GET' }

    await withUploadProgress(base)('http://localhost/x', init)

    expect(base).toHaveBeenCalledWith('http://localhost/x', init)
  })
})
