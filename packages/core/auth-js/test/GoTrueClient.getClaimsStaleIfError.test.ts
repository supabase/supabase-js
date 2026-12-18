import GoTrueClient from '../src/GoTrueClient'
import { JWKS_REFETCH_COOLDOWN, JWKS_TTL } from '../src/lib/constants'
import type { JWK } from '../src/lib/types'

const b64url = (input: string | Uint8Array) => Buffer.from(input).toString('base64url')

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

async function createSigner(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const jwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid,
    alg: 'ES256',
    use: 'sig',
  } as unknown as JWK

  return {
    jwk,
    async sign() {
      const header = b64url(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }))
      const body = b64url(
        // valid for a year, so only the JWKS cache ages in these tests
        JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 365 * 24 * 3600 })
      )
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        Buffer.from(`${header}.${body}`)
      )
      return `${header}.${body}.${b64url(new Uint8Array(signature))}`
    },
  }
}

type Answer = 'jwks' | 'empty' | 'network-error' | 'server-error' | 'client-error'

// Every test uses its own storage key, so the JWKS cache (shared per storage key) starts empty.
let clientCounter = 0

async function setup() {
  const signer = await createSigner('key-1')
  const state: { answer: Answer; beforeAnswer?: () => void } = { answer: 'jwks' }
  const fetch = jest.fn(async () => {
    state.beforeAnswer?.()
    switch (state.answer) {
      case 'network-error':
        throw new TypeError('fetch failed')
      case 'server-error':
        return new Response('upstream unavailable', { status: 503 })
      case 'client-error':
        return new Response(JSON.stringify({ message: 'forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })
      case 'empty':
        return new Response(JSON.stringify({ keys: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      default:
        return new Response(JSON.stringify({ keys: [signer.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    }
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: false,
    storageKey: `getclaims-stale-${++clientCounter}`,
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
  const jwt = await signer.sign()

  // Fill the cache
  const first = await client.getClaims(jwt)
  expect(first.error).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)

  return { client, fetch, state, jwt }
}

describe('getClaims() jwksStaleIfErrorMs', () => {
  let now: number
  let dateNow: jest.SpyInstance

  beforeEach(() => {
    now = Date.now()
    dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    dateNow.mockRestore()
  })

  const advance = (ms: number) => {
    now += ms
  }

  test('without the option, a failed refetch of an expired cache fails the call', async () => {
    const { client, fetch, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'

    const { data, error } = await client.getClaims(jwt)
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test.each(['network-error', 'server-error'] as const)(
    'with the option, a %s on refetch is answered with the cached key',
    async (answer) => {
      const { client, fetch, state, jwt } = await setup()

      advance(JWKS_TTL + MINUTE)
      state.answer = answer

      const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })
      expect(error).toBeNull()
      expect(data?.claims.sub).toBe('user-1')
      expect(fetch).toHaveBeenCalledTimes(2)
    }
  )

  test('with the option, the signature is still verified', async () => {
    const { client, state } = await setup()
    const forged = await (await createSigner('key-1')).sign() // same kid, another key

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'

    const { data, error } = await client.getClaims(forged, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthInvalidJwtError')
  })

  test('an answer from Auth that is not a server error is not papered over', async () => {
    const { client, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'client-error'

    const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthApiError')
  })

  test('the cached key is not used past the window', async () => {
    const { client, state, jwt } = await setup()

    advance(JWKS_TTL + HOUR + MINUTE)
    state.answer = 'network-error'

    const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test('the window is checked again when the refetch fails', async () => {
    const { client, state, jwt } = await setup()

    advance(JWKS_TTL + HOUR - MINUTE)
    state.answer = 'network-error'
    // The request takes long enough for the window to close before it fails
    state.beforeAnswer = () => advance(2 * MINUTE)

    const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test('an empty answer replaces the cached keys', async () => {
    const { client, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'empty'
    await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })

    // Auth fails afterwards: the removed key must not come back as a fallback
    advance(JWKS_REFETCH_COOLDOWN + 1)
    state.answer = 'network-error'
    const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test('a key that is not in the cached set still fails', async () => {
    const { client, state } = await setup()
    const unknown = await (await createSigner('key-2')).sign()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'

    const { data, error } = await client.getClaims(unknown, { jwksStaleIfErrorMs: HOUR })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test('while the refetch is failing, it is tried once per cooldown', async () => {
    const { client, fetch, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'

    // The first call after expiry tries the refetch
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)

    // Calls inside the cooldown use the cached key without a request
    advance(JWKS_REFETCH_COOLDOWN / 2)
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)

    // A call without the option is not covered by the cooldown and still fails
    expect((await client.getClaims(jwt)).error?.name).toBe('AuthRetryableFetchError')
    expect(fetch).toHaveBeenCalledTimes(3)

    // After the cooldown the refetch is tried again
    advance(JWKS_REFETCH_COOLDOWN)
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  test('a successful refetch ends the stale period', async () => {
    const { client, fetch, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)

    // Auth is back: the next attempt after the cooldown refreshes the cache
    advance(JWKS_REFETCH_COOLDOWN + 1)
    state.answer = 'jwks'
    expect((await client.getClaims(jwt, { jwksStaleIfErrorMs: HOUR })).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)

    // The cache is fresh again, so nothing is requested
    advance(MINUTE)
    expect((await client.getClaims(jwt)).error).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  test.each([0, -1, Number.NaN])('a value of %p leaves the option off', async (value) => {
    const { client, state, jwt } = await setup()

    advance(JWKS_TTL + MINUTE)
    state.answer = 'network-error'

    const { data, error } = await client.getClaims(jwt, { jwksStaleIfErrorMs: value })
    expect(data).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })
})
