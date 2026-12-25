import {
  createClient,
  isOfflineError,
  OfflineError,
  type ConnectivityStatus,
} from '../../src/index'

const URL = 'http://localhost:3000'
const KEY = 'some.fake.key'

function createConnectivityController(initial: ConnectivityStatus = 'online') {
  let state: ConnectivityStatus = initial
  const listeners = new Set<() => void>()

  return {
    store: {
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      getSnapshot() {
        return state
      },
    },
    set(next: ConnectivityStatus) {
      if (state === next) return
      state = next
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    listenerCount() {
      return listeners.size
    },
  }
}

describe('Shared connectivity signal', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('exposes supabase.connection compatible with useSyncExternalStore and accepts direct store option', () => {
    const controller = createConnectivityController('online')
    const client = createClient(URL, KEY, {
      connectivity: controller.store,
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const observed: ConnectivityStatus[] = []
    expect(client.connection.getSnapshot()).toBe('online')

    const unsub = client.connection.subscribe(() => {
      observed.push(client.connection.getSnapshot())
    })

    controller.set('offline')
    controller.set('online')
    expect(observed).toEqual(['offline', 'online'])

    unsub()
    expect(controller.listenerCount()).toBe(0)
  })

  test('marks default client offline after fetch network errors and recovers on successful response', async () => {
    let shouldFail = true
    const mockFetch = jest.fn().mockImplementation(async () => {
      if (shouldFail) {
        throw new TypeError('Failed to fetch')
      }
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const client = createClient(URL, KEY, {
      global: { fetch: mockFetch },
      db: { retry: false },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const transitions: ConnectivityStatus[] = []
    const unsub = client.connection.subscribe(() => {
      transitions.push(client.connection.getSnapshot())
    })

    const res1 = await client.from('items').select('*')
    expect(res1.error).not.toBeNull()
    expect(client.connection.getSnapshot()).toBe('offline')

    shouldFail = false
    const res2 = await client.from('items').select('*')
    expect(res2.error).toBeNull()
    expect(client.connection.getSnapshot()).toBe('online')
    expect(transitions).toEqual(['offline', 'online'])

    unsub()
  })

  test('does not mark client offline on AbortError', async () => {
    const mockFetch = jest.fn().mockImplementation(async () => {
      const err = new Error('The user aborted a request.')
      err.name = 'AbortError'
      throw err
    })

    const client = createClient(URL, KEY, {
      global: { fetch: mockFetch },
      db: { retry: false },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const res = await client.from('items').select('*')
    expect(res.error).not.toBeNull()
    expect(client.connection.getSnapshot()).toBe('online')
  })

  test('tracks browser navigator.onLine and online/offline events on window', () => {
    const fakeWindow: {
      listeners: Record<string, Set<() => void>>
      addEventListener: (type: string, fn: () => void) => void
      removeEventListener: (type: string, fn: () => void) => void
      dispatch: (type: string) => void
    } = {
      listeners: { online: new Set(), offline: new Set() },
      addEventListener(type, fn) {
        this.listeners[type]?.add(fn)
      },
      removeEventListener(type, fn) {
        this.listeners[type]?.delete(fn)
      },
      dispatch(type) {
        for (const fn of Array.from(this.listeners[type] ?? [])) {
          fn()
        }
      },
    }

    const originalWindow = (globalThis as any).window
    const originalNavigator = (globalThis as any).navigator
    ;(globalThis as any).window = fakeWindow
    ;(globalThis as any).navigator = { onLine: true }

    try {
      const client = createClient(URL, KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      })

      const changes: ConnectivityStatus[] = []
      const unsub = client.connection.subscribe(() => {
        changes.push(client.connection.getSnapshot())
      })

      expect(fakeWindow.listeners.online.size).toBe(1)
      expect(fakeWindow.listeners.offline.size).toBe(1)
      ;(globalThis as any).navigator.onLine = false
      fakeWindow.dispatch('offline')
      expect(client.connection.getSnapshot()).toBe('offline')
      ;(globalThis as any).navigator.onLine = true
      fakeWindow.dispatch('online')
      expect(client.connection.getSnapshot()).toBe('online')
      expect(changes).toEqual(['offline', 'online'])

      unsub()
      expect(fakeWindow.listeners.online.size).toBe(0)
      expect(fakeWindow.listeners.offline.size).toBe(0)
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as any).window
      } else {
        ;(globalThis as any).window = originalWindow
      }
      if (originalNavigator === undefined) {
        delete (globalThis as any).navigator
      } else {
        ;(globalThis as any).navigator = originalNavigator
      }
    }
  })

  test('offlineRequests="wait" holds PostgREST, Storage, and Functions until online and respects AbortSignal', async () => {
    const controller = createConnectivityController('offline')
    const mockFetch = jest.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/rest/v1/')) {
        return new Response(JSON.stringify([{ id: 42 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/storage/v1/')) {
        return new Response(new Blob(['hello']), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const client = createClient(URL, KEY, {
      global: { fetch: mockFetch },
      connectivity: { store: controller.store, offlineRequests: 'wait' },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    // 1. Queued while offline -> resolves when online fires.
    let dbResolved = false
    const dbPromise = client
      .from('items')
      .select('*')
      .then((r) => {
        dbResolved = true
        return r
      })
    const fnPromise = client.functions.invoke('hello', { body: { name: 'world' } })
    const storagePromise = client.storage.from('avatars').download('a.txt')

    await new Promise((r) => setTimeout(r, 15))
    expect(mockFetch).not.toHaveBeenCalled()
    expect(dbResolved).toBe(false)

    controller.set('online')

    const [dbRes, fnRes, storageRes] = await Promise.all([dbPromise, fnPromise, storagePromise])
    expect(dbRes.data).toEqual([{ id: 42 }])
    expect(fnRes.data).toEqual({ ok: true })
    expect(storageRes.error).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(3)

    // 2. AbortSignal cancels waiting offline without ever hitting fetch.
    mockFetch.mockClear()
    controller.set('offline')

    const abortController = new AbortController()
    const abortedQuery = client.from('items').select('*').abortSignal(abortController.signal)
    await new Promise((r) => setTimeout(r, 10))
    abortController.abort()

    const abortedRes = await abortedQuery
    expect(abortedRes.error).not.toBeNull()
    expect(abortedRes.error?.message).toContain('AbortError')
    expect(mockFetch).not.toHaveBeenCalled()

    await client.auth.dispose()
  })

  test('offlineRequests="fail-fast" fails immediately with typed OfflineError across PostgREST, Storage, and Functions', async () => {
    const controller = createConnectivityController('offline')
    const mockFetch = jest.fn()

    const client = createClient(URL, KEY, {
      global: { fetch: mockFetch },
      connectivity: { store: controller.store, offlineRequests: 'fail-fast' },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const dbRes = await client.from('items').select('*')
    expect(isOfflineError(dbRes.error)).toBe(true)

    await expect(client.from('items').select('*').throwOnError()).rejects.toBeInstanceOf(
      OfflineError
    )

    const storageRes = await client.storage.from('avatars').download('a.txt')
    expect(isOfflineError(storageRes.error)).toBe(true)

    const fnRes = await client.functions.invoke('hello')
    expect(isOfflineError(fnRes.error)).toBe(true)

    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('coordinates Auth refresh and PostgREST wait across shared connectivity transition', async () => {
    const controller = createConnectivityController('offline')
    const storageKey = 'sb-localhost-auth-token'
    const storedSession = {
      access_token: 'old-jwt',
      refresh_token: 'refresh-1',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 20,
      user: {
        id: 'user-1',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'a@b.co',
        app_metadata: {},
        user_metadata: {},
        created_at: new Date(0).toISOString(),
      },
    }

    const storageMap = new Map<string, string>([[storageKey, JSON.stringify(storedSession)]])
    const memoryStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v)
      },
      removeItem: (k: string) => {
        storageMap.delete(k)
      },
    }

    let seenRestAuthHeader: string | null = null
    const mockFetch = jest
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/auth/v1/token?grant_type=refresh_token')) {
          return new Response(
            JSON.stringify({
              ...storedSession,
              access_token: 'fresh-jwt',
              refresh_token: 'refresh-2',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url.includes('/rest/v1/')) {
          const headers = new Headers(init?.headers)
          seenRestAuthHeader = headers.get('Authorization')
          return new Response(JSON.stringify([{ id: 1 }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      })

    const client = createClient(URL, KEY, {
      connectivity: controller.store,
      global: { fetch: mockFetch },
      auth: {
        storage: memoryStorage,
        storageKey,
        persistSession: true,
        autoRefreshToken: true,
      },
    })

    try {
      await client.auth.initialize()
      await new Promise((r) => setTimeout(r, 10))
      // While offline, neither Auth refresh nor queued PostgREST runs.
      const dbPromise = client.from('items').select('*')
      await new Promise((r) => setTimeout(r, 10))
      expect(mockFetch).not.toHaveBeenCalled()

      controller.set('online')
      const dbRes = await dbPromise
      expect(dbRes.data).toEqual([{ id: 1 }])

      // Wait briefly for Auth's online handler to complete if PostgREST raced ahead.
      await new Promise((r) => setTimeout(r, 20))
      expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/auth/v1/token'))).toBe(true)
      expect(seenRestAuthHeader).toMatch(/^Bearer (old-jwt|fresh-jwt)$/)
    } finally {
      await client.auth.dispose()
    }
  })

  test('ignores custom signal.reason aborts, does not stall wait without window events, reconciles stale window flag, and probes recovery under fail-fast', async () => {
    // 1. Custom abort reason matching signal.reason does not mark client offline
    const customReason = new Error('user cancelled')
    const abortController = new AbortController()
    const abortFetch = jest.fn().mockRejectedValue(customReason)
    const abortClient = createClient(URL, KEY, {
      global: { fetch: abortFetch },
      db: { retry: false },
      auth: { autoRefreshToken: false, persistSession: false },
    })
    abortController.abort(customReason)
    await abortClient.from('items').select('*').abortSignal(abortController.signal)
    expect(abortClient.connection.getSnapshot()).toBe('online')

    // 2. Web Worker-like environment (navigator.onLine=false without window events) does not hang wait
    const originalWindow = (globalThis as any).window
    const originalNavigator = (globalThis as any).navigator
    delete (globalThis as any).window
    ;(globalThis as any).navigator = { onLine: false }

    try {
      const workerFetch = jest.fn().mockRejectedValue(new TypeError('offline'))
      const workerClient = createClient(URL, KEY, {
        global: { fetch: workerFetch },
        db: { retry: false },
        auth: { autoRefreshToken: false, persistSession: false },
      })
      const workerRes = await workerClient.from('items').select('*')
      expect(workerRes.error).not.toBeNull()
      expect(workerFetch).toHaveBeenCalledTimes(1)
    } finally {
      if (originalWindow === undefined) delete (globalThis as any).window
      else (globalThis as any).window = originalWindow
      if (originalNavigator === undefined) delete (globalThis as any).navigator
      else (globalThis as any).navigator = originalNavigator
    }

    // 3. Reconciles browser windowEventOffline when last listener unsubscribes and browser comes back online
    const fakeWin = {
      listeners: { online: new Set<() => void>(), offline: new Set<() => void>() },
      addEventListener(type: string, fn: () => void) {
        this.listeners[type as 'online' | 'offline']?.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        this.listeners[type as 'online' | 'offline']?.delete(fn)
      },
      dispatch(type: 'online' | 'offline') {
        for (const fn of Array.from(this.listeners[type])) fn()
      },
    }
    ;(globalThis as any).window = fakeWin
    ;(globalThis as any).navigator = { onLine: true }
    try {
      const tabClient = createClient(URL, KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      })
      const unsub1 = tabClient.connection.subscribe(() => {})
      fakeWin.dispatch('offline')
      expect(tabClient.connection.getSnapshot()).toBe('offline')
      unsub1()
      expect(tabClient.connection.getSnapshot()).toBe('online')
      const unsub2 = tabClient.connection.subscribe(() => {})
      expect(tabClient.connection.getSnapshot()).toBe('online')
      unsub2()
    } finally {
      if (originalWindow === undefined) delete (globalThis as any).window
      else (globalThis as any).window = originalWindow
      if (originalNavigator === undefined) delete (globalThis as any).navigator
      else (globalThis as any).navigator = originalNavigator
    }

    // 4. In fail-fast mode, inferred network failure fails immediately within probe window and recovers after cooldown
    let failNetwork = true
    const probeFetch = jest.fn().mockImplementation(async () => {
      if (failNetwork) throw new TypeError('network down')
      return new Response(JSON.stringify([{ ok: true }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const nowSpy = jest.spyOn(Date, 'now')
    nowSpy.mockReturnValue(1000)

    const failFastClient = createClient(URL, KEY, {
      global: { fetch: probeFetch },
      db: { retry: false },
      connectivity: { offlineRequests: 'fail-fast' },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    await failFastClient.from('items').select('*')
    expect(failFastClient.connection.getSnapshot()).toBe('offline')

    const immediateBlocked = await failFastClient.from('items').select('*')
    expect(isOfflineError(immediateBlocked.error)).toBe(true)
    expect(probeFetch).toHaveBeenCalledTimes(1)

    nowSpy.mockReturnValue(7000)
    failNetwork = false
    const recovered = await failFastClient.from('items').select('*')
    expect(recovered.data).toEqual([{ ok: true }])
    expect(failFastClient.connection.getSnapshot()).toBe('online')
    nowSpy.mockRestore()
  })

  test('preserves receiver on class stores, isolates throwing listeners, lets Realtime probe inferred offline state, and keeps Auth tick from consuming recovery probe', async () => {
    // 1. Class-based store with private fields preserves `this`
    class PrivateFieldStore {
      #status: ConnectivityStatus = 'online'
      #listeners = new Set<() => void>()
      subscribe(cb: () => void) {
        this.#listeners.add(cb)
        return () => this.#listeners.delete(cb)
      }
      getSnapshot(): ConnectivityStatus {
        return this.#status
      }
      setStatus(next: ConnectivityStatus) {
        this.#status = next
        for (const fn of Array.from(this.#listeners)) fn()
      }
    }

    const privateStore = new PrivateFieldStore()
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const classClient = createClient(URL, KEY, {
      connectivity: privateStore,
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const received: ConnectivityStatus[] = []
    classClient.connection.subscribe(() => {
      throw new Error('broken listener')
    })
    classClient.connection.subscribe(() => {
      received.push(classClient.connection.getSnapshot())
    })
    privateStore.setStatus('offline')
    privateStore.setStatus('online')
    expect(received).toEqual(['offline', 'online'])
    expect(errorSpy).toHaveBeenCalled()

    // 2. Auth ticker checking canProbeWhenOffline does not consume fail-fast recovery probe,
    // and inferred network failure does not block Realtime connect recovery
    let fail = true
    const mockFetch = jest.fn().mockImplementation(async () => {
      if (fail) throw new TypeError('network down')
      return new Response(JSON.stringify([{ ok: true }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000)

    const nodeClient = createClient(URL, KEY, {
      global: { fetch: mockFetch },
      db: { retry: false },
      connectivity: { offlineRequests: 'fail-fast' },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    await nodeClient.from('items').select('*')
    expect(nodeClient.connection.getSnapshot()).toBe('offline')

    // Realtime should still attempt connect() when offline state was only inferred
    const socketConnectSpy = jest
      .spyOn((nodeClient.realtime as any).socketAdapter.getSocket(), 'connect')
      .mockImplementation(() => {})
    nodeClient.realtime.connect()
    expect(socketConnectSpy).toHaveBeenCalledTimes(1)

    // Inferred offline transition after connect() must not cancel an active reconnectTimer
    const timer = (nodeClient.realtime as any).socketAdapter.getSocket().reconnectTimer
    timer.timer = setTimeout(() => {}, 10_000)
    try {
      ;(nodeClient as any)._connectivityManager.markOnline()
      fail = true
      await nodeClient.from('items').select('*')
      expect(nodeClient.connection.getSnapshot()).toBe('offline')
      expect(timer.timer).toBeDefined()
    } finally {
      clearTimeout(timer.timer)
      timer.timer = undefined
    }
    await nodeClient.realtime.disconnect()

    // Probe window opens at +5s: Auth probe check must not consume it
    nowSpy.mockReturnValue(7000)
    expect((nodeClient as any)._connectivityManager.canProbeRecovery()).toBe(true)
    fail = false
    const probeRes = await nodeClient.from('items').select('*')
    expect(probeRes.data).toEqual([{ ok: true }])
    expect(nodeClient.connection.getSnapshot()).toBe('online')

    nowSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('resumes pending reconnect on external recovery even after inferred HTTP offline suppressed transition', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    let externalStatus: 'online' | 'offline' = 'online'
    const externalListeners = new Set<() => void>()
    const customStore = {
      getSnapshot: () => externalStatus,
      subscribe: (cb: () => void) => {
        externalListeners.add(cb)
        return () => externalListeners.delete(cb)
      },
    }
    const fetchMock = jest.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: fetchMock },
      db: { retry: false },
      connectivity: customStore,
    })

    try {
      const socket = (client.realtime as any).socketAdapter.getSocket()
      const socketConnectSpy = jest.spyOn(socket, 'connect').mockImplementation(() => {})
      client.realtime.connect()
      expect(socketConnectSpy).toHaveBeenCalledTimes(1)

      // 1. Inferred HTTP network error flips combined snapshot offline while external is still online
      await client.from('items').select('*')
      expect(client.connection.getSnapshot()).toBe('offline')

      // 2. External goes offline (combined snapshot stays offline, so no change event fires)
      externalStatus = 'offline'
      externalListeners.forEach((cb) => cb())

      // 3. Reconnect callback sees external offline and pauses reconnect, setting _pendingOnlineReconnect
      const reconnectSpy = jest
        .spyOn(client.realtime as any, '_reconnectCallback')
        .mockImplementation(() => {})
      const connectSpy = jest.spyOn(client.realtime, 'connect')
      socket.reconnectTimer.callback()
      expect((client.realtime as any)._pendingOnlineReconnect).toBe(true)
      expect(reconnectSpy).not.toHaveBeenCalled()

      // 4. External recovery clears network failure and must resume the pending reconnect
      externalStatus = 'online'
      externalListeners.forEach((cb) => cb())
      expect(connectSpy).toHaveBeenCalled()
      expect((client.realtime as any)._pendingOnlineReconnect).toBe(false)
    } finally {
      await client.realtime.disconnect()
      errorSpy.mockRestore()
    }
  })

  it('continues socket open auth setup even if connectivity.markOnline throws', async () => {
    let tokenToReturn: string | null = null
    const accessToken = jest.fn(async () => tokenToReturn)
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken,
      realtime: {
        connectivity: {
          subscribe: () => () => {},
          getSnapshot: () => 'online',
          markOnline: () => {
            throw new Error('markOnline boom')
          },
        },
      },
    })

    try {
      const socket = (client.realtime as any).socketAdapter.getSocket()
      jest.spyOn(socket, 'connect').mockImplementation(() => {})
      client.realtime.connect()
      await new Promise((r) => setTimeout(r, 0))
      accessToken.mockClear()
      tokenToReturn = 'fresh-after-open'
      ;(client.realtime as any).accessTokenValue = undefined

      for (const [, cb] of socket.stateChangeCallbacks.open) {
        cb()
      }
      await new Promise((r) => setTimeout(r, 0))
      expect(accessToken).toHaveBeenCalledTimes(1)
      expect(client.realtime.accessTokenValue).toBe('fresh-after-open')
    } finally {
      await client.realtime.disconnect()
    }
  })

  it('cancels queued reconnect if disconnect runs while reconnect auth is pending', async () => {
    let resolveAuth!: (token: string | null) => void
    const accessToken = jest.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveAuth = resolve
        })
    )
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken,
    })

    try {
      const socket = (client.realtime as any).socketAdapter.getSocket()
      const transportConnectSpy = jest
        .spyOn(socket, 'transportConnect')
        .mockImplementation(() => {})
      const pendingSetAuth = client.realtime.setAuth()
      const reconnectPromise = (client.realtime as any)._reconnectAuth().then(() => {
        socket.connect()
      })
      await Promise.resolve()
      await client.realtime.disconnect()
      resolveAuth('late-token')
      await pendingSetAuth
      await reconnectPromise
      expect(transportConnectSpy).not.toHaveBeenCalled()
    } finally {
      await client.realtime.disconnect()
    }
  })

  it('defers reconnect if external store goes offline while reconnect auth is pending', async () => {
    let externalStatus: 'online' | 'offline' = 'online'
    let resolveAuth!: (token: string | null) => void
    const accessToken = jest.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveAuth = resolve
        })
    )
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken,
      connectivity: {
        getSnapshot: () => externalStatus,
        subscribe: () => () => {},
      },
    })

    try {
      const socket = (client.realtime as any).socketAdapter.getSocket()
      const transportConnectSpy = jest
        .spyOn(socket, 'transportConnect')
        .mockImplementation(() => {})
      const pendingSetAuth = client.realtime.setAuth()
      const reconnectPromise = (client.realtime as any)._reconnectAuth().then(() => {
        socket.connect()
      })
      await Promise.resolve()
      externalStatus = 'offline'
      resolveAuth('late-token')
      await pendingSetAuth
      await reconnectPromise
      expect(transportConnectSpy).not.toHaveBeenCalled()
      expect((client.realtime as any)._pendingOnlineReconnect).toBe(true)
    } finally {
      await client.realtime.disconnect()
    }
  })

  it('retains pending reconnect flag if synchronous recovery dial throws', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    let externalStatus: 'online' | 'offline' = 'offline'
    const listeners = new Set<() => void>()
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      connectivity: {
        getSnapshot: () => externalStatus,
        subscribe: (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
      },
    })

    try {
      client.realtime.connect()
      expect((client.realtime as any)._pendingOnlineReconnect).toBe(true)

      const connectSpy = jest.spyOn(client.realtime, 'connect').mockImplementation(() => {
        throw new Error('dial error')
      })
      externalStatus = 'online'
      listeners.forEach((cb) => cb())
      expect(connectSpy).toHaveBeenCalledTimes(1)
      expect((client.realtime as any)._pendingOnlineReconnect).toBe(true)
      const timer = (client.realtime as any).socketAdapter.getSocket().reconnectTimer
      expect(timer.timer).toBeDefined()
    } finally {
      await client.realtime.disconnect()
      errorSpy.mockRestore()
    }
  })

  it('preserves options.realtime.accessToken on httpSend online and after offline wait', async () => {
    let externalStatus: 'online' | 'offline' = 'offline'
    const listeners = new Set<() => void>()
    let rtToken = 'rt-custom-1'
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      async () => new Response(null, { status: 202 })
    )
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken: async () => 'client-level-token',
      realtime: {
        accessToken: async () => rtToken,
      },
      global: { fetch: fetchMock },
      connectivity: {
        getSnapshot: () => externalStatus,
        subscribe: (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
      },
    })

    try {
      await new Promise((r) => setTimeout(r, 0))
      const ch = client.channel('room-custom')
      const sendPromise = ch.httpSend('msg', { hello: 'rt' })
      await Promise.resolve()
      expect(fetchMock).not.toHaveBeenCalled()

      rtToken = 'rt-custom-2'
      externalStatus = 'online'
      listeners.forEach((cb) => cb())

      const res = await sendPromise
      expect(res).toEqual({ success: true })
      const sentHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers)
      expect(sentHeaders.get('Authorization')).toBe('Bearer rt-custom-2')
    } finally {
      await client.realtime.disconnect()
    }
  })

  it('preserves explicit per-call Authorization header passed directly to realtime.fetch', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      async () => new Response(null, { status: 200 })
    )
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken: async () => 'client-level-token',
      global: { fetch: fetchMock },
      connectivity: {
        getSnapshot: () => 'online',
        subscribe: () => () => {},
      },
    })

    try {
      await new Promise((r) => setTimeout(r, 0))
      await client.realtime.fetch('https://example.supabase.co/realtime/v1/api/broadcast', {
        method: 'POST',
        headers: { Authorization: 'Bearer explicit-caller-token' },
      })
      const sentHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers)
      expect(sentHeaders.get('Authorization')).toBe('Bearer explicit-caller-token')

      // Even if the caller passes the exact same bearer as accessTokenValue, preserve it.
      await client.realtime.setAuth('cached-same-token')
      await client.realtime.fetch('https://example.supabase.co/realtime/v1/api/broadcast', {
        method: 'POST',
        headers: { Authorization: 'Bearer cached-same-token' },
      })
      const sameHeaders = new Headers(fetchMock.mock.calls[1][1]?.headers)
      expect(sameHeaders.get('Authorization')).toBe('Bearer cached-same-token')
    } finally {
      await client.realtime.disconnect()
    }
  })

  it('reads current session token after offline wait on Realtime httpSend', async () => {
    let externalStatus: 'online' | 'offline' = 'online'
    const listeners = new Set<() => void>()
    let activeToken = 'tok-account-a'
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      async () => new Response(null, { status: 202 })
    )
    const client = createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false, persistSession: false },
      accessToken: async () => activeToken,
      global: { fetch: fetchMock },
      connectivity: {
        getSnapshot: () => externalStatus,
        subscribe: (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
      },
    })

    try {
      await new Promise((r) => setTimeout(r, 0))
      expect(client.realtime.accessTokenValue).toBe('tok-account-a')

      externalStatus = 'offline'
      listeners.forEach((cb) => cb())

      const ch = client.channel('room')
      const sendPromise = ch.httpSend('msg', { hello: 'world' })
      await Promise.resolve()
      expect(fetchMock).not.toHaveBeenCalled()

      // Switch account while offline
      activeToken = 'tok-account-b'
      externalStatus = 'online'
      listeners.forEach((cb) => cb())

      const res = await sendPromise
      expect(res).toEqual({ success: true })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const sentHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers)
      expect(sentHeaders.get('Authorization')).toBe('Bearer tok-account-b')
    } finally {
      await client.realtime.disconnect()
    }
  })
})
