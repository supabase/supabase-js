import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { createClient } from '../../src/index'

describe('Accept-Encoding on the wire', () => {
  let server: http.Server
  let url: string
  const seen: { path: string; acceptEncoding: string | undefined }[] = []
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  const runOnCloudflareWorkers = () =>
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Cloudflare-Workers' },
      configurable: true,
    })

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push({ path: req.url ?? '', acceptEncoding: req.headers['accept-encoding'] })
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

  afterEach(() => {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator)
    } else {
      delete (globalThis as any).navigator
    }
  })

  const services = ['/rest/v1/', '/storage/v1/', '/functions/v1/', '/auth/v1/']

  const acceptEncodingPerService = async (headers?: Record<string, string>) => {
    const client = createClient(url, 'some.fake.key', {
      global: { headers },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    await client.from('table').select()
    await client.storage.from('bucket').list()
    await client.functions.invoke('function-name')
    await client.auth.signInWithPassword({ email: 'a@b.co', password: 'password' })

    return services.map((service) => seen.find((r) => r.path.startsWith(service))?.acceptEncoding)
  }

  test('every service asks for gzip on Cloudflare Workers', async () => {
    runOnCloudflareWorkers()

    expect(await acceptEncodingPerService()).toEqual(services.map(() => 'gzip'))
  })

  test("a caller's Accept-Encoding wins on Cloudflare Workers", async () => {
    runOnCloudflareWorkers()

    expect(await acceptEncodingPerService({ 'accept-encoding': 'identity' })).toEqual(
      services.map(() => 'identity')
    )
  })

  test("other runtimes keep the runtime's own Accept-Encoding", async () => {
    await fetch(`${url}/plain`)
    const runtimeDefault = seen.pop()!.acceptEncoding

    expect(runtimeDefault).toBeDefined()
    expect(await acceptEncodingPerService()).toEqual(services.map(() => runtimeDefault))
  })
})
