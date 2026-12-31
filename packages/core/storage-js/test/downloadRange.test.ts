import { StorageClient } from '../src/StorageClient'
import { StorageApiError, StorageError } from '../src/lib/common/errors'

const STORAGE_URL = 'http://localhost:54321/storage/v1'

const getHeader = (init: RequestInit | undefined, name: string): string | undefined => {
  const headers = init?.headers
  if (!headers) return undefined
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined
  }
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers as Record<string, string>)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

describe('StorageFileApi.download() byte ranges', () => {
  test('sends Range header for bounded byte range and handles 206 Partial Content', async () => {
    const mockFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('0123456789', {
          status: 206,
          headers: {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-9/100',
          },
        })
    )

    const baseHeaders = { apikey: 'test-key' }
    const storage = new StorageClient(STORAGE_URL, baseHeaders, mockFetch)
    const { data, error } = await storage
      .from('uploads')
      .download('video.mp4', { range: { start: 0, end: 9 } })

    expect(error).toBeNull()
    expect(data).not.toBeNull()
    expect(await data!.text()).toBe('0123456789')
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(getHeader(mockFetch.mock.calls[0][1], 'Range')).toBe('bytes=0-9')
    // Must not mutate client headers for subsequent requests
    expect(baseHeaders).toEqual({ apikey: 'test-key' })
  })

  test('sends open-ended Range header when end is omitted', async () => {
    const mockFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('tail-bytes', { status: 206 })
    )
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    const { data, error } = await storage
      .from('uploads')
      .download('archive.zip', { range: { start: 1024 } })

    expect(error).toBeNull()
    expect(await data!.text()).toBe('tail-bytes')
    expect(getHeader(mockFetch.mock.calls[0][1], 'Range')).toBe('bytes=1024-')
  })

  test('forwards Range header when using download().asStream()', async () => {
    const mockFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('magic-header', { status: 206 })
    )
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    const { data, error } = await storage
      .from('uploads')
      .download('file.parquet', { range: { start: 0, end: 11 } })
      .asStream()

    expect(error).toBeNull()
    expect(data).not.toBeNull()
    expect(getHeader(mockFetch.mock.calls[0][1], 'Range')).toBe('bytes=0-11')

    const reader = data!.getReader()
    const chunks: Uint8Array[] = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks))
    expect(text).toBe('magic-header')
  })

  test('returns StorageApiError on 416 Range Not Satisfiable', async () => {
    const mockFetch = jest.fn(
      async () =>
        new Response(JSON.stringify({ statusCode: '416', message: 'Range Not Satisfiable' }), {
          status: 416,
          headers: { 'content-type': 'application/json' },
        })
    )
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    const { data, error } = await storage
      .from('uploads')
      .download('small.txt', { range: { start: 9999, end: 10000 } })

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(StorageApiError)
    expect((error as StorageApiError).status).toBe(416)
  })

  test.each([
    { label: 'negative start', range: { start: -1, end: 10 } },
    { label: 'non-integer start', range: { start: 1.5, end: 10 } },
    { label: 'end less than start', range: { start: 20, end: 10 } },
    { label: 'non-integer end', range: { start: 0, end: 3.14 } },
  ])('returns StorageError without calling fetch for invalid range ($label)', async ({ range }) => {
    const mockFetch = jest.fn()
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    const { data, error } = await storage.from('uploads').download('file.bin', { range })

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(StorageError)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('throws StorageError for invalid range when throwOnError() is enabled', async () => {
    const mockFetch = jest.fn()
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    await expect(
      storage
        .from('uploads')
        .throwOnError()
        .download('file.bin', { range: { start: 10, end: 5 } })
    ).rejects.toBeInstanceOf(StorageError)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('omits Range header when range option is not provided', async () => {
    const mockFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('full-content', { status: 200 })
    )
    const storage = new StorageClient(STORAGE_URL, { apikey: 'test-key' }, mockFetch)

    const { error } = await storage.from('uploads').download('file.txt')

    expect(error).toBeNull()
    expect(getHeader(mockFetch.mock.calls[0][1], 'Range')).toBeUndefined()
  })
})
