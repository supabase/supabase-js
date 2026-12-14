import { AsyncLocalStorage } from 'node:async_hooks'
import { tracingChannel } from 'node:diagnostics_channel'
import { createClient } from '../../src/index'

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('node:diagnostics_channel integration across all sub-clients', () => {
  const postgrestCh = tracingChannel('supabase:postgrest')
  const authCh = tracingChannel('supabase:auth')
  const storageCh = tracingChannel('supabase:storage')
  const functionsCh = tracingChannel('supabase:functions')
  const realtimeCh = tracingChannel('supabase:realtime')

  test('publishes lifecycle events on all 5 sub-client channels from createClient()', async () => {
    const recorded: Record<string, any[]> = {
      postgrest: [],
      auth: [],
      storage: [],
      functions: [],
      realtime: [],
    }

    const noop = () => {}
    const makeSub = (bucket: any[]) => ({
      start: noop,
      end: noop,
      asyncStart: noop,
      asyncEnd: (ctx: unknown) => {
        bucket.push({ ...(ctx as any) })
      },
      error: noop,
    })

    const postgrestSub = makeSub(recorded.postgrest)
    const authSub = makeSub(recorded.auth)
    const storageSub = makeSub(recorded.storage)
    const functionsSub = makeSub(recorded.functions)
    const realtimeSub = makeSub(recorded.realtime)

    postgrestCh.subscribe(postgrestSub)
    authCh.subscribe(authSub)
    storageCh.subscribe(storageSub)
    functionsCh.subscribe(functionsSub)
    realtimeCh.subscribe(realtimeSub)

    const store = new AsyncLocalStorage<Record<string, unknown>>()
    let observedInPostgrestFetch: Record<string, unknown> | undefined
    postgrestCh.start.bindStore(store, (ctx: unknown) => ctx as Record<string, unknown>)

    try {
      const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/rest/v1/')) {
          observedInPostgrestFetch = store.getStore()
          return makeJsonResponse([{ id: 1 }, { id: 2 }])
        }
        if (url.includes('/auth/v1/')) {
          return makeJsonResponse({ id: 'u1', email: 'ada@example.com' })
        }
        if (url.includes('/storage/v1/')) {
          return makeJsonResponse({ Id: 'obj-1', Key: 'avatars/pic.png' })
        }
        if (url.includes('/functions/v1/')) {
          return makeJsonResponse({ ok: true })
        }
        return makeJsonResponse({})
      })

      const supabase = createClient('https://example.supabase.co', 'test-anon-key', {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        global: { fetch: mockFetch as any },
      })

      await supabase.from('profiles').select('id')
      await supabase.auth.getUser('jwt-token')
      await supabase.storage.from('avatars').upload('pic.png', 'bytes')
      await supabase.functions.invoke('echo', { body: { hi: true } })
      await supabase.realtime.setAuth('jwt-token')

      expect(observedInPostgrestFetch).toMatchObject({
        method: 'GET',
        schema: 'public',
        relation: 'profiles',
      })

      expect(recorded.postgrest).toHaveLength(1)
      expect(recorded.postgrest[0]).toMatchObject({
        method: 'GET',
        schema: 'public',
        relation: 'profiles',
        url: 'https://example.supabase.co/rest/v1/profiles',
        head: false,
        status: 200,
        rows: 2,
      })
      expect(recorded.postgrest[0].result).toBeUndefined()

      expect(recorded.auth).toHaveLength(1)
      expect(recorded.auth[0]).toMatchObject({
        operation: 'getUser',
        method: 'GET',
        status: 200,
      })
      expect(recorded.auth[0].result).toBeUndefined()

      expect(recorded.storage).toHaveLength(1)
      expect(recorded.storage[0]).toMatchObject({
        operation: 'upload',
        bucket: 'avatars',
        path: 'pic.png',
      })
      expect(recorded.storage[0].result).toBeUndefined()

      expect(recorded.functions).toHaveLength(1)
      expect(recorded.functions[0]).toMatchObject({
        name: 'echo',
        region: 'any',
        method: 'POST',
        status: 200,
      })
      expect(recorded.functions[0].result).toBeUndefined()

      expect(recorded.realtime).toHaveLength(1)
      expect(recorded.realtime[0]).toMatchObject({
        operation: 'auth_refresh',
        channels: 0,
      })
      expect(recorded.realtime[0].result).toBeUndefined()
    } finally {
      postgrestCh.start.unbindStore(store)
      postgrestCh.unsubscribe(postgrestSub)
      authCh.unsubscribe(authSub)
      storageCh.unsubscribe(storageSub)
      functionsCh.unsubscribe(functionsSub)
      realtimeCh.unsubscribe(realtimeSub)
    }
  })
})
