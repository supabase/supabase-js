import { MockServer } from 'jest-mock-server'
import { API_VERSION_HEADER_NAME } from '../src/lib/constants'
import { AuthUnknownError, AuthApiError, AuthRetryableFetchError } from '../src/lib/errors'
import { _request, _sessionResponse, handleError } from '../src/lib/fetch'

describe('fetch', () => {
  const server = new MockServer()

  beforeAll(async () => await server.start())
  afterAll(async () => await server.stop())
  beforeEach(() => server.reset())

  describe('Error handling', () => {
    test('should throw AuthApiError if the error response does contain valid json', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 400
          ctx.body = { message: 'invalid params' }
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthApiError)

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should throw AuthApiError preserving status if the 4xx error response does not contain valid json', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 400
          ctx.body = 'Bad Request'
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      const error = await _request(fetch, 'GET', url).catch((e) => e)

      expect(error).toBeInstanceOf(AuthApiError)
      expect(error.status).toEqual(400)
      expect(error.message).toEqual('Bad Request')
      expect(error.code).toBeUndefined()

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should return session and user for a successful authentication response', async () => {
      const user = { id: 'user-id', email: 'user@example.com' }
      const route = server.post('/token').mockImplementationOnce((ctx) => {
        ctx.status = 200
        ctx.body = {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          token_type: 'bearer',
          user,
        }
      })

      const url = new URL('/token?grant_type=password', server.getURL()).toString()
      const result = await _request(fetch, 'POST', url, {
        body: { email: 'user@example.com', password: 'password' },
        xform: _sessionResponse,
      })

      expect(result.error).toBeNull()
      expect(result.data.user).toEqual(user)
      expect(result.data.session?.access_token).toEqual('access-token')
      expect(result.data.session?.refresh_token).toEqual('refresh-token')
      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should throw AuthRetryableFetchError upon internal server error (500)', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 500
          ctx.body = 'Internal Server Error'
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthRetryableFetchError)

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should preserve the server-sent JSON message on a retryable 500 error', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 500
          ctx.set(API_VERSION_HEADER_NAME, '2024-01-01')
          ctx.body = {
            code: 'unexpected_failure',
            message: 'Error sending confirmation email',
          }
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      const error = await _request(fetch, 'GET', url).catch((e) => e)

      expect(error).toBeInstanceOf(AuthRetryableFetchError)
      expect(error.status).toEqual(500)
      expect(error.message).toEqual('Error sending confirmation email')

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should throw AuthRetryableFetchError upon Cloudflare edge errors (525)', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 525
          ctx.body = 'SSL Handshake Failed'
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthRetryableFetchError)

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should throw AuthRetryableFetchError when the server aborts the request without sending any response', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          // abort the request without sending any response
          ctx.req.destroy()
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthRetryableFetchError)

      expect(route).toHaveBeenCalledTimes(1)
    })

    test('should throw AuthRetryableFetchError when the server is not reachable', async () => {
      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          ctx.status = 500
          ctx.body = 'Internal Server Error'
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()
      await server.stop()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthRetryableFetchError)

      expect(route).toHaveBeenCalledTimes(0)

      await server.start()
    })

    test('should not log the raw error to console.error when the fetch fails', async () => {
      // A network / CORS / aborted fetch is a transient condition surfaced to
      // the caller as AuthRetryableFetchError. It must not be logged raw here,
      // as that pollutes production consoles.
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

      const route = server
        .get('/')
        .mockImplementationOnce((ctx) => {
          // abort the request without sending any response
          ctx.req.destroy()
        })
        .mockImplementation((ctx) => {
          ctx.status = 200
        })

      const url = server.getURL().toString()

      await expect(_request(fetch, 'GET', url)).rejects.toBeInstanceOf(AuthRetryableFetchError)
      expect(errorSpy).not.toHaveBeenCalled()
      expect(route).toHaveBeenCalledTimes(1)

      errorSpy.mockRestore()
    })

    test('should work with custom fetch implementation', async () => {
      const customFetch = (async () => {
        return {
          status: 400,
          ok: false,
          json: async () => {
            return { message: 'invalid params' }
          },
          headers: {
            get: () => {
              return null
            },
          },
        }
      }) as unknown as typeof fetch

      const url = server.getURL().toString()

      await expect(_request(customFetch, 'GET', url)).rejects.toBeInstanceOf(AuthApiError)
    })
  })
})

describe('handleError', () => {
  ;[
    {
      name: 'without API version and error code',
      code: 'error_code',
      ename: 'AuthApiError',
      response: new Response(
        JSON.stringify({
          code: 400,
          msg: 'Error code message',
          error_code: 'error_code',
        }),
        {
          status: 400,
          statusText: 'Bad Request',
        }
      ),
    },
    {
      name: 'without API version and weak password error code with payload',
      code: 'weak_password',
      ename: 'AuthWeakPasswordError',
      response: new Response(
        JSON.stringify({
          code: 400,
          msg: 'Error code message',
          error_code: 'weak_password',
          weak_password: {
            reasons: ['characters'],
          },
        }),
        {
          status: 400,
          statusText: 'Bad Request',
        }
      ),
    },
    {
      name: 'without API version, no error code and weak_password payload',
      code: 'weak_password',
      ename: 'AuthWeakPasswordError',
      response: new Response(
        JSON.stringify({
          msg: 'Error code message',
          weak_password: {
            reasons: ['characters'],
          },
        }),
        {
          status: 400,
          statusText: 'Bad Request',
        }
      ),
    },
    {
      name: 'with API version 2024-01-01 and error code',
      code: 'error_code',
      ename: 'AuthApiError',
      response: new Response(
        JSON.stringify({
          code: 'error_code',
          message: 'Error code message',
        }),
        {
          status: 400,
          statusText: 'Bad Request',
          headers: {
            [API_VERSION_HEADER_NAME]: '2024-01-01',
          },
        }
      ),
    },
  ].forEach((example) => {
    it(`should handle error response ${example.name}`, async () => {
      let error: any = null

      try {
        await handleError(example.response)
      } catch (e: any) {
        error = e
      }

      expect(error).not.toBeNull()
      expect(error.name).toEqual(example.ename)
      expect(error.code).toEqual(example.code)
    })
  })

  it('preserves the server-sent message for a retryable 5xx with API version 2024-01-01', async () => {
    const response = new Response(
      JSON.stringify({
        code: 'unexpected_failure',
        message: 'Error sending confirmation email',
      }),
      {
        status: 500,
        statusText: 'Internal Server Error',
        headers: {
          [API_VERSION_HEADER_NAME]: '2024-01-01',
        },
      }
    )

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(error.status).toEqual(500)
    expect(error.message).toEqual('Error sending confirmation email')
  })

  it('preserves the server-sent message for a retryable 5xx without API version', async () => {
    const response = new Response(
      JSON.stringify({
        code: 500,
        error_code: 'unexpected_failure',
        msg: 'Error sending confirmation email',
      }),
      { status: 500, statusText: 'Internal Server Error' }
    )

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(error.status).toEqual(500)
    expect(error.message).toEqual('Error sending confirmation email')
  })

  it('falls back to the status text for a 5xx without a JSON body', async () => {
    const response = new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
      status: 502,
      statusText: 'Bad Gateway',
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(error.status).toEqual(502)
    expect(error.message).toEqual('Bad Gateway')
  })

  it('falls back to the status code when there is no status text (HTTP/2)', async () => {
    const response = new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
      status: 502,
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(error.status).toEqual(502)
    expect(error.message).toEqual('HTTP 502')
  })

  it('throws AuthApiError with status fallback for an empty 400 response', async () => {
    const response = new Response('', {
      status: 400,
      headers: { 'content-length': '0' },
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthApiError)
    expect(error.status).toEqual(400)
    expect(error.message).toEqual('HTTP 400')
    expect(error.code).toBeUndefined()
  })

  it('throws AuthApiError with statusText for an empty 400 response when statusText is set', async () => {
    const response = new Response('', {
      status: 400,
      statusText: 'Bad Request',
      headers: { 'content-length': '0' },
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthApiError)
    expect(error.status).toEqual(400)
    expect(error.message).toEqual('Bad Request')
    expect(error.code).toBeUndefined()
  })

  it('throws AuthApiError preserving status for a non-JSON 400 response', async () => {
    const response = new Response('<html><body>Bad Request</body></html>', {
      status: 400,
      headers: { 'content-type': 'text/html' },
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthApiError)
    expect(error.status).toEqual(400)
    expect(error.message).toEqual('HTTP 400')
    expect(error.code).toBeUndefined()
  })

  it('throws AuthApiError preserving status for an empty 401 response', async () => {
    const response = new Response('', {
      status: 401,
      headers: { 'content-length': '0' },
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthApiError)
    expect(error.status).toEqual(401)
    expect(error.message).toEqual('HTTP 401')
    expect(error.code).toBeUndefined()
  })

  it.each([403, 404])(
    'throws AuthApiError preserving status for an empty %i response',
    async (status) => {
      const response = new Response('', {
        status,
        headers: { 'content-length': '0' },
      })

      const error: any = await handleError(response).catch((e) => e)

      expect(error).toBeInstanceOf(AuthApiError)
      expect(error.status).toEqual(status)
      expect(error.message).toEqual(`HTTP ${status}`)
      expect(error.code).toBeUndefined()
    }
  )

  it.each([401, 403, 404])(
    'throws AuthApiError preserving status for a non-JSON %i response',
    async (status) => {
      const response = new Response('<html><body>Gateway Error</body></html>', {
        status,
        headers: { 'content-type': 'text/html' },
      })

      const error: any = await handleError(response).catch((e) => e)

      expect(error).toBeInstanceOf(AuthApiError)
      expect(error.status).toEqual(status)
      expect(error.message).toEqual(`HTTP ${status}`)
      expect(error.code).toBeUndefined()
    }
  )

  it('throws AuthUnknownError for a non-JSON response outside 4xx and retryable network codes', async () => {
    const response = new Response('', {
      status: 505,
    })

    const error: any = await handleError(response).catch((e) => e)

    expect(error).toBeInstanceOf(AuthUnknownError)
  })
})

describe('_sessionResponse', () => {
  test('returns session and user when the response carries an access token', () => {
    const user = { id: 'user-id', email: 'user@example.com' } as any
    const data = {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'bearer',
      user,
    } as any

    const result = _sessionResponse(data)

    expect(result.error).toBeNull()
    expect(result.data.user).toEqual(user)
    expect(result.data.session).not.toBeNull()
    expect(result.data.session?.access_token).toEqual('access-token')
    expect(result.data.session?.user).toEqual(user)
    expect(typeof result.data.session?.expires_at).toEqual('number')
  })

  test('returns null user and null session for the email_change single-confirmation response', () => {
    // gotrue's POST /verify returns this body (200 OK) after the first of two
    // confirmations succeeds when secure email change is enabled.
    const data = {
      code: '200',
      msg: 'Confirmation link accepted. Please proceed to confirm link sent to the other email',
    } as any

    const result = _sessionResponse(data)

    expect(result).toEqual({ data: { session: null, user: null }, error: null })
  })

  test('returns the user but no session when the response has a user but no access token', () => {
    const user = { id: 'user-id', email: 'user@example.com' } as any

    const result = _sessionResponse({ user } as any)

    expect(result.error).toBeNull()
    expect(result.data.session).toBeNull()
    expect(result.data.user).toEqual(user)
  })
})
