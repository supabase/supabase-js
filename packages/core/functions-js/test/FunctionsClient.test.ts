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

  describe('invoke – caller signal when timeout is also set', () => {
    // Behaves like fetch against a server: rejects right away if the signal is
    // already aborted. Otherwise it answers immediately, or, with `pending`,
    // waits until the signal aborts. Records whether the signal was aborted at
    // call time.
    const abortAwareFetch = ({ pending = false } = {}) => {
      const abortedAtCall: boolean[] = []
      const fetch = jest.fn((_url: string, init: RequestInit) => {
        const signal = init.signal as AbortSignal
        abortedAtCall.push(signal.aborted)
        if (signal.aborted) {
          return Promise.reject(signal.reason)
        }
        if (!pending) {
          return Promise.resolve({
            ok: true,
            headers: { get: () => 'application/json' },
            json: () => Promise.resolve({ ok: true }),
          })
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        })
      })
      return { fetch, abortedAtCall }
    }

    it('does not send the request when the signal is already aborted', async () => {
      const { fetch: mockFetch, abortedAtCall } = abortAwareFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch as any })
      const controller = new AbortController()
      controller.abort()

      const { data, error } = await client.invoke('test-fn', {
        timeout: 5000,
        signal: controller.signal,
      })

      expect(abortedAtCall).toEqual([true])
      expect(data).toBeNull()
      expect(error).not.toBeNull()
    })

    it('forwards the abort reason of an already-aborted signal', async () => {
      const { fetch: mockFetch } = abortAwareFetch()
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch as any })
      const controller = new AbortController()
      const reason = new Error('cancelled by caller')
      controller.abort(reason)

      await client.invoke('test-fn', { timeout: 5000, signal: controller.signal })

      const [, init] = mockFetch.mock.calls[0]
      expect((init.signal as AbortSignal).reason).toBe(reason)
    })

    it('forwards the abort reason when the signal aborts during the request', async () => {
      const { fetch: mockFetch } = abortAwareFetch({ pending: true })
      const client = new FunctionsClient('http://localhost', { customFetch: mockFetch as any })
      const controller = new AbortController()
      const reason = new Error('cancelled by caller')

      const result = client.invoke('test-fn', { timeout: 5000, signal: controller.signal })
      controller.abort(reason)
      const { data, error } = await result

      const [, init] = mockFetch.mock.calls[0]
      expect((init.signal as AbortSignal).reason).toBe(reason)
      expect(data).toBeNull()
      expect(error).not.toBeNull()
    })
  })
})
