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
