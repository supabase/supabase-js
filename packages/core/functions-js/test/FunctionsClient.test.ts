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

  describe('invoke – headers', () => {
    // Rebuild the request the way fetch would, so we see the final headers, including the
    // multipart boundary that fetch adds for FormData.
    const sentRequest = async (
      clientHeaders: Record<string, string>,
      options: Parameters<FunctionsClient['invoke']>[1]
    ) => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => 'text/plain' },
        text: () => Promise.resolve('ok'),
      })
      const client = new FunctionsClient('http://localhost', {
        headers: clientHeaders,
        customFetch: mockFetch,
      })
      await client.invoke('test-fn', options)
      const [url, init] = mockFetch.mock.calls[0]
      return new Request(url, init)
    }

    it('sends FormData as multipart even when the client has a Content-Type', async () => {
      const form = new FormData()
      form.append('name', 'Ada')

      const request = await sentRequest({ 'Content-Type': 'application/json' }, { body: form })

      expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
      expect((await request.formData()).get('name')).toBe('Ada')
    })

    it('uses the body content type over the client one', async () => {
      const request = await sentRequest({ 'content-type': 'application/json' }, { body: 'hello' })
      expect(request.headers.get('content-type')).toBe('text/plain')
    })

    it('lets an invoke Content-Type win over a client one with other casing', async () => {
      const request = await sentRequest(
        { 'content-type': 'application/json' },
        { body: 'hello', headers: { 'Content-Type': 'text/csv' } }
      )
      expect(request.headers.get('content-type')).toBe('text/csv')
    })

    it('keeps the client Content-Type when there is no body', async () => {
      const request = await sentRequest({ 'Content-Type': 'application/json' }, {})
      expect(request.headers.get('content-type')).toBe('application/json')
    })
  })

  it('setAuth replaces a lowercase authorization header in the shared headers object', () => {
    // supabase-js hands the same object to every FunctionsClient it creates.
    const shared: Record<string, string> = { authorization: 'Bearer old' }
    new FunctionsClient('http://localhost', { headers: shared }).setAuth('new')
    expect(shared).toEqual({ Authorization: 'Bearer new' })
  })
})
