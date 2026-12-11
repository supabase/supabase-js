import GoTrueClient from '../src/GoTrueClient'
import type { JWK } from '../src/lib/types'

const b64url = (input: string | Uint8Array) => Buffer.from(input).toString('base64url')

type Signer = { jwk: JWK; sign: (payload?: object) => Promise<string> }

async function createSigner(kid: string): Promise<Signer> {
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
    async sign(payload: object = {}) {
      const header = b64url(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }))
      const body = b64url(
        JSON.stringify({
          sub: 'user-1',
          role: 'authenticated',
          exp: Math.floor(Date.now() / 1000) + 3600,
          ...payload,
        })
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

// Every test uses its own storage key, so the JWKS cache (shared per storage key) starts empty.
let clientCounter = 0
const nextStorageKey = () => `getclaims-cache-${++clientCounter}`

function jwksFetch(keys: () => JWK[]) {
  return jest.fn(async () => {
    // Answer on a later tick, like a real request would
    await new Promise((resolve) => setTimeout(resolve, 5))
    return new Response(JSON.stringify({ keys: keys() }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

function createClient(storageKey: string, fetch: jest.Mock) {
  return new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: false,
    storageKey,
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
}

describe('getClaims() key and JWKS reuse', () => {
  let importKey: jest.SpyInstance

  beforeEach(() => {
    importKey = jest.spyOn(crypto.subtle, 'importKey')
  })

  afterEach(() => {
    importKey.mockRestore()
    jest.restoreAllMocks()
  })

  describe('imported key', () => {
    test('imports the signing key once for repeated calls', async () => {
      const signer = await createSigner('key-1')
      const fetch = jwksFetch(() => [signer.jwk])
      const client = createClient(nextStorageKey(), fetch)

      for (let i = 0; i < 5; i++) {
        const { data, error } = await client.getClaims(await signer.sign({ n: i }))
        expect(error).toBeNull()
        expect(data?.claims.n).toBe(i)
      }

      expect(importKey).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    test('a reused key still rejects a token with a bad signature', async () => {
      const signer = await createSigner('key-1')
      const other = await createSigner('key-1') // same kid, different key
      const client = createClient(
        nextStorageKey(),
        jwksFetch(() => [signer.jwk])
      )

      expect((await client.getClaims(await signer.sign())).error).toBeNull()

      const { data, error } = await client.getClaims(await other.sign())
      expect(data).toBeNull()
      expect(error?.name).toBe('AuthInvalidJwtError')
      expect(importKey).toHaveBeenCalledTimes(1)
    })

    test('imports again when the JWKS is fetched again', async () => {
      const first = await createSigner('key-1')
      const second = await createSigner('key-2')
      let keys = [first.jwk]
      const fetch = jwksFetch(() => keys)
      const client = createClient(nextStorageKey(), fetch)

      expect((await client.getClaims(await first.sign())).error).toBeNull()

      // The project rotates its key: a token with an unknown kid makes the client refetch
      keys = [second.jwk, first.jwk]
      expect((await client.getClaims(await second.sign())).error).toBeNull()
      expect((await client.getClaims(await first.sign())).error).toBeNull()
      expect((await client.getClaims(await second.sign())).error).toBeNull()

      expect(fetch).toHaveBeenCalledTimes(2)
      // key-1 from the first JWKS, then key-2 and key-1 from the second
      expect(importKey).toHaveBeenCalledTimes(3)
    })

    test('reuses the key of a jwks object passed by the caller, per object', async () => {
      const signer = await createSigner('key-1')
      const other = await createSigner('key-1') // same kid, different key
      const fetch = jwksFetch(() => [])
      const client = createClient(nextStorageKey(), fetch)
      const jwks = { keys: [signer.jwk] }

      for (let i = 0; i < 3; i++) {
        expect((await client.getClaims(await signer.sign(), { jwks })).error).toBeNull()
      }
      expect(importKey).toHaveBeenCalledTimes(1)

      // A different JWK object is a different key, even with the same kid
      const result = await client.getClaims(await signer.sign(), { jwks: { keys: [other.jwk] } })
      expect(result.error?.name).toBe('AuthInvalidJwtError')
      expect(importKey).toHaveBeenCalledTimes(2)
      expect(fetch).not.toHaveBeenCalled()
    })
    test('imports again when a caller changes the key material of a JWK in place', async () => {
      const signer = await createSigner('key-1')
      const replacement = await createSigner('key-1') // same kid, different key
      const fetch = jwksFetch(() => [])
      const client = createClient(nextStorageKey(), fetch)
      const jwk = { ...signer.jwk }
      const jwks = { keys: [jwk] }

      expect((await client.getClaims(await signer.sign(), { jwks })).error).toBeNull()
      expect(importKey).toHaveBeenCalledTimes(1)

      Object.assign(jwk, replacement.jwk)

      const oldKeyResult = await client.getClaims(await signer.sign(), { jwks })
      expect(oldKeyResult.error?.name).toBe('AuthInvalidJwtError')
      expect((await client.getClaims(await replacement.sign(), { jwks })).error).toBeNull()
      expect(importKey).toHaveBeenCalledTimes(2)
    })

    test.each([
      ['key_ops without verify', { key_ops: ['sign'] }],
      ['use other than sig', { use: 'enc' }],
      ['ext false', { ext: false }],
      ['an alg for another curve', { alg: 'ES384' }],
    ])('imports again, and rejects, when a JWK changed in place to %s', async (_name, change) => {
      const signer = await createSigner('key-1')
      const fetch = jwksFetch(() => [])
      const client = createClient(nextStorageKey(), fetch)
      const jwk = { ...signer.jwk }
      const jwks = { keys: [jwk] }

      expect((await client.getClaims(await signer.sign(), { jwks })).error).toBeNull()
      expect(importKey).toHaveBeenCalledTimes(1)

      Object.assign(jwk, change)

      const result = await client.getClaims(await signer.sign(), { jwks }).catch((error) => ({
        data: null,
        error,
      }))
      expect(result.data).toBeNull()
      expect(result.error).not.toBeNull()
      expect(importKey).toHaveBeenCalledTimes(2)
    })
  })

  describe('in-flight JWKS request', () => {
    test('concurrent calls on a cold client send one request', async () => {
      const signer = await createSigner('key-1')
      const fetch = jwksFetch(() => [signer.jwk])
      const client = createClient(nextStorageKey(), fetch)
      const jwt = await signer.sign()

      const results = await Promise.all(Array.from({ length: 10 }, () => client.getClaims(jwt)))

      for (const { data, error } of results) {
        expect(error).toBeNull()
        expect(data?.claims.sub).toBe('user-1')
      }
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    test('a failed request fails the calls that joined it, and the next call tries again', async () => {
      const signer = await createSigner('key-1')
      const ok = jwksFetch(() => [signer.jwk])
      let down = true
      const fetch = jest.fn(async () => {
        if (down) {
          await new Promise((resolve) => setTimeout(resolve, 5))
          throw new TypeError('fetch failed')
        }
        return ok()
      })
      const client = createClient(nextStorageKey(), fetch)
      const jwt = await signer.sign()

      const failed = await Promise.all([client.getClaims(jwt), client.getClaims(jwt)])
      for (const { data, error } of failed) {
        expect(data).toBeNull()
        expect(error?.name).toBe('AuthRetryableFetchError')
      }
      expect(fetch).toHaveBeenCalledTimes(1)

      down = false
      const { error } = await client.getClaims(jwt)
      expect(error).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(2)
    })
  })
})
