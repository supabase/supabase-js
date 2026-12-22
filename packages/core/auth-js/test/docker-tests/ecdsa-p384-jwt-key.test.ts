/**
 * Docker-only tests: ECDSA P-384 JWT key
 *
 * These tests require a GoTrue instance configured with an ECDSA P-384 JWT key.
 *
 * Run with: npx nx test:docker auth-js
 */

import { ecdsaP384JWTKeyClient, DOCKER_URLS } from './clients'
import { mockUserCredentials } from '../lib/utils'
import { decodeJWT } from '../../src/lib/helpers'

describe('Docker: ECDSA P-384 JWT key', () => {
  test('getClaims fetches JWKS to verify asymmetric jwt', async () => {
    const fetchedUrls: string[] = []

    ecdsaP384JWTKeyClient['fetch'] = async (url: RequestInfo | URL, options = {}) => {
      fetchedUrls.push(url.toString())
      const response = await globalThis.fetch(url, options)
      return response
    }

    const { email, password } = mockUserCredentials()
    const {
      data: { user, session },
      error: initialError,
    } = await ecdsaP384JWTKeyClient.signUp({
      email,
      password,
    })
    expect(initialError).toBeNull()
    expect(user).not.toBeNull()
    expect(session).not.toBeNull()

    const decoded = decodeJWT(session!.access_token)
    expect(decoded.header.alg).toEqual('ES384')

    const { data, error } = await ecdsaP384JWTKeyClient.getClaims()
    expect(error).toBeNull()
    expect(data?.claims.email).toEqual(user?.email)

    expect(fetchedUrls).toEqual([
      DOCKER_URLS.ECDSA_P384_JWT_KEY + '/signup',
      DOCKER_URLS.ECDSA_P384_JWT_KEY + '/.well-known/jwks.json',
    ])
  })
})
