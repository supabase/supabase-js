import { FunctionsClient } from '../src/index'

describe('FunctionsClient', () => {
  describe('invoke – abort listener cleanup when timeout + signal are both set', () => {
    it('removes the listener from the caller signal after a successful invoke', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ ok: true }),
      })

      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const controller = new AbortController()

      const addSpy = jest.spyOn(controller.signal, 'addEventListener')
      const removeSpy = jest.spyOn(controller.signal, 'removeEventListener')

      await client.invoke('test-fn', { timeout: 5000, signal: controller.signal })

      const addedFn = addSpy.mock.calls.find(([event]) => event === 'abort')?.[1]
      const removedFn = removeSpy.mock.calls.find(([event]) => event === 'abort')?.[1]

      expect(addedFn).toBeDefined()
      expect(addedFn).toBe(removedFn)
    })

    it('removes the listener from the caller signal after a failed invoke', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 500,
        headers: { get: () => null },
        text: () => Promise.resolve('Internal Server Error'),
      })

      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const controller = new AbortController()

      const addSpy = jest.spyOn(controller.signal, 'addEventListener')
      const removeSpy = jest.spyOn(controller.signal, 'removeEventListener')

      await client.invoke('test-fn', { timeout: 5000, signal: controller.signal })

      const addedFn = addSpy.mock.calls.find(([event]) => event === 'abort')?.[1]
      const removedFn = removeSpy.mock.calls.find(([event]) => event === 'abort')?.[1]

      expect(addedFn).toBeDefined()
      expect(addedFn).toBe(removedFn)
    })
  })

  describe('invoke – ReadableStream body', () => {
    const okResponse = () => ({
      ok: true,
      headers: { get: () => 'application/json' },
      json: () => Promise.resolve({ ok: true }),
    })

    const makeStream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('chunk'))
          controller.close()
        },
      })

    it('sends the stream as-is with duplex: half', async () => {
      const mockFetch = jest.fn().mockResolvedValue(okResponse())
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = makeStream()

      await client.invoke('test-fn', { body: stream })

      const [, init] = mockFetch.mock.calls[0]
      expect(init.body).toBe(stream)
      expect(init.duplex).toBe('half')
      expect(init.headers['Content-Type']).toBe('application/octet-stream')
    })

    it('keeps the caller Content-Type and does not JSON-encode the stream', async () => {
      const mockFetch = jest.fn().mockResolvedValue(okResponse())
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = makeStream()

      await client.invoke('test-fn', { body: stream, headers: { 'content-type': 'text/csv' } })

      const [, init] = mockFetch.mock.calls[0]
      expect(init.body).toBe(stream)
      expect(init.duplex).toBe('half')
      expect(init.headers['content-type']).toBe('text/csv')
      expect(init.headers['Content-Type']).toBeUndefined()
    })

    it('does not set duplex for other bodies', async () => {
      const mockFetch = jest.fn().mockResolvedValue(okResponse())
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })

      await client.invoke('test-fn', { body: { name: 'test' } })

      const [, init] = mockFetch.mock.calls[0]
      expect(init.body).toBe('{"name":"test"}')
      expect(init).not.toHaveProperty('duplex')
    })
  })
})
