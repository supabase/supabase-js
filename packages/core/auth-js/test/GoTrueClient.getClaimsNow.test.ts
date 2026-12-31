import GoTrueClient from '../src/GoTrueClient'
import { validateExp } from '../src/lib/helpers'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { JWK } from '../src/lib/types'

const KID = 'test-kid'

const base64url = (bytes: Uint8Array | string) =>
  Buffer.from(typeof bytes === 'string' ? Buffer.from(bytes) : bytes)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')

let privateKey: CryptoKey
let publicJwk: JWK

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  privateKey = pair.privateKey
  const exported = await crypto.subtle.exportKey('jwk', pair.publicKey)
  publicJwk = { ...exported, kid: KID, alg: 'ES256', key_ops: ['verify'] } as JWK
})

const signJwt = async (exp: number) => {
  const header = base64url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: KID }))
  const payload = base64url(
    JSON.stringify({
      sub: 'user-id',
      aud: 'authenticated',
      role: 'authenticated',
      iat: exp - 3600,
      exp,
    })
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  )
  return `${header}.${payload}.${base64url(new Uint8Array(signature))}`
}

const setup = () => {
  const mockFetch = jest.fn().mockImplementation(
    async () =>
      new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  )
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: false,
    storage: memoryLocalStorageAdapter(),
    fetch: mockFetch,
  })
  return { client, mockFetch }
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

describe('validateExp', () => {
  test('uses the given time instead of the clock', () => {
    expect(() => validateExp(1000, 999)).not.toThrow()
    expect(() => validateExp(1000, 1000)).toThrow('JWT has expired')
  })

  test('fails closed when the given time is not a finite number', () => {
    expect(() => validateExp(1000, Number.NaN)).toThrow('Invalid current time')
    expect(() => validateExp(1000, Number.POSITIVE_INFINITY)).toThrow('Invalid current time')
  })
})

describe('getClaims now option', () => {
  test('accepts a token that is expired by the clock but not at the given time', async () => {
    const { client } = setup()
    const exp = nowSeconds() - 60
    const jwt = await signJwt(exp)

    const { data, error } = await client.getClaims(jwt, {
      jwks: { keys: [publicJwk] },
      now: exp - 1,
    })

    expect(error).toBeNull()
    expect(data?.claims.sub).toBe('user-id')
  })

  test('rejects a token that is valid by the clock but expired at the given time', async () => {
    const { client } = setup()
    const exp = nowSeconds() + 3600
    const jwt = await signJwt(exp)

    const { data, error } = await client.getClaims(jwt, {
      jwks: { keys: [publicJwk] },
      now: () => exp + 1,
    })

    expect(data).toBeNull()
    expect(error?.message).toBe('JWT has expired')
  })

  test.each([
    ['NaN', Number.NaN],
    ['a function returning NaN', () => Number.NaN],
  ])('rejects an expired token when now is %s', async (_label, now) => {
    const { client } = setup()
    const jwt = await signJwt(nowSeconds() - 60)

    const { data, error } = await client.getClaims(jwt, {
      jwks: { keys: [publicJwk] },
      now,
    })

    expect(data).toBeNull()
    expect(error?.message).toBe('Invalid current time')
  })

  test('checks the JWKS cache age with the given time and calls the function once', async () => {
    const { client, mockFetch } = setup()
    const exp = nowSeconds() + 3600
    const jwt = await signJwt(exp)
    const now = jest.fn(() => exp - 10)

    const { error } = await client.getClaims(jwt, { now })

    expect(error).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(now).toHaveBeenCalledTimes(1)
  })

  test('stores the real write time for the shared JWKS cache, not the given time', async () => {
    const { client, mockFetch } = setup()
    // A caller clock one day ahead must not extend the cache for other callers.
    const aheadSeconds = nowSeconds() + 24 * 60 * 60
    const jwt = await signJwt(aheadSeconds + 3600)
    const before = Date.now()

    const { error } = await client.getClaims(jwt, { now: aheadSeconds })

    expect(error).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const cachedAt = (client as unknown as { jwks_cached_at: number }).jwks_cached_at
    expect(cachedAt).toBeGreaterThanOrEqual(before)
    expect(cachedAt).toBeLessThanOrEqual(Date.now())
  })

  test('reads no clock with allowExpired and a jwks that has the key', async () => {
    const { client, mockFetch } = setup()
    const jwt = await signJwt(nowSeconds() + 3600)
    const now = jest.fn(() => 0)
    const dateNow = jest.spyOn(Date, 'now')

    try {
      const { error } = await client.getClaims(jwt, {
        allowExpired: true,
        jwks: { keys: [publicJwk] },
        now,
      })

      expect(error).toBeNull()
      expect(dateNow).not.toHaveBeenCalled()
      expect(now).not.toHaveBeenCalled()
      expect(mockFetch).not.toHaveBeenCalled()
    } finally {
      dateNow.mockRestore()
    }
  })

  test('reads no clock when now is given and the key is in jwks', async () => {
    const { client } = setup()
    const jwt = await signJwt(nowSeconds() + 3600)
    const requestTime = nowSeconds() + 60
    const dateNow = jest.spyOn(Date, 'now')

    try {
      const { error } = await client.getClaims(jwt, {
        jwks: { keys: [publicJwk] },
        now: requestTime,
      })

      expect(error).toBeNull()
      expect(dateNow).not.toHaveBeenCalled()
    } finally {
      dateNow.mockRestore()
    }
  })
})
