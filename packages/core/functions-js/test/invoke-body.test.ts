import { FunctionsClient } from '../src/index'

describe('FunctionsClient invoke request bodies', () => {
  const bytes = new Uint8Array([9, 1, 2, 3, 9])

  it.each([
    ['Uint8Array view', bytes.subarray(1, 4)],
    ['DataView', new DataView(bytes.buffer, 1, 3)],
    ['Node Buffer', Buffer.from([1, 2, 3])],
  ])('sends a %s as bytes', async (_name, body) => {
    const customFetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init)
      expect(request.headers.get('content-type')).toBe('application/octet-stream')
      expect(Array.from(new Uint8Array(await request.arrayBuffer()))).toEqual([1, 2, 3])
      return new Response('ok')
    })
    const client = new FunctionsClient('http://localhost', { customFetch })
    const result = await client.invoke('test', { body })
    expect(result.error).toBeNull()
    expect(customFetch).toHaveBeenCalledTimes(1)
  })

  it('preserves a caller-supplied content type for a byte view', async () => {
    const customFetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init)
      expect(request.headers.get('content-type')).toBe('image/png')
      expect(Array.from(new Uint8Array(await request.arrayBuffer()))).toEqual([1, 2, 3])
      return new Response('ok')
    })
    const client = new FunctionsClient('http://localhost', { customFetch })
    const result = await client.invoke('test', {
      body: bytes.subarray(1, 4),
      headers: { 'content-type': 'image/png' },
    })
    expect(result.error).toBeNull()
    expect(customFetch).toHaveBeenCalledTimes(1)
  })

  it('continues to serialize ordinary objects as JSON', async () => {
    const customFetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init)
      expect(request.headers.get('content-type')).toBe('application/json')
      expect(await request.json()).toEqual({ value: 1 })
      return new Response('ok')
    })
    const client = new FunctionsClient('http://localhost', { customFetch })
    expect((await client.invoke('test', { body: { value: 1 } })).error).toBeNull()
    expect(customFetch).toHaveBeenCalledTimes(1)
  })
})
