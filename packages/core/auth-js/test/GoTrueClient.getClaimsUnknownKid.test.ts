import GoTrueClient from '../src/GoTrueClient'
import { JWKS_TTL, JWKS_UNKNOWN_KID_REFETCH_INTERVAL } from '../src/lib/constants'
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
  const fetch = jest.fn(async (url: string) => {
    if (url.endsWith('/.well-known/jwks.json')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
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
  return { client, fetch, jwksCalls }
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

  test('does not refetch the JWKS for unknown kids right after a fetch', async () => {
    const { client, jwksCalls } = setup()

    expect((await client.getClaims(await sign('known'))).error).toBeNull()
    expect(jwksCalls()).toBe(1)

    for (let i = 0; i < 5; i++) {
      const { data, error } = await client.getClaims(await sign(`unknown-${i}`))
      expect(data).toBeNull()
      expect(error?.message).toBe('invalid JWT')
    }
    expect(jwksCalls()).toBe(1)
  })

  test('fetches the JWKS for an unknown kid when nothing is cached yet', async () => {
    const { client, jwksCalls } = setup()

    await client.getClaims(await sign('unknown'))
    expect(jwksCalls()).toBe(1)

    // The set is now cached, so the next unknown kid does not fetch it again
    await client.getClaims(await sign('unknown-2'))
    expect(jwksCalls()).toBe(1)
  })

  test('refetches for an unknown kid once the interval has passed', async () => {
    const { client, jwksCalls } = setup()

    await client.getClaims(await sign('known'))
    now += JWKS_UNKNOWN_KID_REFETCH_INTERVAL + 1
    await client.getClaims(await sign('rotated-in'))
    expect(jwksCalls()).toBe(2)

    // The refetch reset the interval
    await client.getClaims(await sign('rotated-in'))
    expect(jwksCalls()).toBe(2)
  })

  test('a known kid still refetches when the cache expires', async () => {
    const { client, jwksCalls } = setup()

    await client.getClaims(await sign('known'))
    now += JWKS_TTL + 1
    expect((await client.getClaims(await sign('known'))).error).toBeNull()
    expect(jwksCalls()).toBe(2)
  })
})
