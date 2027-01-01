import { FunctionsClient } from '../src/index'
import { FunctionRegion } from '../src/types'

describe('FunctionsClient', () => {
  describe('invoke – region', () => {
    it('sends eu-central-2 as the x-region header and forceFunctionRegion parameter', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve({}),
      })
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch })

      await client.invoke('test-fn', { region: FunctionRegion.EuCentral2 })

      const [url, init] = mockFetch.mock.calls[0]
      expect(FunctionRegion.EuCentral2).toBe('eu-central-2')
      expect(String(url)).toContain('forceFunctionRegion=eu-central-2')
      expect(init.headers['x-region']).toBe('eu-central-2')
    })
  })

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

  describe('invoke – case-insensitive header precedence', () => {
    const responseWith = (body = 'ok') => jest.fn().mockResolvedValue(new Response(body))

    test('invoke-level authorization overrides a differently-cased client header', async () => {
      const mockFetch = responseWith()
      const client = new FunctionsClient('http://localhost', {
        headers: { Authorization: 'Bearer client-token' },
        customFetch: mockFetch,
      })

      await client.invoke('test-fn', {
        headers: { authorization: 'Bearer invoke-token' },
      })

      const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
      const authHeaders = Object.entries(headers).filter(
        ([key]) => key.toLowerCase() === 'authorization'
      )
      expect(authHeaders).toEqual([['authorization', 'Bearer invoke-token']])
    })

    test('client content-type is not duplicated or overridden by the default JSON type', async () => {
      const mockFetch = responseWith()
      const client = new FunctionsClient('http://localhost', {
        headers: { 'content-type': 'application/vnd.api+json' },
        customFetch: mockFetch,
      })

      await client.invoke('test-fn', { body: { a: 1 } })

      const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
      const contentTypeHeaders = Object.entries(headers).filter(
        ([key]) => key.toLowerCase() === 'content-type'
      )
      expect(contentTypeHeaders).toEqual([['content-type', 'application/vnd.api+json']])
      expect(mockFetch.mock.calls[0][1].body).toBe('{"a":1}')
    })

    test('invoke-level content-type overrides a differently-cased client header', async () => {
      const mockFetch = responseWith()
      const client = new FunctionsClient('http://localhost', {
        headers: { 'Content-Type': 'text/plain' },
        customFetch: mockFetch,
      })

      await client.invoke('test-fn', {
        body: { a: 1 },
        headers: { 'content-type': 'application/json' },
      })

      const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
      const contentTypeHeaders = Object.entries(headers).filter(
        ([key]) => key.toLowerCase() === 'content-type'
      )
      expect(contentTypeHeaders).toEqual([['content-type', 'application/json']])
    })

    test('setAuth replaces an existing lowercase authorization header', async () => {
      const mockFetch = responseWith()
      const client = new FunctionsClient('http://localhost', {
        headers: { authorization: 'Bearer old-token' },
        customFetch: mockFetch,
      })

      client.setAuth('new-token')
      await client.invoke('test-fn')

      const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
      const authHeaders = Object.entries(headers).filter(
        ([key]) => key.toLowerCase() === 'authorization'
      )
      expect(authHeaders).toEqual([['Authorization', 'Bearer new-token']])
    })
  })
})
