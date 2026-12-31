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

    it('passes a ReadableStream body through to fetch instead of JSON-stringifying it', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'))
          controller.close()
        },
      })

      await client.invoke('test-fn', { body: stream })

      const init = mockFetch.mock.calls[0][1]
      expect(init.body).toBe(stream)
      expect(init.headers['Content-Type']).toBe('application/octet-stream')
      expect(init.duplex).toBe('half')
    })

    it('passes a ReadableStream body through when the caller sets Content-Type', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'))
          controller.close()
        },
      })

      await client.invoke('test-fn', {
        body: stream,
        headers: { 'Content-Type': 'text/plain' },
      })

      const init = mockFetch.mock.calls[0][1]
      expect(init.body).toBe(stream)
      expect(init.headers['Content-Type']).toBe('text/plain')
      expect(init.duplex).toBe('half')
    })

    it('does not add a default Content-Type when the client sets one', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', {
        customFetch: mockFetch,
        headers: { 'content-type': 'text/plain' },
      })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'))
          controller.close()
        },
      })

      await client.invoke('test-fn', { body: stream })

      const init = mockFetch.mock.calls[0][1]
      expect(init.body).toBe(stream)
      // No default 'Content-Type' alongside the client-level
      // 'content-type' — Headers would combine the two values.
      expect(init.headers['Content-Type']).toBeUndefined()
      expect(init.headers['content-type']).toBe('text/plain')
      expect(init.duplex).toBe('half')
    })

    it('hands fetch an already-aborted signal when the caller signal aborted before invoke with a timeout', async () => {
      const mockFetch = okFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'))
          controller.close()
        },
      })
      const controller = new AbortController()
      const reason = new Error('already cancelled')
      controller.abort(reason)

      await client.invoke('test-fn', { body: stream, timeout: 5000, signal: controller.signal })

      // With a timeout set, invoke swaps in its own signal and only listens
      // for future abort events, which never fire for an already-aborted
      // signal. The signal handed to fetch must still start out aborted so
      // no stream bytes can be sent before the timer fires.
      const init = mockFetch.mock.calls[0][1]
      expect(init.signal.aborted).toBe(true)
      expect(init.signal.reason).toBe(reason)
    })
  })
})
