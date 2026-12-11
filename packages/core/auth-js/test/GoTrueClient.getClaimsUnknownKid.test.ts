import GoTrueClient from '../src/GoTrueClient'
import { JWKS_REFETCH_WAIT_INITIAL, JWKS_REFETCH_WAIT_MAX, JWKS_TTL } from '../src/lib/constants'
import type { JWK } from '../src/lib/types'

const b64url = (input: string | Uint8Array) => Buffer.from(input).toString('base64url')

let privateKey: CryptoKey
let publicJwk: JWK

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  privateKey = pair.privateKey
  publicJwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid: 'known',
    alg: 'ES256',
  } as unknown as JWK
})

const sign = async (kid: string) => {
  const header = b64url(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }))
  const payload = b64url(
    JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 365 * 24 * 3600 })
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    Buffer.from(`${header}.${payload}`)
  )
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`
}

// Every test uses its own storage key, so the JWKS cache (shared per storage key) starts empty.
let clientCounter = 0

const setup = () => {
  const state: { keys: JWK[]; jwksStatus: number } = { keys: [publicJwk], jwksStatus: 200 }
  const fetch = jest.fn(async (url: string) => {
    if (url.endsWith('/.well-known/jwks.json')) {
      if (state.jwksStatus !== 200) {
        return new Response('unavailable', { status: state.jwksStatus })
      }
      return new Response(JSON.stringify({ keys: state.keys }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    // getUser() fallback: Auth rejects a token it did not sign
    return new Response(JSON.stringify({ code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    })
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: false,
    storageKey: `getclaims-unknown-kid-${++clientCounter}`,
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
  const jwksCalls = () =>
    fetch.mock.calls.filter(([url]) => url.endsWith('/.well-known/jwks.json')).length
  return { client, fetch, jwksCalls, state }
}

describe('getClaims() with a kid that is not in the JWKS', () => {
  let now: number
  let dateNow: jest.SpyInstance

  beforeEach(() => {
    now = Date.now()
    dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    dateNow.mockRestore()
  })

  test('a kid missing from a fresh set forces one refetch, then backs off', async () => {
    const { client, jwksCalls } = setup()

    expect((await client.getClaims(await sign('known'))).error).toBeNull()
    expect(jwksCalls()).toBe(1)

    // The first unknown kid forces a refetch; the rest fall back inside the wait
    for (let i = 0; i < 5; i++) {
      const { data, error } = await client.getClaims(await sign(`unknown-${i}`))
      expect(data).toBeNull()
      expect(error?.message).toBe('invalid JWT')
    }
    expect(jwksCalls()).toBe(2)
  })

  test('the wait doubles up to the maximum while refetches miss', async () => {
    const { client, jwksCalls } = setup()
    await client.getClaims(await sign('known'))

    let expectedCalls = 1
    let wait = JWKS_REFETCH_WAIT_INITIAL
    await client.getClaims(await sign('unknown'))
    expectedCalls++
    expect(jwksCalls()).toBe(expectedCalls)

    for (let round = 0; round < 6; round++) {
      now += wait - 1
      await client.getClaims(await sign('unknown'))
      expect(jwksCalls()).toBe(expectedCalls)

      now += 1
      await client.getClaims(await sign('unknown'))
      expectedCalls++
      expect(jwksCalls()).toBe(expectedCalls)
      wait = Math.min(wait * 2, JWKS_REFETCH_WAIT_MAX)
    }
    expect(wait).toBe(JWKS_REFETCH_WAIT_MAX)
  })

  test('a refetch that finds its kid clears the wait', async () => {
    const { client, jwksCalls, state } = setup()
    const rotated = { ...publicJwk, kid: 'rotated' } as JWK
    await client.getClaims(await sign('known'))
    await client.getClaims(await sign('rotated'))
    expect(jwksCalls()).toBe(2)

    // Auth publishes the new key; once the wait is over the refetch finds it
    state.keys = [publicJwk, rotated]
    now += JWKS_REFETCH_WAIT_INITIAL
    expect((await client.getClaims(await sign('rotated'))).error).toBeNull()
    expect(jwksCalls()).toBe(3)

    // With the wait cleared, the next unknown kid refetches at once
    await client.getClaims(await sign('another'))
    expect(jwksCalls()).toBe(4)
  })

  test('a failed forced refetch returns its error and starts the wait', async () => {
    const { client, jwksCalls, state } = setup()
    await client.getClaims(await sign('known'))

    state.jwksStatus = 503
    const failed = await client.getClaims(await sign('unknown'))
    expect(failed.error?.name).toBe('AuthRetryableFetchError')
    expect(jwksCalls()).toBe(2)

    const { error } = await client.getClaims(await sign('unknown'))
    expect(error?.message).toBe('invalid JWT')
    expect(jwksCalls()).toBe(2)

    // The known kid is still served from the cache
    expect((await client.getClaims(await sign('known'))).error).toBeNull()
  })

  test('a kid missing from a set that was just downloaded falls back without a second download', async () => {
    const { client, jwksCalls } = setup()

    await client.getClaims(await sign('unknown'))
    expect(jwksCalls()).toBe(1)
  })

  test('a known kid still refetches when the cache expires', async () => {
    const { client, jwksCalls } = setup()

    await client.getClaims(await sign('known'))
    now += JWKS_TTL + 1
    expect((await client.getClaims(await sign('known'))).error).toBeNull()
    expect(jwksCalls()).toBe(2)
  })
})
