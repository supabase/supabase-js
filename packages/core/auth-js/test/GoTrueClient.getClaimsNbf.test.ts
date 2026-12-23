import GoTrueClient from '../src/GoTrueClient'
import { AuthInvalidJwtError } from '../src/lib/errors'
import type { JWK } from '../src/lib/types'

const b64url = (input: string | Uint8Array) => Buffer.from(input).toString('base64url')
const nowSeconds = () => Math.floor(Date.now() / 1000)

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
    kid: 'key-1',
    alg: 'ES256',
  } as unknown as JWK
})

const sign = async (claims: object, alg = 'ES256', kid = 'key-1') => {
  const header = b64url(JSON.stringify({ alg, typ: 'JWT', ...(kid ? { kid } : {}) }))
  const payload = b64url(JSON.stringify({ sub: 'user-1', exp: nowSeconds() + 3600, ...claims }))
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    Buffer.from(`${header}.${payload}`)
  )
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`
}

const setup = () => {
  const fetch = jest.fn(
    async () =>
      new Response(JSON.stringify({ id: 'user-1', aud: 'authenticated' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  )
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: false,
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
  return { client, fetch }
}

describe('getClaims() nbf check', () => {
  test('accepts a token whose nbf is in the past or within 60 seconds', async () => {
    const { client } = setup()
    const jwks = { keys: [publicJwk] }

    for (const nbf of [nowSeconds() - 10, nowSeconds(), nowSeconds() + 59]) {
      const { data, error } = await client.getClaims(await sign({ nbf }), { jwks })
      expect(error).toBeNull()
      expect(data?.claims.nbf).toBe(nbf)
    }
  })

  test('rejects a locally verified token whose nbf is more than 60 seconds ahead', async () => {
    const { client } = setup()

    const { data, error } = await client.getClaims(await sign({ nbf: nowSeconds() + 120 }), {
      jwks: { keys: [publicJwk] },
    })

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthInvalidJwtError)
    expect(error?.message).toBe('JWT is not yet valid')
  })

  test('rejects a future nbf even when allowExpired is set', async () => {
    const { client } = setup()

    const { error } = await client.getClaims(
      await sign({ nbf: nowSeconds() + 120, exp: nowSeconds() - 10 }),
      { jwks: { keys: [publicJwk] }, allowExpired: true }
    )

    expect(error?.message).toBe('JWT is not yet valid')
  })

  test('checks the signature before nbf', async () => {
    const { client } = setup()
    const token = await sign({ nbf: nowSeconds() + 120 })
    const [header, payload] = token.split('.')
    const forged = `${header}.${payload}.${b64url(new Uint8Array(64))}`

    const { error } = await client.getClaims(forged, { jwks: { keys: [publicJwk] } })

    expect(error?.message).toBe('Invalid JWT signature')
  })

  test('leaves nbf to Auth on the getUser() fallback', async () => {
    const { client, fetch } = setup()

    // No kid: the token is verified by Auth, which checks nbf itself
    const { error } = await client.getClaims(await sign({ nbf: nowSeconds() + 120 }, 'ES256', ''))

    expect(error).toBeNull()
    const urls = fetch.mock.calls.map((call) => String((call as unknown[])[0]))
    expect(urls.some((url) => url.endsWith('/user'))).toBe(true)
    expect(urls.some((url) => url.endsWith('/.well-known/jwks.json'))).toBe(false)
  })
})
