import { tracingChannel } from 'node:diagnostics_channel'
import { StorageApiError, StorageClient } from '../src/index'
import type { StorageTracingContext } from '../src/lib/common/diagnostics'

interface CapturedEvent {
  phase: 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
  context: StorageTracingContext & { error?: unknown; result?: unknown }
}

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('supabase:storage diagnostics_channel', () => {
  const channel = tracingChannel('supabase:storage')
  let events: CapturedEvent[]
  let subscribers: {
    start: (ctx: unknown) => void
    end: (ctx: unknown) => void
    asyncStart: (ctx: unknown) => void
    asyncEnd: (ctx: unknown) => void
    error: (ctx: unknown) => void
  }

  beforeEach(() => {
    events = []
    subscribers = {
      start: (ctx) => events.push({ phase: 'start', context: { ...(ctx as any) } }),
      end: (ctx) => events.push({ phase: 'end', context: { ...(ctx as any) } }),
      asyncStart: (ctx) => events.push({ phase: 'asyncStart', context: { ...(ctx as any) } }),
      asyncEnd: (ctx) => events.push({ phase: 'asyncEnd', context: { ...(ctx as any) } }),
      error: (ctx) => events.push({ phase: 'error', context: { ...(ctx as any) } }),
    }
    channel.subscribe(subscribers)
  })

  afterEach(() => {
    channel.unsubscribe(subscribers)
  })

  test('publishes upload, update, list, and info with operation, bucket, and path', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ Id: '1', Key: 'avatars/public/cat.png' }))
      .mockResolvedValueOnce(makeJsonResponse({ Id: '1', Key: 'avatars/public/cat.png' }))
      .mockResolvedValueOnce(makeJsonResponse([]))
      .mockResolvedValueOnce(makeJsonResponse({ id: '1', name: 'cat.png', size: 5 }))

    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    await storage.from('avatars').upload('/public/cat.png', 'hello')
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[0].context).toEqual({
      operation: 'upload',
      bucket: 'avatars',
      path: 'public/cat.png',
    })

    events = []
    await storage.from('avatars').update('public/cat.png', 'hello-v2')
    expect(events[0].context).toEqual({
      operation: 'update',
      bucket: 'avatars',
      path: 'public/cat.png',
    })

    events = []
    await storage.from('avatars').list('public')
    expect(events[0].context).toEqual({
      operation: 'list',
      bucket: 'avatars',
      path: 'public',
    })

    events = []
    await storage.from('avatars').info('public/cat.png')
    expect(events[0].context).toEqual({
      operation: 'info',
      bucket: 'avatars',
      path: 'public/cat.png',
    })
  })

  test('publishes download for both Blob and Stream download builders', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(new Response('blob-bytes', { status: 200 }))
      .mockResolvedValueOnce(new Response('stream-bytes', { status: 200 }))

    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    const blobResult = await storage.from('avatars').download('public/cat.png')
    expect(blobResult.error).toBeNull()
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[0].context).toEqual({
      operation: 'download',
      bucket: 'avatars',
      path: 'public/cat.png',
    })

    events = []
    const streamResult = await storage.from('avatars').download('public/cat.png').asStream()
    expect(streamResult.error).toBeNull()
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[0].context).toEqual({
      operation: 'download',
      bucket: 'avatars',
      path: 'public/cat.png',
    })
  })

  test('exists() emits a single exists event rather than a nested info event', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ id: '1', name: 'cat.png' }, 200))
      .mockResolvedValueOnce(
        makeJsonResponse({ statusCode: '404', error: 'NoSuchKey', message: 'Not found' }, 404)
      )

    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    const existsRes = await storage.from('avatars').exists('public/cat.png')
    expect(existsRes.data).toBe(true)
    const startEvents = events.filter((e) => e.phase === 'start')
    expect(startEvents).toHaveLength(1)
    expect(startEvents[0].context).toEqual({
      operation: 'exists',
      bucket: 'avatars',
      path: 'public/cat.png',
    })

    events = []
    const missingRes = await storage.from('avatars').exists('public/missing.png')
    expect(missingRes.data).toBe(false)
    expect(events.filter((e) => e.phase === 'start')).toHaveLength(1)
    expect(events[0].context).toEqual({
      operation: 'exists',
      bucket: 'avatars',
      path: 'public/missing.png',
    })
  })

  test('publishes bucket operations and omits undefined bucket/path fields', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse([]))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'avatars', name: 'avatars', public: false }))

    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    await storage.listBuckets()
    expect(events[0].context).toEqual({ operation: 'listBuckets' })
    expect('bucket' in events[0].context).toBe(false)
    expect('path' in events[0].context).toBe(false)

    events = []
    await storage.getBucket('avatars')
    expect(events[0].context).toEqual({ operation: 'getBucket', bucket: 'avatars' })
    expect('path' in events[0].context).toBe(false)
  })

  test('excludes signed URL tokens and response payloads across all lifecycle phases', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse({
          signedURL: '/object/sign/avatars/public/cat.png?token=signed-read-secret-token',
        })
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          url: '/object/upload/sign/avatars/public/cat.png?token=signed-upload-secret-token',
        })
      )

    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    const signedRead = await storage.from('avatars').createSignedUrl('public/cat.png', 60)
    expect(signedRead.data?.signedUrl).toContain('signed-read-secret-token')

    const serializedRead = JSON.stringify(events)
    expect(serializedRead).not.toContain('signed-read-secret-token')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }

    events = []
    const signedUpload = await storage.from('avatars').createSignedUploadUrl('public/cat.png')
    expect(signedUpload.data?.token).toBe('signed-upload-secret-token')

    const serializedUpload = JSON.stringify(events)
    expect(serializedUpload).not.toContain('signed-upload-secret-token')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }
  })

  test('publishes error event when throwOnError is enabled', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue(
        makeJsonResponse(
          { statusCode: '404', error: 'Not Found', message: 'Bucket not found' },
          404
        )
      )
    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    await expect(storage.throwOnError().getBucket('missing')).rejects.toBeInstanceOf(
      StorageApiError
    )
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'error', 'asyncStart', 'asyncEnd'])
    expect(events.find((e) => e.phase === 'error')?.context.error).toBeInstanceOf(StorageApiError)
  })

  test('no-ops cleanly when process.getBuiltinModule is unavailable', async () => {
    const original = (process as any).getBuiltinModule
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse([]))
    const storage = new StorageClient('https://example.supabase.co/storage/v1', {}, mockFetch)

    try {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      const { data, error } = await storage.listBuckets()
      expect(error).toBeNull()
      expect(data).toEqual([])
      expect(events).toHaveLength(0)
    } finally {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: original,
        configurable: true,
        writable: true,
      })
    }

    await storage.listBuckets()
    expect(events.length).toBeGreaterThan(0)
  })
})
