import { createTokenExchangeAccessToken, TokenExchangeError } from '../../src/index'

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const tokenResponse = (accessToken: string, expiresIn = 900) =>
  jsonResponse(200, {
    access_token: accessToken,
    issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    token_type: 'Bearer',
    expires_in: expiresIn,
    project_refs: ['abcdefghijklmnopqrst'],
  })

describe('createTokenExchangeAccessToken', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  test('posts an RFC 8693 token exchange request', async () => {
    const fetch = jest.fn().mockResolvedValue(tokenResponse('project-jwt'))
    const getToken = createTokenExchangeAccessToken({
      subjectToken: async () => 'vercel-oidc',
      audience: 'abcdefghijklmnopqrst',
      fetch,
    })

    await expect(getToken()).resolves.toBe('project-jwt')

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.supabase.com/v1/oauth/token')
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    const body = new URLSearchParams(init.body.toString())
    expect(Object.fromEntries(body)).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: 'vercel-oidc',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      audience: 'abcdefghijklmnopqrst',
    })
  })

  test('uses a custom url and omits audience when unset', async () => {
    const fetch = jest.fn().mockResolvedValue(tokenResponse('project-jwt'))
    const getToken = createTokenExchangeAccessToken({
      subjectToken: () => 'vercel-oidc',
      url: 'http://localhost:8080/v1/oauth/token',
      fetch,
    })

    await getToken()

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://localhost:8080/v1/oauth/token')
    expect(new URLSearchParams(init.body.toString()).has('audience')).toBe(false)
  })

  test('reuses the token until the refresh margin, then exchanges again', async () => {
    jest.useFakeTimers({ now: 0 })
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(tokenResponse('first', 900))
      .mockResolvedValueOnce(tokenResponse('second', 900))
    const subjectToken = jest.fn().mockResolvedValue('vercel-oidc')
    const getToken = createTokenExchangeAccessToken({ subjectToken, fetch })

    await expect(getToken()).resolves.toBe('first')
    jest.setSystemTime((900 - 60 - 1) * 1000)
    await expect(getToken()).resolves.toBe('first')
    expect(fetch).toHaveBeenCalledTimes(1)

    jest.setSystemTime((900 - 60) * 1000)
    await expect(getToken()).resolves.toBe('second')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(subjectToken).toHaveBeenCalledTimes(2)
  })

  test('honours refreshMarginSeconds', async () => {
    jest.useFakeTimers({ now: 0 })
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(tokenResponse('first', 300))
      .mockResolvedValueOnce(tokenResponse('second', 300))
    const getToken = createTokenExchangeAccessToken({
      subjectToken: () => 'vercel-oidc',
      refreshMarginSeconds: 120,
      fetch,
    })

    await getToken()
    jest.setSystemTime(180 * 1000)
    await expect(getToken()).resolves.toBe('second')
  })

  test('shares one request between concurrent callers', async () => {
    let resolve!: (response: Response) => void
    const fetch = jest.fn().mockReturnValue(new Promise<Response>((r) => (resolve = r)))
    const getToken = createTokenExchangeAccessToken({ subjectToken: () => 'vercel-oidc', fetch })

    const calls = Promise.all([getToken(), getToken(), getToken()])
    await Promise.resolve()
    resolve(tokenResponse('project-jwt'))

    await expect(calls).resolves.toEqual(['project-jwt', 'project-jwt', 'project-jwt'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('throws TokenExchangeError with the OAuth error and status', async () => {
    const fetch = jest.fn().mockResolvedValue(
      jsonResponse(400, {
        error: 'invalid_grant',
        error_description: 'The subject_token issuer is not recognized.',
      })
    )
    const getToken = createTokenExchangeAccessToken({ subjectToken: () => 'bad', fetch })

    const error = await getToken().catch((e) => e)
    expect(error).toBeInstanceOf(TokenExchangeError)
    expect(error).toMatchObject({
      name: 'TokenExchangeError',
      error: 'invalid_grant',
      status: 400,
      message: 'The subject_token issuer is not recognized.',
    })
  })

  test('maps a non-OAuth error body to server_error', async () => {
    const fetch = jest
      .fn()
      .mockResolvedValue(new Response('Unsupported grant_type', { status: 404 }))
    const getToken = createTokenExchangeAccessToken({ subjectToken: () => 'vercel-oidc', fetch })

    await expect(getToken()).rejects.toMatchObject({ error: 'server_error', status: 404 })
  })

  test('exchanges again after a failure', async () => {
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: 'temporarily_unavailable' }))
      .mockResolvedValueOnce(tokenResponse('project-jwt'))
    const getToken = createTokenExchangeAccessToken({ subjectToken: () => 'vercel-oidc', fetch })

    await expect(getToken()).rejects.toMatchObject({
      error: 'temporarily_unavailable',
      status: 429,
    })
    await expect(getToken()).resolves.toBe('project-jwt')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
