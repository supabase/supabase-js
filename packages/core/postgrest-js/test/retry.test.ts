import PostgrestClient from '../src/PostgrestClient'

describe('Automatic Retries', () => {
  let fetchMock: jest.Mock

  beforeEach(() => {
    fetchMock = jest.fn()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  /**
   * Helper to run async code with fake timers
   */
  async function runWithTimers<T>(promise: PromiseLike<T>): Promise<T> {
    let result: T | undefined
    let error: Error | undefined
    let resolved = false

    promise.then(
      (r) => {
        result = r
        resolved = true
      },
      (e) => {
        error = e
        resolved = true
      }
    )

    // Keep advancing timers until promise resolves
    while (!resolved) {
      await jest.advanceTimersByTimeAsync(100)
    }

    if (error) throw error
    return result as T
  }

  describe('default retry behavior', () => {
    it('should retry GET requests on 520 errors by default', async () => {
      // First two calls return 520, third succeeds
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 520,
          statusText: 'Origin Error',
          text: () => Promise.resolve('Cloudflare timeout'),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 520,
          statusText: 'Origin Error',
          text: () => Promise.resolve('Cloudflare timeout'),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve(JSON.stringify([{ id: 1, name: 'test' }])),
          headers: new Headers(),
        })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).toBeNull()
      expect(result.data).toEqual([{ id: 1, name: 'test' }])
      expect(fetchMock).toHaveBeenCalledTimes(3)

      // Verify X-Retry-Count header was sent on retries
      const [, firstRetryCall] = fetchMock.mock.calls
      const firstRetryHeaders = firstRetryCall[1].headers as Record<string, string>
      expect(firstRetryHeaders['X-Retry-Count']).toBe('1')

      const [, , secondRetryCall] = fetchMock.mock.calls
      const secondRetryHeaders = secondRetryCall[1].headers as Record<string, string>
      expect(secondRetryHeaders['X-Retry-Count']).toBe('2')
    })

    it('should NOT retry POST requests even on 520 errors', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').insert({ name: 'test' }))

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    it('should NOT retry on non-520 errors', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('Server error'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    it('should stop retrying after max retries (default 3)', async () => {
      // All calls return 520
      fetchMock.mockResolvedValue({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(4) // 1 initial + 3 retries
    })
  })

  describe('disabling retries', () => {
    it('should not retry when retry is set to false globally', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', {
        fetch: fetchMock,
        retry: false,
      })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    it('should not retry when retry is set to false per-request', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select().retry(false))

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    it('per-request retry(false) should override global retry(true)', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      // Global: retries enabled (default)
      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select().retry(false))

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries due to per-request override
    })

    it('per-request retry(true) should override global retry(false)', async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 520,
          statusText: 'Origin Error',
          text: () => Promise.resolve('Cloudflare timeout'),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve(JSON.stringify([{ id: 1 }])),
          headers: new Headers(),
        })

      // Global: retries disabled
      const client = new PostgrestClient('http://localhost:3000', {
        fetch: fetchMock,
        retry: false,
      })
      const result = await runWithTimers(client.from('users').select().retry(true))

      expect(result.error).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(2) // Retried once due to per-request override
    })
  })

  describe('exponential backoff', () => {
    it('should use exponential backoff delays', async () => {
      let delaysSeen: number[] = []
      const originalSleep = globalThis.setTimeout
      jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn, delay) => {
        delaysSeen.push(delay as number)
        return originalSleep(fn, 0) // Run immediately for testing
      })

      // All calls return 520 to trigger retries
      fetchMock.mockResolvedValue({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await runWithTimers(client.from('users').select())

      // Verify exponential backoff: 1000ms, 2000ms, 4000ms
      expect(delaysSeen).toContain(1000) // First retry
      expect(delaysSeen).toContain(2000) // Second retry
      expect(delaysSeen).toContain(4000) // Third retry
    })
  })

  describe('retry with RPC', () => {
    it('should retry GET RPC calls on 520 errors', async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 520,
          statusText: 'Origin Error',
          text: () => Promise.resolve('Cloudflare timeout'),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve(JSON.stringify({ result: 42 })),
          headers: new Headers(),
        })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.rpc('my_function', {}, { get: true }))

      expect(result.error).toBeNull()
      expect(result.data).toEqual({ result: 42 })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('should NOT retry POST RPC calls', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.rpc('my_function', { arg: 1 }))

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })
  })

  describe('network errors', () => {
    it('should retry on network errors for GET requests', async () => {
      fetchMock.mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve(JSON.stringify([{ id: 1 }])),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).toBeNull()
      expect(result.data).toEqual([{ id: 1 }])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('should NOT retry on network errors for POST requests', async () => {
      fetchMock.mockRejectedValueOnce(new Error('Network error'))

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').insert({ name: 'test' }))

      expect(result.error).not.toBeNull()
      expect(result.error?.message).toContain('Network error')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should not retry network errors when retry is disabled', async () => {
      fetchMock.mockRejectedValueOnce(new Error('Network error'))

      const client = new PostgrestClient('http://localhost:3000', {
        fetch: fetchMock,
        retry: false,
      })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('503 / PGRST002 (schema cache not ready)', () => {
    it('should retry on 503 with Retry-After header and succeed', async () => {
      const pgrst002Body = JSON.stringify({
        code: 'PGRST002',
        details: null,
        hint: null,
        message: 'Could not query the database for the schema cache. Retrying.',
      })

      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          statusText: 'Service Unavailable',
          headers: new Headers({ 'Retry-After': '0', 'Content-Type': 'application/json' }),
          text: () => Promise.resolve(pgrst002Body),
          body: { cancel: jest.fn().mockResolvedValue(undefined) },
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers(),
          text: () => Promise.resolve(JSON.stringify([{ id: 1 }])),
        })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).toBeNull()
      expect(result.data).toEqual([{ id: 1 }])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('should surface the error if retry also returns 503', async () => {
      const pgrst002Body = JSON.stringify({
        code: 'PGRST002',
        details: null,
        hint: null,
        message: 'Could not query the database for the schema cache. Retrying.',
      })
      const mockBody = { cancel: jest.fn().mockResolvedValue(undefined) }

      fetchMock.mockResolvedValue({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        headers: new Headers({ 'Retry-After': '0', 'Content-Type': 'application/json' }),
        text: () => Promise.resolve(pgrst002Body),
        body: mockBody,
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(result.error?.code).toBe('PGRST002')
      expect(result.status).toBe(503)
      expect(fetchMock).toHaveBeenCalledTimes(4) // 1 original + 3 retries
    })

    it('should drain the response body before retrying', async () => {
      const textMock = jest.fn().mockResolvedValue(
        JSON.stringify({
          code: 'PGRST002',
          details: null,
          hint: null,
          message: 'err',
        })
      )

      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          statusText: 'Service Unavailable',
          headers: new Headers({ 'Retry-After': '0', 'Content-Type': 'application/json' }),
          text: textMock,
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers(),
          text: () => Promise.resolve('[]'),
        })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await runWithTimers(client.from('users').select())

      // text() is called once to drain body before retry, once by processResponse for the retry
      expect(textMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('AbortError handling', () => {
    it('should rethrow AbortError immediately without retrying', async () => {
      const abortError = new Error('The operation was aborted')
      abortError.name = 'AbortError'

      fetchMock.mockRejectedValue(abortError)

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(result.error?.message).toContain('AbortError')
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    // Serverless / realm-crossing runtimes (Netlify Functions, AWS Lambda)
    // can reject native fetch with values that do not pass `instanceof Error`
    // against the consumer realm. The abort branch must still recognise them by
    // their `name`/`code` shape.
    it('should rethrow plain-object AbortError-shaped rejections without retrying', async () => {
      fetchMock.mockRejectedValue({ name: 'AbortError', message: 'aborted' })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(result.error?.message).toContain('AbortError')
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    it('should rethrow plain-object ABORT_ERR-coded rejections without retrying', async () => {
      fetchMock.mockRejectedValue({ code: 'ABORT_ERR', message: 'aborted' })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    // AbortSignal.timeout() rejects with TimeoutError, not AbortError.
    it('should rethrow TimeoutError immediately without retrying when the request signal is aborted', async () => {
      const timeoutError = new Error('The operation was aborted due to timeout')
      timeoutError.name = 'TimeoutError'

      fetchMock.mockRejectedValue(timeoutError)

      const controller = new AbortController()
      controller.abort()

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(
        client.from('users').select().abortSignal(controller.signal)
      )

      expect(result.error).not.toBeNull()
      expect(result.error?.message).toContain('TimeoutError')
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries
    })

    // A custom fetch implementation can throw its own TimeoutError for a
    // timeout unrelated to our AbortSignal; that one is still a transient,
    // retryable network error.
    it('should retry a TimeoutError that is not tied to an aborted request signal', async () => {
      const timeoutError = new Error('socket timeout')
      timeoutError.name = 'TimeoutError'

      fetchMock.mockRejectedValueOnce(timeoutError).mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve('[]'),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(2) // Retried once
    })
  })

  // AbortController.abort() accepts a custom reason, and native fetch rejects
  // with that reason instead of AbortError. A cancelled request must still
  // never be retried, and the original reason must propagate unchanged.
  describe('aborted requests with a custom reason', () => {
    it('should not attempt a request whose signal is already aborted (default reason)', async () => {
      const controller = new AbortController()
      controller.abort()

      fetchMock.mockRejectedValue(controller.signal.reason)

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(
        runWithTimers(client.from('users').select().abortSignal(controller.signal).throwOnError())
      ).rejects.toBe(controller.signal.reason)

      // Attempted once: the attempt fails immediately and is not retried
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should not attempt a request whose signal is already aborted with a custom reason', async () => {
      const customReason = new Error('user cancelled the request')
      const controller = new AbortController()
      controller.abort(customReason)

      fetchMock.mockRejectedValue(customReason)

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(
        runWithTimers(client.from('users').select().abortSignal(controller.signal).throwOnError())
      ).rejects.toBe(customReason)

      // Attempted once: the attempt fails with the custom reason and is not retried
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should not retry a request cancelled with a custom reason while in flight', async () => {
      const customReason = new Error('user cancelled the request')
      const controller = new AbortController()

      fetchMock.mockImplementation(() => {
        controller.abort(customReason)
        return Promise.reject(customReason)
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(
        runWithTimers(client.from('users').select().abortSignal(controller.signal).throwOnError())
      ).rejects.toBe(customReason)

      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should not refetch when aborted with a custom reason during retry backoff', async () => {
      const customReason = new Error('user cancelled during backoff')
      fetchMock
        .mockRejectedValueOnce(new Error('Network error'))
        .mockRejectedValue(new Error('Network error'))

      const controller = new AbortController()
      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const resultPromise = Promise.resolve(
        client.from('users').select().abortSignal(controller.signal).throwOnError()
      )
      // Attach the assertion up front so the rejection is handled from the start
      const assertion = expect(resultPromise).rejects.toBe(customReason)

      // Let the first attempt fail and the retry backoff start
      await jest.advanceTimersByTimeAsync(100)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      controller.abort(customReason)

      // Drain any retries the implementation still attempts
      await jest.advanceTimersByTimeAsync(10000)

      await assertion
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should still retry a network error when the signal is not aborted', async () => {
      const controller = new AbortController()
      fetchMock.mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve(JSON.stringify([{ id: 1 }])),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(
        client.from('users').select().abortSignal(controller.signal)
      )

      expect(result.error).toBeNull()
      expect(result.data).toEqual([{ id: 1 }])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  // Next.js 16 prerendering: fetch() for uncached data during a prerender
  // hangs, then rejects with HangingPromiseRejectionError once the prerender
  // completes. The request's signal is never aborted and the error is not
  // named AbortError, so without this check it is retried as a network
  // failure for a render that has already finished. Next.js identifies this
  // error by its digest, not its name.
  describe('Next.js hanging-prerender rejections', () => {
    it('should not retry a HangingPromiseRejectionError', async () => {
      class HangingPromiseRejectionError extends Error {
        public readonly digest = 'HANGING_PROMISE_REJECTION'
        constructor() {
          super('During prerendering, fetch() rejects when the prerender is complete.')
        }
      }
      const hangingError = new HangingPromiseRejectionError()

      fetchMock.mockRejectedValue(hangingError)

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(runWithTimers(client.from('users').select().throwOnError())).rejects.toBe(
        hangingError
      )

      // Attempted once: retrying only re-issues requests that reject again at once
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should not retry a plain Error carrying the hanging-prerender digest', async () => {
      const hangingError = Object.assign(
        new Error('During prerendering, fetch() rejects when the prerender is complete.'),
        { digest: 'HANGING_PROMISE_REJECTION' }
      )

      fetchMock.mockRejectedValue(hangingError)

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(runWithTimers(client.from('users').select().throwOnError())).rejects.toBe(
        hangingError
      )

      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('should still retry an Error carrying an unrelated digest', async () => {
      const transientError = Object.assign(new Error('Network error'), {
        digest: 'SOME_OTHER_DIGEST',
      })

      fetchMock.mockRejectedValueOnce(transientError).mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve(JSON.stringify([{ id: 1 }])),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      const result = await runWithTimers(client.from('users').select())

      expect(result.error).toBeNull()
      expect(result.data).toEqual([{ id: 1 }])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  describe('shouldThrowOnError interaction', () => {
    it('should NOT retry a non-retryable error with throwOnError()', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: () =>
          Promise.resolve(
            JSON.stringify({ code: 'PGRST000', message: 'bad input', hint: null, details: null })
          ),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(runWithTimers(client.from('users').select().throwOnError())).rejects.toThrow(
        'bad input'
      )

      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries for application-level errors
    })

    it('should NOT retry a retryable status code after exhaustion when using throwOnError()', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
        headers: new Headers(),
      })

      const client = new PostgrestClient('http://localhost:3000', { fetch: fetchMock })
      await expect(runWithTimers(client.from('users').select().throwOnError())).rejects.toThrow()

      expect(fetchMock).toHaveBeenCalledTimes(4) // 1 initial + 3 retries, then throws
    })
  })

  describe('schema switching', () => {
    it('should preserve retry setting when switching schemas', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: () => Promise.resolve('Cloudflare timeout'),
      })

      const client = new PostgrestClient('http://localhost:3000', {
        fetch: fetchMock,
        retry: false,
      })
      const result = await runWithTimers(client.schema('other_schema').from('users').select())

      expect(result.error).not.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1) // No retries - setting preserved
    })
  })
})
