import { PostgrestClient } from '@supabase/postgrest-js'
import { createClient, SupabaseClient } from '../../src/index'
import { _resetTopLevelSchemaWarning } from '../../src/lib/helpers'
import { Database } from '../types'

const URL = 'http://localhost:3000'
const KEY = 'some.fake.key'

describe('SupabaseClient', () => {
  test('it should create a client with third-party auth accessToken', async () => {
    const client = createClient(URL, KEY, {
      accessToken: async () => {
        return 'jwt'
      },
    })

    expect(() => client.auth.getUser()).toThrow(
      '@supabase/supabase-js: Supabase Client is configured with the accessToken option, accessing supabase.auth.getUser is not possible'
    )
  })

  test('it should create the client connection', async () => {
    const supabase = createClient(URL, KEY)
    expect(supabase).toBeDefined()
    expect(supabase).toBeInstanceOf(SupabaseClient)
  })

  test('it should throw an error if no valid params are provided', async () => {
    expect(() => createClient('', KEY)).toThrow('supabaseUrl is required.')
    expect(() => createClient(URL, '')).toThrow('supabaseKey is required.')
  })

  test('should check the API key format without ever throwing', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Platform-issued temporary keys are accepted silently.
      expect(() => createClient(URL, 'sb_temp_nonce123_payload456')).not.toThrow()
      // Recognized new-format keys and legacy JWT keys are accepted silently.
      expect(() => createClient(URL, 'sb_publishable_abc123')).not.toThrow()
      expect(() => createClient(URL, 'sb_secret_abc123')).not.toThrow()
      expect(() => createClient(URL, KEY)).not.toThrow()
      expect(warnSpy).not.toHaveBeenCalled()

      // Unrecognized sb_ subtype → the client is still created; a one-time warning
      // signals that an SDK upgrade may be needed.
      expect(createClient(URL, 'sb_unknown_abc123')).toBeInstanceOf(SupabaseClient)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/Unrecognized Supabase API key format/)
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('should validate supabaseUrl', () => {
    expect(() => createClient('https://xyz123.supabase.co', KEY)).not.toThrow()
    expect(() => createClient('http://localhost:54321', KEY)).not.toThrow()
    expect(() => createClient('http://[invalid', KEY)).toThrow(
      'Invalid supabaseUrl: Provided URL is malformed.'
    )
    expect(() =>
      createClient('postgresql://postgre:password@db.test.co:5432/postgres', KEY)
    ).toThrow('Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.')
    expect(() => createClient('http:/localhost:3000', KEY)).toThrow(
      'Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.'
    )

    expect(() => createClient('  https://xyz123.supabase.co  ', KEY)).not.toThrow()
    expect(() => createClient('http://user:pass@localhost:54321', KEY)).not.toThrow()
  })

  describe('URL Construction', () => {
    test('should construct URLs correctly', () => {
      const client = createClient(URL, KEY)

      // @ts-ignore
      expect(client.authUrl.toString()).toEqual('http://localhost:3000/auth/v1')
      // @ts-ignore
      expect(client.realtimeUrl.toString()).toEqual('ws://localhost:3000/realtime/v1')
      // @ts-ignore
      expect(client.storageUrl.toString()).toEqual('http://localhost:3000/storage/v1')
      // @ts-ignore
      expect(client.functionsUrl.toString()).toEqual('http://localhost:3000/functions/v1')
      // @ts-ignore
      expect(client.rest.url).toEqual('http://localhost:3000/rest/v1')
    })

    test('should preserve paths in supabaseUrl', () => {
      const baseUrlWithPath = 'http://localhost:3000/custom/base'
      const client = createClient(baseUrlWithPath, KEY)

      // @ts-ignore
      expect(client.authUrl.toString()).toEqual('http://localhost:3000/custom/base/auth/v1')
      // @ts-ignore
      expect(client.realtimeUrl.toString()).toEqual('ws://localhost:3000/custom/base/realtime/v1')
      // @ts-ignore
      expect(client.storageUrl.toString()).toEqual('http://localhost:3000/custom/base/storage/v1')
      // @ts-ignore
      expect(client.functionsUrl.toString()).toEqual(
        'http://localhost:3000/custom/base/functions/v1'
      )
      // @ts-ignore
      expect(client.rest.url).toEqual('http://localhost:3000/custom/base/rest/v1')
    })

    test('should handle HTTPS URLs correctly', () => {
      const client = createClient('https://localhost:3000', KEY)
      // @ts-ignore
      expect(client.realtimeUrl.toString()).toEqual('wss://localhost:3000/realtime/v1')
    })
  })

  describe('PostgREST Configuration', () => {
    test('should forward the retry option to PostgrestClient', () => {
      const client = createClient(URL, KEY, {
        db: { retry: false },
      })

      // @ts-expect-error rest is protected
      expect(client.rest.retry).toBe(false)
      // @ts-expect-error retryEnabled is protected
      expect(client.from('users').select().retryEnabled).toBe(false)
    })
  })

  describe('PostgREST per-request options', () => {
    test('should use custom fetch passed via options parameter', async () => {
      const clientFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
      const requestFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const client = createClient(URL, KEY, {
        global: { fetch: clientFetch },
      })

      await client.from('users', { fetch: requestFetch }).select()

      expect(requestFetch).toHaveBeenCalled()
      expect(clientFetch).not.toHaveBeenCalled()
    })

    test('should inject auth headers when a custom per-request fetch is provided', async () => {
      const requestFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const client = createClient(URL, KEY)

      await client.from('users', { fetch: requestFetch }).select()

      expect(requestFetch).toHaveBeenCalled()
      const calledHeaders = requestFetch.mock.calls[0][1]?.headers
      const headers = calledHeaders instanceof Headers ? calledHeaders : new Headers(calledHeaders)
      expect(headers.get('apikey')).toBe(KEY)
    })

    test('should forward per-request retry option', () => {
      const client = createClient(URL, KEY)

      // Default retry is true
      // @ts-expect-error retryEnabled is protected
      const defaultRetry = client.from('users').select().retryEnabled
      expect(defaultRetry).toBe(true)

      // Per-request override to false
      // @ts-expect-error retryEnabled is protected
      const overriddenRetry = client.from('users', { retry: false }).select().retryEnabled
      expect(overriddenRetry).toBe(false)
    })

    test('should not mutate the caller options object', async () => {
      const requestFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const client = createClient(URL, KEY)
      const options = { fetch: requestFetch }
      const originalFetch = options.fetch

      await client.from('users', options).select()

      // The options object should not have been mutated
      expect(options.fetch).toBe(originalFetch)
    })

    test('should inject auth headers for a per-request fetch on a schema client', async () => {
      const requestFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const client = createClient(URL, KEY)

      await client.schema('personal').from('users', { fetch: requestFetch }).select()

      expect(requestFetch).toHaveBeenCalled()
      const calledHeaders = requestFetch.mock.calls[0][1]?.headers
      const headers = calledHeaders instanceof Headers ? calledHeaders : new Headers(calledHeaders)
      expect(headers.get('apikey')).toBe(KEY)
      expect(headers.get('Authorization')).toBe(`Bearer ${KEY}`)
    })

    test('should apply db.timeout to a per-request fetch', async () => {
      const requestFetch = jest.fn().mockResolvedValue(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const client = createClient(URL, KEY, { db: { timeout: 5000 } })

      await client.from('users', { fetch: requestFetch }).select()

      expect(requestFetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
    })
  })

  describe('Custom Headers', () => {
    test('should have custom header set', () => {
      const customHeader = { 'X-Test-Header': 'value' }
      const request = createClient(URL, KEY, { global: { headers: customHeader } }).rpc('')
      //@ts-expect-error headers is protected attribute
      const requestHeader = request.headers.get('X-Test-Header')
      expect(requestHeader).toBe(customHeader['X-Test-Header'])
    })

    test('should merge custom headers with default headers', () => {
      const customHeader = { 'X-Test-Header': 'value' }
      const request = createClient(URL, KEY, { global: { headers: customHeader } }).rpc('')

      //@ts-expect-error headers is protected attribute
      const requestHeader = request.headers.get('X-Test-Header')
      expect(requestHeader).toBe(customHeader['X-Test-Header'])
      //@ts-expect-error headers is protected attribute
      expect(request.headers.get('X-Client-Info')).not.toBeNull()
    })
  })

  describe('Storage Key', () => {
    test('should use default storage key based on project ref', () => {
      const client = createClient('https://project-ref.supabase.co', KEY)
      // @ts-ignore
      expect(client.storageKey).toBe('sb-project-ref-auth-token')
    })

    test('should use custom storage key when provided', () => {
      const customStorageKey = 'custom-storage-key'
      const client = createClient(URL, KEY, {
        auth: { storageKey: customStorageKey },
      })
      // @ts-ignore
      expect(client.storageKey).toBe(customStorageKey)
    })

    test('should handle undefined storageKey and headers', () => {
      const client = createClient(URL, KEY, {
        auth: { storageKey: undefined },
        global: { headers: undefined },
      })
      expect(client).toBeDefined()
      // @ts-ignore
      expect(client.storageKey).toBe('')
      // @ts-ignore
      expect(client.headers).toHaveProperty('X-Client-Info')
    })
  })

  describe('Client Methods', () => {
    test('should initialize functions client', () => {
      const client = createClient(URL, KEY)
      const functions = client.functions
      expect(functions).toBeDefined()
      // @ts-ignore
      expect(functions.url).toBe('http://localhost:3000/functions/v1')
    })

    test('should initialize storage client', () => {
      const client = createClient(URL, KEY)
      const storage = client.storage
      expect(storage).toBeDefined()
      // @ts-ignore
      expect(storage.url).toBe('http://localhost:3000/storage/v1')
    })

    test('should initialize realtime client', () => {
      const client = createClient(URL, KEY)
      expect(client.realtime).toBeDefined()
      // @ts-ignore
      expect(client.realtime.endPoint).toBe('ws://localhost:3000/realtime/v1/websocket')
    })
  })

  describe('Lazy sub-client initialization', () => {
    test('does not instantiate realtime or storage on construction or channel inspection', async () => {
      const accessToken = jest.fn().mockResolvedValue('tok')
      const mockFetch = jest.fn().mockResolvedValue(
        new Response('[]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
      const client = createClient(URL, KEY, {
        accessToken,
        global: { fetch: mockFetch },
      })

      await Promise.resolve()

      expect(accessToken).not.toHaveBeenCalled()
      // @ts-expect-error - inspecting private backing fields
      expect(client._realtime).toBeUndefined()
      // @ts-expect-error - inspecting private backing fields
      expect(client._storage).toBeUndefined()
      expect(client.getChannels()).toEqual([])
      expect(await client.removeAllChannels()).toEqual([])
      // @ts-expect-error - getChannels/removeAllChannels should not force instantiation
      expect(client._realtime).toBeUndefined()

      await client.from('countries').select('*')
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(accessToken).toHaveBeenCalledTimes(1)
      // @ts-expect-error - PostgREST usage should leave realtime/storage uninitialized
      expect(client._realtime).toBeUndefined()
      // @ts-expect-error - inspecting private backing field
      expect(client._storage).toBeUndefined()
    })

    test('lazily creates and caches storage client on first access', () => {
      const client = createClient(URL, KEY)
      // @ts-expect-error - inspecting private backing field
      expect(client._storage).toBeUndefined()

      const first = client.storage
      const second = client.storage

      expect(first).toBeDefined()
      expect(first).toBe(second)
    })

    test('lazily creates and caches realtime client and runs accessToken bootstrap on first access', async () => {
      const accessToken = jest.fn().mockResolvedValue('lazy-token')
      const client = createClient(URL, KEY, { accessToken })

      await Promise.resolve()
      expect(accessToken).not.toHaveBeenCalled()
      // @ts-expect-error - inspecting private backing field
      expect(client._realtime).toBeUndefined()

      const first = client.realtime
      const second = client.realtime
      expect(first).toBe(second)

      await Promise.resolve()
      await Promise.resolve()
      expect(accessToken).toHaveBeenCalledTimes(1)
      expect((first as unknown as { accessTokenValue: string | null }).accessTokenValue).toBe(
        'lazy-token'
      )
    })

    test('defers auth token events until realtime is accessed and drops cleared tokens', () => {
      const client = createClient(URL, KEY)
      // @ts-expect-error - accessing private method for testing
      client._handleTokenChanged('SIGNED_IN', 'CLIENT', 'pending-token')
      // @ts-expect-error - auth event alone should not instantiate realtime
      expect(client._realtime).toBeUndefined()

      const rt = client.realtime
      expect((rt as unknown as { accessTokenValue: string | null }).accessTokenValue).toBe(
        'pending-token'
      )

      const signedOutClient = createClient(URL, KEY)
      // @ts-expect-error - accessing private method for testing
      signedOutClient._handleTokenChanged('SIGNED_IN', 'CLIENT', 'stale-token')
      // @ts-expect-error - accessing private method for testing
      signedOutClient._handleTokenChanged('SIGNED_OUT', 'CLIENT')
      // @ts-expect-error - inspecting private backing field
      expect(signedOutClient._realtime).toBeUndefined()

      const signedOutRt = signedOutClient.realtime
      expect(
        (signedOutRt as unknown as { accessTokenValue: string | null }).accessTokenValue
      ).toBeNull()
    })

    test('waits for lazy accessToken bootstrap before sending first channel phx_join', async () => {
      type RealtimeTransport = NonNullable<
        NonNullable<NonNullable<Parameters<typeof createClient>[2]>['realtime']>['transport']
      >

      class FakeWebSocket {
        static readonly CONNECTING = 0
        static readonly OPEN = 1
        static readonly CLOSING = 2
        static readonly CLOSED = 3
        static latest: FakeWebSocket | null = null

        readyState = FakeWebSocket.CONNECTING
        bufferedAmount = 0
        binaryType = 'blob'
        timeout = 0
        skipHeartbeat = true
        onopen: (() => void) | null = null
        onclose: (() => void) | null = null
        onerror: (() => void) | null = null
        onmessage: (() => void) | null = null
        sent: string[] = []

        constructor() {
          FakeWebSocket.latest = this
        }

        send(data: string) {
          this.sent.push(data)
        }

        close() {
          this.readyState = FakeWebSocket.CLOSED
        }

        open() {
          this.readyState = FakeWebSocket.OPEN
          this.onopen?.()
        }
      }

      const accessToken = jest.fn().mockResolvedValue('custom-jwt')
      const client = createClient(URL, KEY, {
        accessToken,
        realtime: {
          transport: FakeWebSocket as unknown as RealtimeTransport,
          encode: (msg, cb) => cb(JSON.stringify(msg)),
        },
      })

      const ch = client.channel('private-room', { config: { private: true } }).subscribe()

      expect(accessToken).toHaveBeenCalledTimes(1)
      expect(FakeWebSocket.latest).not.toBeNull()
      // Open the WebSocket immediately before microtasks settle to exercise the race.
      FakeWebSocket.latest?.open()

      await new Promise((resolve) => setTimeout(resolve, 0))

      const frames = (FakeWebSocket.latest?.sent ?? []).map(
        (raw) =>
          JSON.parse(raw) as { event: string; topic: string; payload: { access_token?: string } }
      )
      const joinFrame = frames.find(
        (frame) => frame.topic === 'realtime:private-room' && frame.event === 'phx_join'
      )

      expect(joinFrame).toBeDefined()
      expect(joinFrame?.payload.access_token).toBe('custom-jwt')
      expect(accessToken).toHaveBeenCalledTimes(1)

      ch.teardown()
      ;(
        client.realtime as unknown as {
          socketAdapter: {
            socket: { disconnect: (cb: () => void) => void }
          }
        }
      ).socketAdapter.socket.disconnect(() => undefined)
    })
  })

  describe('Realtime Channel Management', () => {
    test('should create and manage channels', () => {
      const client = createClient(URL, KEY)
      const channel = client.channel('test-channel')
      expect(channel).toBeDefined()
      expect(client.getChannels()).toHaveLength(1)
    })

    test('should remove channel', async () => {
      const client = createClient(URL, KEY)
      const channel = client.channel('test-channel')
      const result = await client.removeChannel(channel)
      expect(result).toBe('ok')
      expect(client.getChannels()).toHaveLength(0)
    })

    test('should remove all channels', async () => {
      const client = createClient(URL, KEY)
      client.channel('channel1')
      client.channel('channel2')
      const results = await client.removeAllChannels()
      expect(results).toEqual(['ok', 'ok'])
      expect(client.getChannels()).toHaveLength(0)
    })
  })

  describe('Schema Management', () => {
    test('should switch schema', () => {
      const client = createClient<Database>(URL, KEY)
      const schemaClient = client.schema('personal')
      expect(schemaClient).toBeDefined()
      expect(schemaClient).toBeInstanceOf(PostgrestClient)
    })

    test('warns, but does not throw, when schema is passed outside db', () => {
      _resetTopLevelSchemaWarning()
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        expect(() => createClient(URL, KEY, { schema: 'personal' } as any)).not.toThrow()
        expect(warnSpy).toHaveBeenCalledTimes(1)
        expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/must be nested under "db"/))
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('does not warn when schema is nested under db', () => {
      _resetTopLevelSchemaWarning()
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        createClient<Database, 'personal'>(URL, KEY, { db: { schema: 'personal' } })
        expect(warnSpy).not.toHaveBeenCalled()
      } finally {
        warnSpy.mockRestore()
      }
    })
  })

  describe('Table/View Queries', () => {
    test('should query table with string relation', () => {
      const client = createClient<Database>(URL, KEY)
      const queryBuilder = client.from('users')
      expect(queryBuilder).toBeDefined()
    })
  })

  describe('RPC Calls', () => {
    test('should make RPC call with arguments', () => {
      const client = createClient<Database>(URL, KEY)
      const rpcCall = client.rpc('get_status', { name_param: 'test' })
      expect(rpcCall).toBeDefined()
    })

    test('should make RPC call with options', () => {
      const client = createClient<Database>(URL, KEY)
      const rpcCall = client.rpc('get_status', { name_param: 'test' }, { head: true })
      expect(rpcCall).toBeDefined()
    })
  })

  describe('Token Management', () => {
    describe('Token Resolution', () => {
      test('should resolve token from session', async () => {
        const expectedToken = 'test-jwt-token'
        const client = createClient(URL, KEY)

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: { access_token: expectedToken } },
        })

        // @ts-ignore - accessing private method
        const token = await client._getAccessToken()
        expect(token).toBe(expectedToken)
      })

      test('should use custom accessToken callback', async () => {
        const customToken = 'custom-access-token'
        const customAccessTokenFn = jest.fn().mockResolvedValue(customToken)
        const client = createClient(URL, KEY, { accessToken: customAccessTokenFn })

        // @ts-ignore - accessing private method
        const token = await client._getAccessToken()
        expect(token).toBe(customToken)
        expect(customAccessTokenFn).toHaveBeenCalled()
      })

      test('should fallback to supabaseKey when no session available', async () => {
        const client = createClient(URL, KEY)

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: null },
        })

        // @ts-ignore - accessing private method
        const token = await client._getAccessToken()
        expect(token).toBe(KEY)
      })
    })

    describe('Realtime Authentication', () => {
      afterEach(() => {
        jest.clearAllMocks()
      })

      test('should automatically call setAuth() when accessToken option is provided', async () => {
        const customToken = 'custom-jwt-token'
        const customAccessTokenFn = jest.fn().mockResolvedValue(customToken)

        const client = createClient(URL, KEY, { accessToken: customAccessTokenFn })
        const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

        // Wait for the constructor's async operation to complete
        await Promise.resolve()

        expect(setAuthSpy).toHaveBeenCalledWith(customToken)
        expect(customAccessTokenFn).toHaveBeenCalled()

        // Clean up
        setAuthSpy.mockRestore()
        client.realtime.disconnect()
      })

      test('keeps Realtime in callback mode (auto-refresh enabled) after the accessToken bootstrap', async () => {
        const customToken = 'custom-jwt-token'
        const customAccessTokenFn = jest.fn().mockResolvedValue(customToken)

        const client = createClient(URL, KEY, { accessToken: customAccessTokenFn })
        // Trigger lazy initialization of the realtime client so bootstrap starts.
        const realtime = client.realtime

        // Wait for the async setAuth bootstrap to complete.
        await new Promise((resolve) => setTimeout(resolve, 0))

        // Still in callback mode -> the accessToken callback will keep being
        // invoked on heartbeat to refresh the token.
        expect((realtime as any)._isManualToken()).toBe(false)

        realtime.disconnect()
      })

      test('does not let pending initial accessToken bootstrap overwrite a newer setAuth() token', async () => {
        let resolveBootstrapToken!: (token: string | null) => void
        const accessToken = jest.fn(
          () =>
            new Promise<string | null>((resolve) => {
              resolveBootstrapToken = resolve
            })
        )

        const client = createClient(URL, KEY, { accessToken })
        const realtime = client.realtime
        const setAuthSpy = jest.spyOn(realtime, 'setAuth')

        await realtime.setAuth('manual-token')
        expect(realtime.accessTokenValue).toBe('manual-token')

        resolveBootstrapToken('stale-bootstrap-token')
        await new Promise((resolve) => setTimeout(resolve, 0))

        expect(realtime.accessTokenValue).toBe('manual-token')
        expect(setAuthSpy).toHaveBeenCalledTimes(1)
        expect(setAuthSpy).not.toHaveBeenCalledWith('stale-bootstrap-token')

        setAuthSpy.mockRestore()
        realtime.disconnect()
      })

      test('should automatically populate token in channels when using custom JWT', async () => {
        const customToken = 'custom-channel-token'
        const customAccessTokenFn = jest.fn().mockResolvedValue(customToken)
        const client = createClient(URL, KEY, { accessToken: customAccessTokenFn })

        // The token should be available through the accessToken function
        const realtimeToken = await client.realtime.accessToken!()
        expect(realtimeToken).toBe(customToken)
        expect(customAccessTokenFn).toHaveBeenCalled()

        // Clean up
        client.realtime.disconnect()
      })

      test('should handle errors gracefully when accessToken callback fails', async () => {
        const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
        const error = new Error('Token fetch failed')
        const failingAccessTokenFn = jest.fn().mockRejectedValue(error)

        const client = createClient(URL, KEY, { accessToken: failingAccessTokenFn })
        expect(failingAccessTokenFn).not.toHaveBeenCalled()

        const realtime = client.realtime

        // Wait for the promise to reject and warning to be logged
        await Promise.resolve()
        await Promise.resolve()

        expect(consoleWarnSpy).toHaveBeenCalledWith(
          'Failed to set initial Realtime auth token:',
          error
        )
        expect(client).toBeDefined()
        expect(realtime).toBeDefined()

        consoleWarnSpy.mockRestore()
        realtime.disconnect()
      })

      test('should not call setAuth() automatically in normal mode', () => {
        const client = createClient(URL, KEY)
        const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

        // In normal mode (no accessToken option), setAuth should not be called immediately
        expect(setAuthSpy).not.toHaveBeenCalled()

        setAuthSpy.mockRestore()
        client.realtime.disconnect()
      })

      test('should provide access token to realtime client', async () => {
        const expectedToken = 'test-jwt-token'
        const client = createClient(URL, KEY)

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: { access_token: expectedToken } },
        })

        const realtimeToken = await client.realtime.accessToken!()
        expect(realtimeToken).toBe(expectedToken)
      })

      test('should handle authentication state changes', async () => {
        const client = createClient(URL, KEY)
        const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

        // @ts-ignore - accessing private method for testing
        client._handleTokenChanged('TOKEN_REFRESHED', 'CLIENT', 'new-token')
        expect(setAuthSpy).toHaveBeenCalledWith('new-token')

        setAuthSpy.mockClear()

        // @ts-ignore - accessing private method for testing
        client._handleTokenChanged('SIGNED_IN', 'CLIENT', 'signin-token')
        expect(setAuthSpy).toHaveBeenCalledWith('signin-token')

        setAuthSpy.mockClear()

        // @ts-ignore - accessing private method for testing
        client._handleTokenChanged('SIGNED_OUT', 'CLIENT')
        expect(setAuthSpy).toHaveBeenCalledWith()
      })

      test('should call setAuth() on INITIAL_SESSION event', async () => {
        const client = createClient(URL, KEY)
        const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

        // @ts-ignore - accessing private method for testing
        client._handleTokenChanged('INITIAL_SESSION', 'CLIENT', 'initial-token')
        expect(setAuthSpy).toHaveBeenCalledWith('initial-token')
      })

      test.each(['MFA_CHALLENGE_VERIFIED', 'PASSWORD_RECOVERY', 'USER_UPDATED'] as const)(
        'should call setAuth() with the new token on %s event',
        async (event) => {
          const client = createClient(URL, KEY)
          const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

          // @ts-expect-error - accessing private method for testing
          client._handleTokenChanged('SIGNED_IN', 'CLIENT', 'aal1-token')
          setAuthSpy.mockClear()

          // @ts-expect-error - accessing private method for testing
          client._handleTokenChanged(event, 'CLIENT', 'new-session-token')
          expect(setAuthSpy).toHaveBeenCalledWith('new-session-token')
        }
      )

      test('should not call setAuth() again when the token is unchanged', async () => {
        const client = createClient(URL, KEY)
        const setAuthSpy = jest.spyOn(client.realtime, 'setAuth')

        // @ts-expect-error - accessing private method for testing
        client._handleTokenChanged('SIGNED_IN', 'CLIENT', 'same-token')
        // @ts-expect-error - accessing private method for testing
        client._handleTokenChanged('USER_UPDATED', 'CLIENT', 'same-token')
        expect(setAuthSpy).toHaveBeenCalledTimes(1)
      })

      test('should update token in realtime client when setAuth is called', async () => {
        const client = createClient(URL, KEY)
        const testToken = 'test-realtime-token'

        client.realtime.setAuth = jest.fn(async (token) => {
          if (token) {
            ;(client.realtime as any).accessTokenValue = token
          } else {
            const freshToken = await client.realtime.accessToken!()
            ;(client.realtime as any).accessTokenValue = freshToken
          }
        })

        await client.realtime.setAuth(testToken)
        expect(client.realtime.setAuth).toHaveBeenCalledWith(testToken)
        expect((client.realtime as any).accessTokenValue).toBe(testToken)
      })
    })

    describe('FetchWithAuth Token Integration', () => {
      test('should pass correct token to fetchWithAuth wrapper', async () => {
        const expectedToken = 'test-fetch-token'
        const mockFetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve('{}'),
          headers: new Headers(),
          json: () => Promise.resolve({}),
        })

        const client = createClient(URL, KEY, {
          global: { fetch: mockFetch },
        })

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: { access_token: expectedToken } },
        })

        await client.from('test').select('*')

        expect(mockFetch).toHaveBeenCalled()
        const [, options] = mockFetch.mock.calls[0]
        expect(options.headers.get('Authorization')).toBe(`Bearer ${expectedToken}`)
        expect(options.headers.get('apikey')).toBe(KEY)
      })

      test('should work across all fetchWithAuth services', async () => {
        const expectedToken = 'test-multi-service-token'
        const mockFetch = jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            status: 200,
            statusText: 'OK',
            text: () => Promise.resolve('{}'),
            headers: new Headers(),
            json: () => Promise.resolve({}),
          }) // rest
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ data: [] }) }) // storage
          .mockResolvedValueOnce({
            ok: true,
            text: () => Promise.resolve('{}'),
            headers: new Map(),
          }) // functions

        const client = createClient(URL, KEY, {
          global: { fetch: mockFetch },
        })

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: { access_token: expectedToken } },
        })

        await client.from('test').select('*')
        await client.storage.from('test').list()
        await client.functions.invoke('test-function')

        expect(mockFetch).toHaveBeenCalledTimes(3)

        mockFetch.mock.calls.forEach(([, options]) => {
          expect(options.headers.get('Authorization')).toBe(`Bearer ${expectedToken}`)
        })
      })

      test('should propagate custom fetch to realtime client', async () => {
        const mockFetch = jest.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({}),
        })

        const client = createClient(URL, KEY, {
          global: { fetch: mockFetch },
        })

        // Call realtime's fetch directly to verify custom fetch was propagated
        // @ts-ignore accessing private property to verify fetch propagation
        await client.realtime.fetch('http://example.com')

        expect(mockFetch).toHaveBeenCalled()
      })

      test('should use supabaseKey fallback in fetchWithAuth', async () => {
        const mockFetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve('{}'),
          headers: new Headers(),
          json: () => Promise.resolve({}),
        })

        const client = createClient(URL, KEY, {
          global: { fetch: mockFetch },
        })

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: null },
        })

        await client.from('test').select('*')

        expect(mockFetch).toHaveBeenCalled()
        const [, options] = mockFetch.mock.calls[0]
        expect(options.headers.get('Authorization')).toBe(`Bearer ${KEY}`)
        expect(options.headers.get('apikey')).toBe(KEY)
      })

      test('functions omit Authorization for a new-format key without a session, other services do not', async () => {
        const NEW_KEY = 'sb_publishable_test123'
        const mockFetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve('{}'),
          headers: new Headers(),
          json: () => Promise.resolve({}),
        })

        const client = createClient(URL, NEW_KEY, {
          global: { fetch: mockFetch },
        })

        client.auth.getSession = jest.fn().mockResolvedValue({
          data: { session: null },
        })

        // Functions: no session + new-format key → apikey only, no Authorization.
        await client.functions.invoke('test-function')
        const [, functionsOptions] = mockFetch.mock.calls[0]
        expect(functionsOptions.headers.get('apikey')).toBe(NEW_KEY)
        expect(functionsOptions.headers.get('Authorization')).toBeNull()

        // Other services stay uniform: the key is still sent in Authorization.
        await client.from('test').select('*')
        const [, restOptions] = mockFetch.mock.calls[1]
        expect(restOptions.headers.get('Authorization')).toBe(`Bearer ${NEW_KEY}`)
        expect(restOptions.headers.get('apikey')).toBe(NEW_KEY)
      })
    })
  })

  describe('getOpenApiSpec', () => {
    test('fetches the REST root for the client schema with the caller credentials', async () => {
      const spec = { swagger: '2.0', info: {}, paths: {}, definitions: {} }
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(spec), { status: 200, statusText: 'OK' }))

      const client = createClient(URL, KEY, {
        db: { schema: 'billing' },
        global: { fetch: mockFetch },
      })
      client.auth.getSession = jest.fn().mockResolvedValue({
        data: { session: { access_token: 'user-token' } },
      })

      const { data, error } = await client.getOpenApiSpec()

      expect(error).toBeNull()
      expect(data).toEqual(spec)

      expect(mockFetch).toHaveBeenCalledTimes(1)
      const [input, options] = mockFetch.mock.calls[0]
      expect(String(input)).toBe(`${URL}/rest/v1/`)
      expect(options.method).toBe('GET')
      expect(options.headers.get('Accept')).toBe('application/openapi+json')
      expect(options.headers.get('Accept-Profile')).toBe('billing')
      expect(options.headers.get('apikey')).toBe(KEY)
      expect(options.headers.get('Authorization')).toBe('Bearer user-token')
    })
  })
})

describe('data requests after a lost refresh race', () => {
  const STORAGE_KEY = 'race-test-auth'

  const session = (name: string, expiresIn: number) => ({
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    token_type: 'bearer',
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: { id: 'user-1', aud: 'authenticated', role: 'authenticated' },
  })

  test('sends the session another tab committed, not the anon key, when its own refresh is discarded', async () => {
    const items = new Map<string, string>()
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    }
    const authorizations: (string | null)[] = []

    const fetchImpl = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : 'url' in input ? input.url : input.href
      if (url.includes('/auth/v1/token')) {
        // Another tab wins the rotation while this refresh is in flight.
        storage.setItem(STORAGE_KEY, JSON.stringify(session('other-tab', 3600)))
        return new Response(JSON.stringify(session('this-tab', 3600)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      authorizations.push(new Headers(init?.headers).get('Authorization'))
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    })

    const client = createClient(URL, KEY, {
      auth: {
        storage,
        storageKey: STORAGE_KEY,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: fetchImpl },
    })
    await client.auth.initialize()
    storage.setItem(STORAGE_KEY, JSON.stringify(session('old', -30)))

    await client.from('reservations').select('*')

    expect(authorizations).toEqual(['Bearer access-other-tab'])
  })
})
