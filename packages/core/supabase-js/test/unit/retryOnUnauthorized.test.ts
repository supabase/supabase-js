import { createClient } from '../../src/index'
import { fetchWithAuth, isSameTokenPrincipal } from '../../src/lib/fetch'

const URL = 'https://example.supabase.co'
const KEY = 'test-anon-key'

function makeSessionPayload(accessToken: string, refreshToken: string) {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: 'user-1',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'user@example.com',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  }
}

function createMemoryStorage(initialSession: ReturnType<typeof makeSessionPayload>) {
  const map = new Map<string, string>([['sb-example-auth-token', JSON.stringify(initialSession)]])
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

describe('global.retryOnUnauthorized', () => {
  test('is disabled by default and does not refresh on 401', async () => {
    const storage = createMemoryStorage(makeSessionPayload('expired-jwt', 'refresh-1'))
    const mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'JWT expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    )

    const client = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage, persistSession: true },
      global: { fetch: mockFetch },
    })

    const res = await client.from('items').select('*')
    expect(res.status).toBe(401)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  test('refreshes once across concurrent 401s and retries PostgREST, Storage, and Functions', async () => {
    const storage = createMemoryStorage(makeSessionPayload('stale-jwt', 'refresh-1'))
    let refreshCalls = 0
    const seenAuthHeaders: Array<{ url: string; auth: string | null }> = []

    const mockFetch = jest
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        const auth = headers.get('Authorization')

        if (url.includes('/auth/v1/token?grant_type=refresh_token')) {
          refreshCalls += 1
          await new Promise((r) => setTimeout(r, 15))
          return new Response(JSON.stringify(makeSessionPayload('fresh-jwt', 'refresh-2')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }

        seenAuthHeaders.push({ url, auth })

        if (auth !== 'Bearer fresh-jwt') {
          return new Response(JSON.stringify({ message: 'JWT expired' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          })
        }

        if (url.includes('/rest/v1/')) {
          return new Response(JSON.stringify([{ id: 1 }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }

        if (url.includes('/storage/v1/')) {
          return new Response('ok', { status: 200 })
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })

    const client = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage, persistSession: true },
      global: { fetch: mockFetch, retryOnUnauthorized: true },
    })

    const [dbRes, storageRes, fnRes] = await Promise.all([
      client.from('items').select('*'),
      client.storage.from('avatars').download('a.txt'),
      client.functions.invoke('hello', { body: { name: 'ada' } }),
    ])

    expect(refreshCalls).toBe(1)
    expect(dbRes.data).toEqual([{ id: 1 }])
    expect(storageRes.error).toBeNull()
    expect(fnRes.data).toEqual({ ok: true })
    expect(seenAuthHeaders.filter((h) => h.auth === 'Bearer stale-jwt')).toHaveLength(3)
    expect(seenAuthHeaders.filter((h) => h.auth === 'Bearer fresh-jwt')).toHaveLength(3)
  })

  test('returns second 401 to caller without looping', async () => {
    const storage = createMemoryStorage(makeSessionPayload('stale-jwt', 'refresh-1'))
    let restCalls = 0
    let refreshCalls = 0

    const mockFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/auth/v1/token?grant_type=refresh_token')) {
        refreshCalls += 1
        return new Response(JSON.stringify(makeSessionPayload('fresh-jwt', 'refresh-2')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      restCalls += 1
      return new Response(JSON.stringify({ message: 'Still unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })

    const client = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage, persistSession: true },
      global: { fetch: mockFetch, retryOnUnauthorized: true },
    })

    const res = await client.from('items').select('*')
    expect(res.status).toBe(401)
    expect(refreshCalls).toBe(1)
    expect(restCalls).toBe(2)
  })

  test('uses single-flight third-party accessToken callback instead of refreshSession', async () => {
    let returnFresh = false
    const accessToken = jest.fn(async () => {
      if (!returnFresh) {
        return 'third-party-old'
      }
      await new Promise((r) => setTimeout(r, 15))
      return 'third-party-fresh'
    })

    const seenAuthHeaders: Array<string | null> = []
    const mockFetch = jest
      .fn()
      .mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('Authorization')
        seenAuthHeaders.push(auth)
        if (auth === 'Bearer third-party-fresh') {
          return new Response(JSON.stringify([{ ok: true }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        returnFresh = true
        return new Response(JSON.stringify({ message: 'expired' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      })

    const client = createClient(URL, KEY, {
      accessToken,
      global: { fetch: mockFetch, retryOnUnauthorized: true },
    })
    // Wait for constructor's initial realtime.setAuth read to settle.
    await new Promise((r) => setTimeout(r, 0))
    accessToken.mockClear()

    const [a, b] = await Promise.all([
      client.from('items').select('*'),
      client.from('other').select('*'),
    ])

    expect(a.data).toEqual([{ ok: true }])
    expect(b.data).toEqual([{ ok: true }])
    // 2 initial reads + 1 shared single-flight refresh read
    expect(accessToken).toHaveBeenCalledTimes(3)
    expect(seenAuthHeaders.filter((h) => h === 'Bearer third-party-old')).toHaveLength(2)
    expect(seenAuthHeaders.filter((h) => h === 'Bearer third-party-fresh')).toHaveLength(2)
  })

  test('retries replayable bodies and skips streams, non-project URLs, and explicit Authorization', async () => {
    const refreshAccessToken = jest.fn().mockResolvedValue('fresh-token')
    const baseFetch = jest.fn().mockImplementation(async (_input: RequestInfo | URL, init) => {
      const auth = new Headers(init?.headers).get('Authorization')
      if (auth === 'Bearer fresh-token') {
        return new Response('ok', { status: 200 })
      }
      return new Response('unauthorized', { status: 401 })
    })

    const wrapped = fetchWithAuth(
      KEY,
      `${URL}/api`,
      async () => 'old-token',
      baseFetch,
      undefined,
      {
        retryOnUnauthorized: true,
        refreshAccessToken,
      }
    )

    const formData = new FormData()
    formData.append('name', 'file')
    formData.append('file', new Blob(['hello']))

    const replayableBodies: Array<BodyInit | undefined> = [
      undefined,
      'text-body',
      new URLSearchParams({ a: '1' }),
      new ArrayBuffer(4),
      new Uint8Array([1, 2]),
      new Blob(['blob-data']),
      formData,
    ]

    for (const body of replayableBodies) {
      baseFetch.mockClear()
      refreshAccessToken.mockClear()
      const res = await wrapped(`${URL}/api/rest/v1/items`, { method: 'POST', body })
      expect(res.status).toBe(200)
      expect(refreshAccessToken).toHaveBeenCalledTimes(1)
      expect(baseFetch).toHaveBeenCalledTimes(2)
    }

    // ReadableStream body must not be retried
    baseFetch.mockClear()
    refreshAccessToken.mockClear()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.close()
      },
    })
    const streamRes = await wrapped(`${URL}/api/storage/v1/object/a/b`, {
      method: 'POST',
      body: stream,
    })
    expect(streamRes.status).toBe(401)
    expect(refreshAccessToken).not.toHaveBeenCalled()
    expect(baseFetch).toHaveBeenCalledTimes(1)

    // External origin and path outside baseUrl must not refresh or retry
    baseFetch.mockClear()
    refreshAccessToken.mockClear()
    const externalRes = await wrapped('https://evil.example/rest/v1/items')
    expect(externalRes.status).toBe(401)
    const outsideBasePathRes = await wrapped(`${URL}/other/rest/v1/items`)
    expect(outsideBasePathRes.status).toBe(401)
    expect(refreshAccessToken).not.toHaveBeenCalled()

    // Explicit caller Authorization header must not trigger refresh or overwrite
    baseFetch.mockClear()
    refreshAccessToken.mockClear()
    const customAuthRes = await wrapped(`${URL}/api/rest/v1/items`, {
      headers: { Authorization: 'Bearer custom-caller-jwt' },
    })
    expect(customAuthRes.status).toBe(401)
    expect(refreshAccessToken).not.toHaveBeenCalled()
  })

  test('does not retry when refresh returns the same token', async () => {
    const refreshAccessToken = jest.fn().mockResolvedValue('same-token')
    const baseFetch = jest.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }))

    const wrapped = fetchWithAuth(KEY, URL, async () => 'same-token', baseFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken,
    })

    const res = await wrapped(`${URL}/rest/v1/items`)
    expect(res.status).toBe(401)
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(baseFetch).toHaveBeenCalledTimes(1)
  })

  test('aborts stalled refresh wait via signal without cancelling shared refresh', async () => {
    let resolveShared!: (token: string | null) => void
    const sharedRefresh = new Promise<string | null>((resolve) => {
      resolveShared = resolve
    })
    const refreshAccessToken = jest.fn(() => sharedRefresh)
    const baseFetch = jest.fn().mockImplementation(async (_input: RequestInfo | URL, init) => {
      const auth = new Headers(init?.headers).get('Authorization')
      if (auth === 'Bearer fresh-token') {
        return new Response('ok', { status: 200 })
      }
      return new Response('unauthorized', { status: 401 })
    })

    const wrapped = fetchWithAuth(KEY, URL, async () => 'old-token', baseFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken,
    })

    const ac = new AbortController()
    const abortedCall = wrapped(`${URL}/rest/v1/a`, { signal: ac.signal })
    const siblingCall = wrapped(`${URL}/rest/v1/b`)

    await new Promise((r) => setTimeout(r, 15))
    ac.abort(new Error('timeout'))
    await expect(abortedCall).rejects.toThrow('timeout')

    resolveShared('fresh-token')
    const siblingRes = await siblingCall
    expect(siblingRes.status).toBe(200)
  })

  test('clears _unauthorizedRefreshPromise after a synchronous accessToken throw', async () => {
    let calls = 0
    const accessToken = jest.fn(() => {
      calls += 1
      // Call 1: constructor setAuth
      // Call 2: first request _getSessionToken
      // Call 3: first 401 refresh -> throw synchronously!
      // Call 4: second request _getSessionToken
      // Call 5: second 401 refresh -> recover
      if (calls === 3) {
        throw new Error('sync provider failure')
      }
      if (calls >= 5) {
        return Promise.resolve('recovered-token')
      }
      return Promise.resolve('stale-token')
    })

    const mockFetch = jest
      .fn()
      .mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('Authorization')
        if (auth === 'Bearer recovered-token') {
          return new Response(JSON.stringify([{ ok: true }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ message: 'expired' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      })

    const client = createClient(URL, KEY, {
      accessToken,
      global: { fetch: mockFetch, retryOnUnauthorized: true },
    })

    await new Promise((r) => setTimeout(r, 0))
    const first = await client.from('items').select('*')
    expect(first.status).toBe(401)

    // Subsequent 401 must invoke accessToken() again instead of reading a stale cached promise.
    const second = await client.from('items').select('*')
    expect(second.data).toEqual([{ ok: true }])
    expect(calls).toBe(5)
  })

  test('preserves Request Authorization and signal, snapshots mutable bodies, and blocks cross-account retry', async () => {
    // 1. Request input Authorization header is preserved (not dropped when init.headers omitted)
    const refreshSpy = jest.fn().mockResolvedValue('should-not-use')
    const seenReqAuth: Array<string | null> = []
    const baseFetch = jest.fn().mockImplementation(async (_input: RequestInfo | URL, init) => {
      seenReqAuth.push(new Headers(init?.headers).get('Authorization'))
      return new Response('ok', { status: 200 })
    })
    const wrapped = fetchWithAuth(KEY, URL, async () => 'session-jwt', baseFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken: refreshSpy,
    })
    const reqWithAuth = new Request(`${URL}/rest/v1/items`, {
      headers: { Authorization: 'Bearer req-caller-jwt' },
    })
    await wrapped(reqWithAuth)
    expect(seenReqAuth).toEqual(['Bearer req-caller-jwt'])
    expect(refreshSpy).not.toHaveBeenCalled()

    // 2. Aborting Request.signal cancels stalled refresh wait
    let resolveSlow!: (token: string | null) => void
    const slowRefresh = jest.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveSlow = resolve
        })
    )
    const unauthorizedFetch = jest
      .fn()
      .mockResolvedValue(new Response('unauthorized', { status: 401 }))
    const wrappedSignal = fetchWithAuth(
      KEY,
      URL,
      async () => 'user-a-token',
      unauthorizedFetch,
      undefined,
      {
        retryOnUnauthorized: true,
        refreshAccessToken: slowRefresh,
      }
    )
    const reqAc = new AbortController()
    const abortableReq = new Request(`${URL}/rest/v1/items`, { signal: reqAc.signal })
    const signalPromise = wrappedSignal(abortableReq)
    await new Promise((r) => setTimeout(r, 15))
    reqAc.abort(new Error('request-aborted'))
    await expect(signalPromise).rejects.toThrow('request-aborted')
    resolveSlow('user-a-token-2')

    // 3. Snapshots mutable FormData / URLSearchParams before initial fetch
    const capturedFormNames: string[] = []
    let releaseRefresh!: (token: string | null) => void
    const bodyFetch = jest
      .fn()
      .mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const fd = init?.body as FormData
        capturedFormNames.push(String(fd.get('field')))
        if (new Headers(init?.headers).get('Authorization') === 'Bearer fresh-token') {
          return new Response('ok', { status: 200 })
        }
        return new Response('unauthorized', { status: 401 })
      })
    const wrappedBody = fetchWithAuth(KEY, URL, async () => 'old-token', bodyFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken: () =>
        new Promise((resolve) => {
          releaseRefresh = resolve
        }),
    })
    const mutableForm = new FormData()
    mutableForm.set('field', 'original-value')
    const retryPromise = wrappedBody(`${URL}/rest/v1/items`, { method: 'POST', body: mutableForm })
    await new Promise((r) => setTimeout(r, 15))
    // Mutate after initial fetch while refresh is in flight
    mutableForm.set('field', 'mutated-later')
    releaseRefresh('fresh-token')
    const retryRes = await retryPromise
    expect(retryRes.status).toBe(200)
    expect(capturedFormNames).toEqual(['original-value', 'original-value'])

    // 4. Rejects retry if account switched from user A to user B
    const makeJwt = (sub: string, jti: string) => {
      const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
      const p = Buffer.from(JSON.stringify({ sub, jti })).toString('base64url')
      return `${h}.${p}.sig`
    }
    const userAJwt = makeJwt('user-a', '1')
    const userBJwt = makeJwt('user-b', '2')
    const storageMap = new Map<string, string>([
      ['sb-example-auth-token', JSON.stringify(makeSessionPayload(userAJwt, 'r-a'))],
    ])
    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v)
      },
      removeItem: (k: string) => {
        storageMap.delete(k)
      },
    }
    const switchFetch = jest.fn().mockImplementation(async () => {
      // Simulate user B signing in while user A's request is in flight -> 401
      storageMap.set(
        'sb-example-auth-token',
        JSON.stringify({
          ...makeSessionPayload(userBJwt, 'r-b'),
          user: { ...makeSessionPayload(userBJwt, 'r-b').user, id: 'user-b' },
        })
      )
      return new Response(JSON.stringify({ message: 'expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const client = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage, persistSession: true },
      global: { fetch: switchFetch, retryOnUnauthorized: true },
    })
    const switchedRes = await client.from('items').select('*')
    expect(switchedRes.status).toBe(401)
    expect(switchFetch).toHaveBeenCalledTimes(1)
  })

  it('rejects cross-issuer JWTs, handles null body/signal overrides, snapshots URLs, and avoids subscriber deadlocks', async () => {
    const makeJwtWithIss = (sub: string, iss: string, jti: string) => {
      const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
      const p = Buffer.from(JSON.stringify({ sub, iss, jti })).toString('base64url')
      return `${h}.${p}.sig`
    }

    // 1. Cross-issuer JWT rejection even with identical sub
    const crossIssFetch = jest.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }))
    const wrappedCrossIss = fetchWithAuth(
      KEY,
      URL,
      async () => makeJwtWithIss('user-a', 'https://a.supabase.co/auth/v1', '1'),
      crossIssFetch,
      undefined,
      {
        retryOnUnauthorized: true,
        refreshAccessToken: async () =>
          makeJwtWithIss('user-a', 'https://b.supabase.co/auth/v1', '2'),
      }
    )
    const crossIssRes = await wrappedCrossIss(`${URL}/rest/v1/items`)
    expect(crossIssRes.status).toBe(401)
    expect(crossIssFetch).toHaveBeenCalledTimes(1)

    // 2. init.body: null with a streamed Request body skips retry
    const streamReq = new Request(`${URL}/rest/v1/items`, {
      method: 'POST',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('streamed'))
          controller.close()
        },
      }),
      // @ts-expect-error Node fetch requires duplex on streamed Request
      duplex: 'half',
    })
    const nullBodyFetch = jest.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }))
    const wrappedNullBody = fetchWithAuth(KEY, URL, async () => 'tok-1', nullBodyFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken: async () => 'tok-2',
    })
    const nullBodyRes = await wrappedNullBody(streamReq, { body: null })
    expect(nullBodyRes.status).toBe(401)
    expect(nullBodyFetch).toHaveBeenCalledTimes(1)

    // 3. init.signal: null detaches Request.signal instead of inheriting abort
    let resolveDetachedRefresh!: (token: string | null) => void
    const detachedFetch = jest.fn().mockImplementation(async (_input, init) => {
      if (new Headers(init?.headers).get('Authorization') === 'Bearer tok-fresh') {
        return new Response('ok', { status: 200 })
      }
      return new Response('unauthorized', { status: 401 })
    })
    const wrappedDetached = fetchWithAuth(
      KEY,
      URL,
      async () => 'tok-old',
      detachedFetch,
      undefined,
      {
        retryOnUnauthorized: true,
        refreshAccessToken: () =>
          new Promise((resolve) => {
            resolveDetachedRefresh = resolve
          }),
      }
    )
    const ac = new AbortController()
    const detachedReq = new Request(`${URL}/rest/v1/items`, { signal: ac.signal })
    const detachedPromise = wrappedDetached(detachedReq, { signal: null })
    await new Promise((r) => setTimeout(r, 15))
    ac.abort(new Error('ignored-parent-signal'))
    resolveDetachedRefresh('tok-fresh')
    const detachedRes = await detachedPromise
    expect(detachedRes.status).toBe(200)
    expect(detachedFetch).toHaveBeenCalledTimes(2)

    // 4. Mutating URL instance in flight cannot retarget retry to another host
    let releaseUrlRefresh!: (token: string | null) => void
    const seenUrls: string[] = []
    const urlFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL, init) => {
      seenUrls.push(input instanceof globalThis.URL ? input.href : String(input))
      if (new Headers(init?.headers).get('Authorization') === 'Bearer tok-fresh') {
        return new Response('ok', { status: 200 })
      }
      return new Response('unauthorized', { status: 401 })
    })
    const wrappedUrl = fetchWithAuth(KEY, URL, async () => 'tok-old', urlFetch, undefined, {
      retryOnUnauthorized: true,
      refreshAccessToken: () =>
        new Promise((resolve) => {
          releaseUrlRefresh = resolve
        }),
    })
    const targetUrl = new globalThis.URL(`${URL}/rest/v1/items`)
    const urlPromise = wrappedUrl(targetUrl)
    await new Promise((r) => setTimeout(r, 15))
    targetUrl.hostname = 'attacker.example'
    releaseUrlRefresh('tok-fresh')
    const urlRes = await urlPromise
    expect(urlRes.status).toBe(200)
    expect(seenUrls).toEqual([`${URL}/rest/v1/items`, `${URL}/rest/v1/items`])

    // 5. A 401 inside an awaited TOKEN_REFRESHED subscriber settles without deadlocking
    const storage = createMemoryStorage(makeSessionPayload('tok-0', 'r-0'))
    const customFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href
      if (urlStr.includes('/auth/v1/token')) {
        return new Response(JSON.stringify(makeSessionPayload('tok-1', 'r-1')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (urlStr.includes('/rest/v1/subscriber_table')) {
        return new Response(JSON.stringify({ message: 'still denied' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      const auth = new Headers(init?.headers).get('Authorization')
      if (auth === 'Bearer tok-1') {
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ message: 'expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const client = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage, persistSession: true },
      global: { fetch: customFetch, retryOnUnauthorized: true },
    })
    let subscriberStatus: number | undefined
    client.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED') {
        const res = await client.from('subscriber_table').select('*')
        subscriberStatus = res.status
      }
    })
    const outerRes = await client.from('items').select('*')
    expect(outerRes.status).toBe(200)
    expect(subscriberStatus).toBe(401)

    // 6. When refreshSession() returns the SAME token and subscriber gets 401 on it, no deadlock occurs
    const sameStorage = createMemoryStorage(makeSessionPayload('tok-same', 'r-0'))
    const sameFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href
      if (urlStr.includes('/auth/v1/token')) {
        return new Response(JSON.stringify(makeSessionPayload('tok-same', 'r-1')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ message: 'still denied' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const sameClient = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage: sameStorage, persistSession: true },
      global: { fetch: sameFetch, retryOnUnauthorized: true },
    })
    let sameSubscriberStatus: number | undefined
    sameClient.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED') {
        const res = await sameClient.from('subscriber_table').select('*')
        sameSubscriberStatus = res.status
      }
    })
    const sameOuterRes = await sameClient.from('items').select('*')
    expect(sameOuterRes.status).toBe(401)
    expect(sameSubscriberStatus).toBe(401)

    // 7. Explicit auth.refreshSession() triggering subscriber 401 on the newly issued token does not deadlock
    const explicitStorage = createMemoryStorage(makeSessionPayload('tok-a', 'r-a'))
    let tokenSeq = 0
    const explicitFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href
      if (urlStr.includes('/auth/v1/token')) {
        tokenSeq += 1
        return new Response(
          JSON.stringify(makeSessionPayload(`tok-b-${tokenSeq}`, `r-b-${tokenSeq}`)),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      }
      if (urlStr.includes('/rest/v1/subscriber_table')) {
        return new Response(JSON.stringify({ message: 'denied' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      const auth = new Headers(init?.headers).get('Authorization')
      if (auth === 'Bearer tok-b-2') {
        return new Response(JSON.stringify([{ id: 2 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ message: 'expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const explicitClient = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage: explicitStorage, persistSession: true },
      global: { fetch: explicitFetch, retryOnUnauthorized: true },
    })
    let explicitSubStatus: number | undefined
    explicitClient.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED' && tokenSeq === 1) {
        const res = await explicitClient.from('subscriber_table').select('*')
        explicitSubStatus = res.status
      }
    })
    const refreshResult = await explicitClient.auth.refreshSession()
    expect(refreshResult.data.session?.access_token).toBe('tok-b-1')
    expect(explicitSubStatus).toBe(401)
    // Subsequent 401 on tok-b-1 after explicit refresh finishes still triggers a normal retry
    const afterExplicitRes = await explicitClient.from('items').select('*')
    expect(afterExplicitRes.status).toBe(200)

    // 8. Concurrent tok-old 401 during explicit refresh subscriber wait does not wipe _refreshIssuedToken
    const concStorage = createMemoryStorage(makeSessionPayload('tok-old', 'r-0'))
    let releaseSubStep!: () => void
    const subEntered = new Promise<void>((resolve) => {
      releaseSubStep = resolve
    })
    let releaseOldReq!: () => void
    const holdOldReq = new Promise<void>((resolve) => {
      releaseOldReq = resolve
    })
    let resolveOldReqDispatched!: () => void
    const oldReqDispatched = new Promise<void>((resolve) => {
      resolveOldReqDispatched = resolve
    })
    const concFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href
      if (urlStr.includes('/auth/v1/token')) {
        return new Response(JSON.stringify(makeSessionPayload('tok-new', 'r-1')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (urlStr.includes('/rest/v1/subscriber_after_conc')) {
        return new Response(JSON.stringify({ message: 'denied' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      const authHeader = new Headers(init?.headers).get('Authorization')
      if (authHeader === 'Bearer tok-new') {
        return new Response(JSON.stringify([{ id: 3 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (authHeader === 'Bearer tok-old') {
        resolveOldReqDispatched()
      }
      await holdOldReq
      return new Response(JSON.stringify({ message: 'expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const concClient = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage: concStorage, persistSession: true },
      global: { fetch: concFetch, retryOnUnauthorized: true },
    })
    let concSubStatus: number | undefined
    let holdSubResolve!: () => void
    const holdSubPromise = new Promise<void>((resolve) => {
      holdSubResolve = resolve
    })
    concClient.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED') {
        releaseSubStep()
        await holdSubPromise
        const res = await concClient.from('subscriber_after_conc').select('*')
        concSubStatus = res.status
      }
    })
    // Execute tok-old request first so fetch receives tok-old before refresh updates storage
    const oldReqPromise = Promise.resolve(concClient.from('items').select('*'))
    await oldReqDispatched
    const explicitConcurrentRefresh = concClient.auth.refreshSession()
    await subEntered
    // Let tok-old receive 401 while subscriber is paused inside TOKEN_REFRESHED
    releaseOldReq()
    await new Promise((r) => setTimeout(r, 15))
    holdSubResolve()
    const [refreshDone, oldReqDone] = await Promise.all([explicitConcurrentRefresh, oldReqPromise])
    expect(refreshDone.data.session?.access_token).toBe('tok-new')
    expect(oldReqDone.status).toBe(200)
    expect(concSubStatus).toBe(401)

    // 9. Rejection on refreshingDeferred clears _refreshIssuedToken without creating unhandledRejection
    let rejectDeferred!: (err: Error) => void
    const rejectedPromise = new Promise<never>((_resolve, reject) => {
      rejectDeferred = reject
    })
    rejectedPromise.catch(() => {})
    ;(
      explicitClient.auth as unknown as { refreshingDeferred: { promise: Promise<unknown> } | null }
    ).refreshingDeferred = {
      promise: rejectedPromise,
    }
    ;(
      explicitClient as unknown as {
        _handleTokenChanged: (e: string, s: string, t?: string, u?: string) => void
      }
    )._handleTokenChanged('TOKEN_REFRESHED', 'CLIENT', 'tok-reject', 'user-1')
    expect(
      (explicitClient as unknown as { _refreshIssuedToken: string | null })._refreshIssuedToken
    ).toBe('tok-reject')
    rejectDeferred(new Error('sub failed'))
    await Promise.resolve()
    await Promise.resolve()
    expect(
      (explicitClient as unknown as { _refreshIssuedToken: string | null })._refreshIssuedToken
    ).toBeNull()
    ;(explicitClient.auth as unknown as { refreshingDeferred: null }).refreshingDeferred = null

    // 10. TOKEN_REFRESHED subscriber awaiting an already-dispatched request that gets 401 does not deadlock
    const deadlockStorage = createMemoryStorage(makeSessionPayload('tok-dead-0', 'r-0'))
    let releasePreReq!: () => void
    const holdPreReq = new Promise<void>((resolve) => {
      releasePreReq = resolve
    })
    let resolveHeldDispatched!: () => void
    const heldDispatched = new Promise<void>((resolve) => {
      resolveHeldDispatched = resolve
    })
    const deadlockFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href
      if (urlStr.includes('/auth/v1/token')) {
        return new Response(JSON.stringify(makeSessionPayload('tok-dead-1', 'r-1')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const auth = new Headers(init?.headers).get('Authorization')
      if (auth === 'Bearer tok-dead-1') {
        return new Response(JSON.stringify([{ ok: true }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (urlStr.includes('/rest/v1/held_table')) {
        if (auth === 'Bearer tok-dead-0') {
          resolveHeldDispatched()
        }
        await holdPreReq
      }
      return new Response(JSON.stringify({ message: 'expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    const deadlockClient = createClient(URL, KEY, {
      auth: { autoRefreshToken: false, storage: deadlockStorage, persistSession: true },
      global: { fetch: deadlockFetch, retryOnUnauthorized: true },
    })
    // Dispatched before refresh with tok-dead-0; waits until TOKEN_REFRESHED releases it
    const heldPromise = Promise.resolve(deadlockClient.from('held_table').select('*'))
    await heldDispatched
    deadlockClient.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED') {
        releasePreReq()
        await heldPromise
      }
    })
    const triggerRes = await deadlockClient.from('items').select('*')
    const heldRes = await heldPromise
    expect(triggerRes.status).toBe(200)
    expect(heldRes.status).toBe(200)
  })

  test('isSameTokenPrincipal decodes UTF-8 non-ASCII JWT claims before comparing', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const rawUtf8Payload = Buffer.from(
      '{"sub":"café","iss":"https://auth.example"}',
      'utf8'
    ).toString('base64url')
    const escapedPayload = Buffer.from(
      '{"sub":"caf\\u00e9","iss":"https://auth.example"}',
      'utf8'
    ).toString('base64url')
    expect(
      isSameTokenPrincipal(`${header}.${rawUtf8Payload}.sig`, `${header}.${escapedPayload}.sig`)
    ).toBe(true)
  })
})
