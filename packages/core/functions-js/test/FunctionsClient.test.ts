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
    const okFetch = () =>
      jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ ok: true }),
      })

    it('passes a ReadableStream body through instead of JSON-encoding it', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'))
          controller.close()
        },
      })

      const { error } = await client.invoke('test-fn', { body: stream })

      expect(error).toBeNull()
      const init = mockFetch.mock.calls[0][1]
      expect(init.body).toBe(stream)
      expect(init.duplex).toBe('half')
      expect(init.headers['Content-Type']).toBe('application/octet-stream')
    })

    it('passes a ReadableStream body through when a Content-Type is supplied', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close()
        },
      })

      const { error } = await client.invoke('test-fn', {
        body: stream,
        headers: { 'Content-Type': 'text/plain' },
      })

      expect(error).toBeNull()
      const init = mockFetch.mock.calls[0][1]
      expect(init.body).toBe(stream)
      expect(init.duplex).toBe('half')
      expect(init.headers['Content-Type']).toBe('text/plain')
    })
  })
})
