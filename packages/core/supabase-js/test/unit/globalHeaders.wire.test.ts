import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { createClient } from '../../src/index'
import { mergeHeaders } from '../../src/lib/helpers'

describe('mergeHeaders', () => {
  test('a later value replaces an earlier name that differs only in case, keeping its spelling', () => {
    expect(
      mergeHeaders({ 'X-Client-Info': 'sdk', apikey: 'k' }, { 'x-client-info': 'mine' })
    ).toEqual({ 'X-Client-Info': 'mine', apikey: 'k' })
  })

  test('skips undefined sources and keeps unrelated headers', () => {
    expect(mergeHeaders(undefined, { a: '1' }, undefined, { B: '2' })).toEqual({ a: '1', B: '2' })
  })
})

/**
 * Header names are case-insensitive, so a `global.headers` entry must replace the SDK's own
 * header whatever its casing. These tests send real requests to a local server and read the
 * header as it arrives: Node joins repeated headers with ", ", so a duplicate would show.
 */
describe('global.headers with lowercase names on the wire', () => {
  let server: http.Server
  let url: string
  const seen: { path: string; headers: http.IncomingHttpHeaders }[] = []

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push({ path: req.url ?? '', headers: req.headers })
      res.setHeader('content-type', 'application/json')
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  beforeEach(() => {
    seen.length = 0
  })

  const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }

  test('a lowercase x-client-info replaces the SDK value for every service', async () => {
    const client = createClient(url, 'some.fake.key', {
      global: { headers: { 'x-client-info': 'my-app/1.0.0' } },
      auth,
    })

    await client.from('t').select()
    await client.storage.from('b').list()
    await client.functions.invoke('fn')
    await client.auth.signInWithPassword({ email: 'a@b.co', password: 'pw' })

    for (const service of ['/rest/v1/', '/storage/v1/', '/functions/v1/', '/auth/v1/']) {
      const request = seen.find((r) => r.path.startsWith(service))
      expect(request).toBeDefined()
      expect(request!.headers['x-client-info']).toBe('my-app/1.0.0')
    }
  })

  test('a lowercase authorization replaces the API key bearer on Auth requests', async () => {
    const client = createClient(url, 'some.fake.key', {
      global: { headers: { authorization: 'Bearer caller-token' } },
      auth,
    })

    await client.auth.resetPasswordForEmail('a@b.co')

    const request = seen.find((r) => r.path.startsWith('/auth/v1/'))
    expect(request).toBeDefined()
    expect(request!.headers['authorization']).toBe('Bearer caller-token')
  })

  test('a JWT passed to auth.getUser replaces a lowercase global authorization', async () => {
    const client = createClient(url, 'some.fake.key', {
      global: { headers: { authorization: 'Bearer caller-token' } },
      auth,
    })

    await client.auth.getUser('user-jwt')

    const request = seen.find((r) => r.path.startsWith('/auth/v1/user'))
    expect(request).toBeDefined()
    expect(request!.headers['authorization']).toBe('Bearer user-jwt')
  })
})
