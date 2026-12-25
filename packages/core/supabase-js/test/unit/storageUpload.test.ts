import { createClient } from '../../src/index'
import * as helpers from '../../src/lib/helpers'

test('browser uploads stay with their original Supabase Auth user across a session change', async () => {
  const browser = jest.spyOn(helpers, 'isBrowser').mockReturnValue(true)
  try {
    const send = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { Location: 'https://project.supabase.co/storage/v1/upload/resumable/id' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'Upload-Offset': '1' } }))
    const client = createClient('https://project.supabase.co', 'test-key', {
      global: { fetch: send },
    })
    let userId = 'alice'
    client.auth.getSession = jest.fn().mockImplementation(async () => ({
      data: { session: { access_token: 'test-token', user: { id: userId } } },
      error: null,
    }))
    const bucket = client.storage.from('videos')
    const file = new Uint8Array(2)
    const upload = bucket.uploadResumable('private', file, {
      chunkSize: 1,
      onProgress: () => {
        userId = 'bob'
      },
    })
    expect((await upload.done).error?.message).toContain('account changed')
    expect((await bucket.listResumableUploads()).data).toEqual([])
    const other = bucket.uploadResumable('private', file, { uploadId: upload.id })
    expect((await other.done).error?.message).toContain('No matching')
    expect(send).toHaveBeenCalledTimes(2)
    userId = 'alice'
    expect((await bucket.listResumableUploads()).data?.map(({ id }) => id)).toEqual([upload.id])
  } finally {
    browser.mockRestore()
  }
})

describe('browser resumable upload sessions', () => {
  const url = 'https://project.supabase.co'
  const file = new Uint8Array(1)
  const session = (id: string, token: string) => ({
    data: { session: { user: { id }, access_token: token } },
    error: null,
  })
  const created = () =>
    new Response(null, {
      status: 201,
      headers: { Location: url + '/storage/v1/upload/resumable/id' },
    })
  const completed = () =>
    new Response(null, {
      status: 204,
      headers: {
        'Upload-Offset': '1',
        'Supabase-Object-Id': 'object',
        'Supabase-Object-Version-Id': 'version',
      },
    })
  beforeEach(() => {
    jest.spyOn(helpers, 'isBrowser').mockReturnValue(true)
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('uses one session snapshot per dispatch and stops before the next account sends bytes', async () => {
    const send = jest.fn().mockResolvedValueOnce(created())
    const client = createClient(url, 'test-key', { global: { fetch: send } })
    client.auth.getSession = jest
      .fn()
      .mockResolvedValueOnce(session('alice', 'alice-at-start'))
      .mockResolvedValueOnce(session('alice', 'alice-at-post'))
      .mockResolvedValue(session('bob', 'bob-token'))
    const { error } = await client.storage.from('videos').uploadResumable('private', file).done
    expect(error?.message).toContain('account changed')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer alice-at-post')
  })

  test('refreshes the token for the same account on the next chunk', async () => {
    const send = jest.fn().mockResolvedValueOnce(created()).mockResolvedValueOnce(completed())
    const client = createClient(url, 'test-key', { global: { fetch: send } })
    client.auth.getSession = jest
      .fn()
      .mockResolvedValueOnce(session('alice', 'at-start'))
      .mockResolvedValueOnce(session('alice', 'at-post'))
      .mockResolvedValue(session('alice', 'at-patch'))
    const { error } = await client.storage.from('videos').uploadResumable('private', file).done
    expect(error).toBeNull()
    expect(send.mock.calls.map(([, init]) => init.headers.get('Authorization'))).toEqual([
      'Bearer at-post',
      'Bearer at-patch',
    ])
    expect(client.auth.getSession).toHaveBeenCalledTimes(3)
  })

  test.each(['global', 'upload'])(
    'rejects a conflicting %s Authorization before creating an upload',
    async (source) => {
      const send = jest.fn().mockResolvedValueOnce(created()).mockResolvedValueOnce(completed())
      const headers = { authorization: 'Bearer bob-token' }
      const client = createClient(url, 'test-key', {
        global: { fetch: send, headers: source === 'global' ? headers : undefined },
      })
      client.auth.getSession = jest.fn().mockResolvedValue(session('alice', 'alice-token'))
      const bucket = client.storage.from('videos')
      const { error } = await bucket.uploadResumable('private', file, {
        headers: source === 'upload' ? headers : undefined,
      }).done
      expect(send).not.toHaveBeenCalled()
      expect(error?.message).toContain('Authorization')
      expect((await bucket.listResumableUploads()).data).toEqual([])
    }
  )

  test('does not send a user token under the signed-out scope', async () => {
    const send = jest.fn().mockResolvedValueOnce(created()).mockResolvedValueOnce(completed())
    const client = createClient(url, 'test-key', { global: { fetch: send } })
    client.auth.getSession = jest.fn().mockResolvedValue({ data: { session: null }, error: null })
    const bucket = client.storage.from('videos')
    const { error } = await bucket.uploadResumable('private', file, {
      headers: { Authorization: 'Bearer bob-token' },
    }).done
    expect(error?.message).toContain('Authorization')
    expect(send).not.toHaveBeenCalled()
    const guest = bucket.uploadResumable('public', file, {
      headers: { Authorization: 'Bearer test-key' },
    })
    expect((await guest.done).error).toBeNull()
  })

  test('stops before PATCH if a matching upload header becomes stale after a refresh', async () => {
    const send = jest.fn().mockResolvedValueOnce(created()).mockResolvedValueOnce(completed())
    const client = createClient(url, 'test-key', {
      global: { fetch: send, headers: { Authorization: 'Bearer other-token' } },
    })
    client.auth.getSession = jest
      .fn()
      .mockResolvedValueOnce(session('alice', 'original'))
      .mockResolvedValueOnce(session('alice', 'original'))
      .mockResolvedValue(session('alice', 'refreshed'))
    const bucket = client.storage.from('videos')
    const upload = bucket.uploadResumable('private', file, {
      headers: { authorization: 'bearer original' },
    })
    expect((await upload.done).error?.message).toContain('Authorization')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer original')
    expect(client.auth.getSession).toHaveBeenCalledTimes(3)
    expect((await bucket.listResumableUploads()).data?.map(({ id }) => id)).toEqual([upload.id])
  })

  test('resolves a token-only session with its own token and never lists it as a guest', async () => {
    const send = jest
      .fn()
      .mockResolvedValueOnce(created())
      .mockRejectedValueOnce(new Error('offline'))
    const client = createClient(url, 'test-key', { global: { fetch: send } })
    const missing = new Proxy(
      {},
      {
        get: () => {
          throw new Error('user not cached')
        },
      }
    )
    client.auth.getSession = jest.fn().mockResolvedValue({
      data: { session: { user: missing, access_token: 'token-only' } },
      error: null,
    })
    client.auth.getUser = jest
      .fn()
      .mockResolvedValue({ data: { user: { id: 'alice' } }, error: null })
    const bucket = client.storage.from('videos')
    const first = bucket.uploadResumable('private', file, { retryDelays: [] })
    await first.done
    expect(client.auth.getUser).toHaveBeenCalledWith('token-only')
    expect(send).toHaveBeenCalledTimes(2)
    client.auth.getSession = jest.fn().mockResolvedValue(session('alice', 'refreshed'))
    expect((await bucket.listResumableUploads()).data?.map(({ id }) => id)).toEqual([first.id])
    client.auth.getSession = jest.fn().mockResolvedValue({ data: { session: null }, error: null })
    expect((await bucket.listResumableUploads()).data).toEqual([])
  })

  test('an undefined override preserves the default account scope', async () => {
    const send = jest
      .fn()
      .mockResolvedValueOnce(created())
      .mockRejectedValueOnce(new Error('offline'))
    const client = createClient(url, 'test-key', {
      global: { fetch: send },
      storage: { resumableUploadScope: undefined },
    })
    client.auth.getSession = jest.fn().mockResolvedValue(session('alice', 'token'))
    const bucket = client.storage.from('videos')
    await bucket.uploadResumable('private', file, { retryDelays: [] }).done
    expect((await bucket.listResumableUploads()).data).toHaveLength(1)
    client.auth.getSession = jest.fn().mockResolvedValue(session('bob', 'token'))
    expect((await bucket.listResumableUploads()).data).toEqual([])
  })

  test('keeps an explicit scope callback for custom account namespaces', async () => {
    const scope = jest.fn().mockReturnValue('custom')
    const client = createClient(url, 'test-key', { storage: { resumableUploadScope: scope } })
    client.auth.getSession = jest.fn()
    await client.storage.from('videos').listResumableUploads()
    expect(scope).toHaveBeenCalledTimes(1)
    expect(client.auth.getSession).not.toHaveBeenCalled()
  })
})

test('resumable uploads use the current token and configured fetch for every chunk', async () => {
  let token = 'first'
  const requests: Request[] = []
  const client = createClient('https://project.supabase.co', 'test-key', {
    accessToken: async () => token,
    storage: { useNewHostname: true },
    global: {
      fetch: async (url, init) => {
        const req = new Request(url, init)
        requests.push(req)
        if (req.method === 'POST') {
          return new Response(null, { status: 201, headers: { Location: req.url + '/upload-id' } })
        }
        const headers = new Headers({ 'Upload-Offset': String(requests.length - 1) })
        if (requests.length === 3) {
          headers.set('Tus-Complete', '1')
          headers.set('Supabase-Object-Id', 'object')
          headers.set('Supabase-Object-Version-Id', 'version')
        }
        return new Response(null, { status: 204, headers })
      },
    },
  })
  const upload = client.storage.from('bucket').uploadResumable('clip', new Uint8Array(2), {
    chunkSize: 1,
    onProgress: () => {
      token = 'refreshed'
    },
  })
  expect((await upload.done).error).toBeNull()
  expect(requests[0].url).toBe('https://project.storage.supabase.co/storage/v1/upload/resumable')
  expect(requests.map((req) => req.headers.get('authorization'))).toEqual([
    'Bearer first',
    'Bearer first',
    'Bearer refreshed',
  ])
  expect(requests.every((req) => req.headers.get('apikey') === 'test-key')).toBe(true)
})

describe('multipart storage uploads through createClient', () => {
  test('sends fields before the file and forwards authentication', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ Id: 'object-id', Key: 'bucket/sample.bin' }), {
        headers: { 'content-type': 'application/json' },
      })
    )
    const client = createClient('https://project.supabase.co', 'test-key', {
      accessToken: async () => 'test-token',
      global: { fetch: fetchMock },
    })
    const bytes = Buffer.from('upload payload')
    const form = new FormData()
    form.append('file', new Blob([bytes]), 'sample.bin')
    form.append('contentType', 'text/plain')
    const { error } = await client.storage.from('bucket').upload('sample.bin', form, {
      cacheControl: '7200',
      metadata: { source: 'client' },
    })

    expect(error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    const request = new Request(url, init)
    expect(request.url).toBe('https://project.supabase.co/storage/v1/object/bucket/sample.bin')
    expect(request.headers.get('authorization')).toBe('Bearer test-token')
    expect(request.headers.get('apikey')).toBe('test-key')
    const wire = await request.clone().text()
    for (const name of ['contentType', 'cacheControl', 'metadata']) {
      const position = wire.indexOf(`name="${name}"`)
      expect(position).toBeGreaterThanOrEqual(0)
      expect(position).toBeLessThan(wire.indexOf('filename='))
    }
    const body = await request.formData()
    expect(body.get('contentType')).toBe('text/plain')
    expect(body.get('cacheControl')).toBe('7200')
    expect(body.get('metadata')).toBe('{"source":"client"}')
    const file = body.get('file') as File
    expect(file.name).toBe('sample.bin')
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes)
  })
})
