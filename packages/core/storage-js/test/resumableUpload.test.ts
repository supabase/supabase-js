import { StorageClient, StorageApiError, ResumableUploadStore } from '../src'

const base = 'https://example.test/prefix/storage/v1'
const endpoint = base + '/upload/resumable'
const url = endpoint + '/one'
const file = new Uint8Array([1, 2, 3, 4])
const ids = { 'Supabase-Object-Id': 'object', 'Supabase-Object-Version-Id': 'version' }
const created = (location = url) => new Response(null, { status: 201, headers: { location } })
const patch = (offset: number, complete = false) =>
  new Response(null, {
    status: 204,
    headers: {
      'Upload-Offset': String(offset),
      ...(complete ? { 'Tus-Complete': '1', ...ids } : {}),
    },
  })
const head = (offset: number, headers = {}) =>
  new Response(null, {
    headers: { 'Upload-Offset': String(offset), 'Upload-Length': '4', ...headers },
  })

function setup(...steps: (Response | Error)[]) {
  const requests: Request[] = []
  const client = new StorageClient(base, {}, async (input, init) => {
    requests.push(new Request(input, init))
    const step = steps.shift()
    if (step instanceof Error) throw step
    return step ?? new Response('Unexpected request', { status: 400 })
  })
  return { client, bucket: client.from('videos'), requests }
}

function store() {
  const items = new Map<string, string>()
  const adapter: ResumableUploadStore = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value)
    },
    removeItem: (key) => {
      items.delete(key)
    },
    getAllKeys: () => [...items.keys()],
  }
  return { adapter, items }
}

test('sends utf-8 metadata, chunks and upsert through the configured endpoint', async () => {
  const { bucket, requests } = setup(created(), patch(3), patch(4, true))
  const progress = jest.fn()
  const upload = bucket.uploadResumable('/folder//é.mp4', new Blob([file], { type: 'video/mp4' }), {
    upsert: true,
    chunkSize: 3,
    metadata: { name: '東京' },
    contentEncoding: 'gzip',
    cacheControl: '60',
    headers: { 'x-test': 'test' },
    onProgress: progress,
  })
  expect(await upload.done).toEqual({
    error: null,
    data: {
      path: 'folder/é.mp4',
      fullPath: 'videos/folder/é.mp4',
      id: 'object',
      versionId: 'version',
    },
  })
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'PATCH'])
  const [post, first, last] = requests
  expect(post.url).toBe(endpoint)
  expect(post.body).toBeNull()
  expect(post.headers.get('Upload-Length')).toBe('4')
  const metadata = Object.fromEntries(
    (post.headers.get('Upload-Metadata') ?? '').split(',').map((pair) => {
      const [key, value] = pair.split(' ')
      return [key, Buffer.from(value, 'base64').toString()]
    })
  )
  expect(metadata).toEqual({
    bucketName: 'videos',
    objectName: 'folder/é.mp4',
    contentType: 'video/mp4',
    metadata: '{"name":"東京"}',
    cacheControl: '60',
    contentEncoding: 'gzip',
  })
  for (const req of requests) {
    expect(req.headers.get('Tus-Resumable')).toBe('1.0.0')
    expect(req.headers.get('x-upsert')).toBe('true')
    expect(req.headers.get('x-test')).toBe('test')
    expect(req.redirect).toBe('manual')
  }
  expect(first.headers.get('content-type')).toBe('application/offset+octet-stream')
  expect(last.headers.get('Upload-Offset')).toBe('3')
  expect(new Uint8Array(await first.arrayBuffer())).toEqual(file.slice(0, 3))
  expect(new Uint8Array(await last.arrayBuffer())).toEqual(file.slice(3))
  expect(progress.mock.calls).toEqual([
    [3, 4],
    [4, 4],
  ])
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('leaves cache policy to Storage and prevents stale headers from changing the protocol', async () => {
  const { bucket, requests } = setup(created(), patch(4, true))
  const { error } = await bucket.uploadResumable('video', file, {
    headers: {
      'x-signature': 'stale',
      'x-upsert': 'true',
      'Content-Type': 'application/json',
      'Upload-Offset': '999',
      'Upload-Length': '999',
      'Upload-Metadata': 'invalid',
    },
  }).done
  expect(error).toBeNull()
  const [post, chunk] = requests.map((r) => r.headers)
  expect(post.get('Upload-Metadata')).not.toContain('cacheControl')
  expect(post.has('Upload-Offset')).toBe(false)
  expect(post.has('Content-Type')).toBe(false)
  expect(chunk.has('Upload-Length')).toBe(false)
  expect(chunk.has('Upload-Metadata')).toBe(false)
  for (const headers of [post, chunk]) {
    expect(headers.has('x-upsert')).toBe(false)
    expect(headers.has('x-signature')).toBe(false)
  }
})

test('surfaces an invalid signed token without retrying or switching to a session', async () => {
  const { bucket, requests } = setup(new Response('Invalid signature', { status: 400 }))
  const { error } = await bucket.uploadResumable('video', file, { token: 'bad' }).done
  expect(error).toMatchObject({ status: 400, message: 'Invalid signature' })
  expect(requests.map((r) => r.url)).toEqual([endpoint + '/sign'])
})

test('cross-origin browser requests use headers allowed by the Storage tus preflight', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', {
    value: new URL('https://app.test'),
    configurable: true,
  })
  try {
    const { bucket, requests } = setup(created(), patch(4, true))
    bucket.setHeader('Authorization', 'Bearer session').setHeader('apikey', 'key')
    expect((await bucket.uploadResumable('file', file).done).error).toBeNull()
    for (const req of requests) {
      expect(req.headers.has('X-Client-Info')).toBe(false)
      expect(req.headers.get('Authorization')).toBe('Bearer session')
      expect(req.headers.get('apikey')).toBe('key')
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'location', original)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('keeps in-memory recovery when browser storage and Web Locks are blocked', async () => {
  const denied = new DOMException('Access denied', 'SecurityError')
  const lock = jest.fn().mockRejectedValue(denied)
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { navigator: { locks: { request: lock } } },
  })
  try {
    const { client, bucket, requests } = setup(
      created(),
      new Error('offline'),
      head(2),
      patch(4, true)
    )
    const first = bucket.uploadResumable('video', file, { retryDelays: [] })
    await first.done
    const resumed = client.from('videos').uploadResumable('video', file, { uploadId: first.id })
    expect((await resumed.done).data?.id).toBe('object')
    expect(lock).toHaveBeenCalledTimes(2)
    expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD', 'PATCH'])
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('can cancel while waiting for a retry without sending another PATCH', async () => {
  const { bucket, requests } = setup(
    created(),
    new Response('busy', { status: 429 }),
    new Response(null, { status: 204 })
  )
  const upload = bucket.uploadResumable('video', file, { retryDelays: [30000] })
  await new Promise((resolve) => setTimeout(resolve, 0))
  upload.cancel()
  expect((await upload.done).error?.name).toBe('AbortError')
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'DELETE'])
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('finishes an empty upload on creation without saving a record', async () => {
  const { adapter } = store()
  const put = jest.spyOn(adapter, 'setItem')
  const send = jest.fn().mockResolvedValue(
    new Response(null, {
      status: 201,
      headers: { 'Tus-Complete': '1', ...ids },
    })
  )
  const bucket = new StorageClient(base, {}, send, { resumableUploadStore: adapter }).from('videos')
  const { data } = await bucket.uploadResumable('empty', new ArrayBuffer(0)).done
  expect(data?.id).toBe('object')
  expect(put).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})

test('pause retains the record and resume follows HEAD even when the offset decreased', async () => {
  const { client, bucket, requests } = setup(created(), patch(2), head(1), patch(3), patch(4, true))
  let paused!: () => void
  const ready = new Promise<void>((resolve) => {
    paused = resolve
  })
  const progress: number[] = []
  const upload = bucket.uploadResumable('video', file, {
    chunkSize: 2,
    onProgress: (offset) => {
      progress.push(offset)
      if (offset === 2) {
        upload.pause()
        paused()
      }
    },
  })
  await ready
  expect((await client.from('videos').listResumableUploads()).data).toEqual([
    { id: upload.id, path: 'video', size: 4, bucket: 'videos', createdAt: expect.any(Number) },
  ])
  expect((await client.from('other').listResumableUploads()).data).toEqual([])
  const duplicate = bucket.uploadResumable('video', file, { uploadId: upload.id })
  expect((await duplicate.done).error?.message).toContain('already running')
  expect(requests).toHaveLength(2)
  upload.resume()
  upload.resume()
  expect((await upload.done).error).toBeNull()
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD', 'PATCH', 'PATCH'])
  expect(requests[3].headers.get('Upload-Offset')).toBe('1')
  expect(progress).toEqual([2, 1, 3, 4])
})

test('reattaches by id across clients, keeping identical destinations independent', async () => {
  const { adapter, items } = store()
  const createClient = (fetcher: typeof fetch) =>
    new StorageClient(base, {}, fetcher, { resumableUploadStore: adapter })
  const interrupted = createClient(async (_url, init) => {
    if (init?.method === 'POST') return created(url + items.size)
    throw new TypeError('offline')
  }).from('videos')
  const opts = { upsert: true, retryDelays: [], headers: { authorization: 'Bearer private' } }
  const a = interrupted.uploadResumable('video', file, opts)
  await a.done
  const b = interrupted.uploadResumable('video', file, opts)
  await b.done
  expect(a.id).not.toEqual(b.id)
  expect(items.size).toBe(2)
  expect([...items.values()].join('')).not.toContain('private')
  const send = jest.fn().mockResolvedValueOnce(head(2)).mockResolvedValueOnce(patch(4, true))
  const bucket = createClient(send).from('videos')
  const resume = { uploadId: a.id }
  expect((await bucket.uploadResumable('video', file.slice(1), resume).done).error).toBeTruthy()
  expect((await bucket.uploadResumable('other', file, resume).done).error).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
  expect((await bucket.uploadResumable('video', file, resume).done).error).toBeNull()
  expect(send.mock.calls[0][0]).toBe(url + '0')
  expect(send.mock.calls[0][1].method).toBe('HEAD')
  expect(send.mock.calls[1][1].headers.get('x-upsert')).toBe('true')
  expect(send.mock.calls[1][1].body).toEqual(file.slice(2))
  expect((await bucket.listResumableUploads()).data?.map((r) => r.id)).toEqual([b.id])
})

test.each([404, 410])('starts over after HTTP %i and preserves signed metadata', async (status) => {
  const signed = endpoint + '/sign'
  const { bucket, requests } = setup(
    created(signed + '/a'),
    patch(2),
    new Response(null, { status }),
    created(signed + '/b'),
    patch(2),
    patch(4, true)
  )
  const onProgress = jest.fn()
  const { error } = await bucket.uploadResumable('video', file, {
    token: 'signature',
    upsert: true,
    chunkSize: 2,
    onProgress,
    metadata: { a: 1 },
  }).done
  expect(error).toBeNull()
  expect(requests[0].url).toBe(signed)
  expect(requests[0].headers.get('Upload-Metadata')).toBe(
    requests[3].headers.get('Upload-Metadata')
  )
  for (const req of requests) {
    expect(req.headers.get('x-signature')).toBe('signature')
    expect(req.headers.has('x-upsert')).toBe(false)
  }
  expect(onProgress.mock.calls).toEqual([
    [2, 4],
    [0, 4],
    [2, 4],
    [4, 4],
  ])
})

test.each([408, 409, 429, 503])(
  'resyncs on HTTP %i and bounds retries per chunk',
  async (status) => {
    const fail = () => new Response('retry', { status })
    const { bucket, requests } = setup(
      created(),
      fail(),
      head(0),
      patch(2),
      fail(),
      head(2),
      fail()
    )
    const { error } = await bucket.uploadResumable('video', file, {
      chunkSize: 2,
      retryDelays: [0],
    }).done
    expect(error?.status).toBe(status)
    expect(requests.map((r) => r.method)).toEqual([
      'POST',
      'PATCH',
      'HEAD',
      'PATCH',
      'PATCH',
      'HEAD',
      'PATCH',
    ])
  }
)

test('starts a new retry budget when HEAD confirms the lost PATCH reached Storage', async () => {
  const { bucket, requests } = setup(
    created(),
    new TypeError('first response lost'),
    head(2),
    new TypeError('last response lost'),
    head(4, ids)
  )
  const { data, error } = await bucket.uploadResumable('video', file, {
    chunkSize: 2,
    retryDelays: [0],
  }).done
  expect(error).toBeNull()
  expect(data?.id).toBe('object')
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD', 'PATCH', 'HEAD'])
})

test('a partial HEAD offset does not replenish the retry budget', async () => {
  const { bucket, requests } = setup(
    created(),
    new TypeError('lost'),
    head(1),
    new Response('busy', { status: 503 })
  )
  const { error } = await bucket.uploadResumable('video', file, {
    chunkSize: 2,
    retryDelays: [0],
  }).done
  expect(error?.status).toBe(503)
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD', 'PATCH'])
})

test('cancel after a failed PATCH removes the record and attempts termination once', async () => {
  const { bucket, requests } = setup(
    created(),
    new Error('offline'),
    new Response(null, { status: 500 })
  )
  const upload = bucket.uploadResumable('video', file, { retryDelays: [] })
  const result = await upload.done
  expect(result.error?.name).toBe('StorageUnknownError')
  expect((await bucket.listResumableUploads()).data).toHaveLength(1)
  await Promise.all([upload.cancel(), upload.cancel()])
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'DELETE'])
  expect((await bucket.listResumableUploads()).data).toEqual([])
  expect(await upload.done).toBe(result)
})

test('an old handle cannot cancel a replacement upload with the same id', async () => {
  const { bucket, requests } = setup(
    created(),
    new Error('offline'),
    new Response(null, { status: 410 }),
    created(endpoint + '/replacement'),
    new Error('offline')
  )
  const first = bucket.uploadResumable('video', file, { retryDelays: [] })
  await first.done
  const replacement = bucket.uploadResumable('video', file, { uploadId: first.id, retryDelays: [] })
  await replacement.done
  await first.cancel()
  expect((await bucket.listResumableUploads()).data?.map(({ id }) => id)).toEqual([first.id])
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD', 'POST', 'PATCH'])
})

test('a throwing progress listener cannot replace a committed result', async () => {
  const { bucket, requests } = setup(created(), patch(4, true))
  const failure = new Error('listener failed')
  const report = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    const upload = bucket.throwOnError().uploadResumable('video', file, {
      onProgress: () => {
        throw failure
      },
    })
    expect((await upload.done).data).toMatchObject({ id: 'object', versionId: 'version' })
    expect(report).toHaveBeenCalledWith(expect.any(String), failure)
    await upload.cancel()
    expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH'])
    expect((await bucket.listResumableUploads()).data).toEqual([])
  } finally {
    report.mockRestore()
  }
})

test('stops when the next delay would exceed the time budget', async () => {
  const { bucket, requests } = setup(created(), new TypeError('offline'))
  const { error } = await bucket.uploadResumable('video', file, {
    retryDelays: [5000],
    retryTimeout: 100,
  }).done
  expect(error?.name).toBe('StorageUnknownError')
  expect(requests).toHaveLength(2)
})

test('does not treat a full offset without a committed object as success', async () => {
  const { bucket } = setup(created(), new TypeError('offline'), head(4))
  const { error } = await bucket.uploadResumable('video', file).done
  expect(error?.message).toContain('commit could not be confirmed')
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('uses the last error if a resync stalls until the retry deadline', async () => {
  const methods: string[] = []
  const client = new StorageClient(base, {}, async (_url, init) => {
    methods.push(init?.method ?? 'GET')
    if (init?.method === 'POST') return created()
    if (init?.method === 'PATCH') return new Response('retry later', { status: 503 })
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    })
  })
  const { error } = await client.from('videos').uploadResumable('video', file, {
    retryTimeout: 100,
  }).done
  expect(error).toMatchObject({ status: 503, message: 'retry later' })
  expect(methods).toEqual(['POST', 'PATCH', 'HEAD'])
})

test('accepts completion IDs when CORS hides Tus-Complete', async () => {
  const { bucket, requests } = setup(
    created(),
    new Response(null, {
      status: 204,
      headers: { 'Upload-Offset': '4', ...ids },
    })
  )
  const { data } = await bucket.uploadResumable('video', file).done
  expect(data?.id).toBe('object')
  expect(requests).toHaveLength(2)
})

test('stops if a replacement upload URL is also immediately gone', async () => {
  const gone = () => new Response(null, { status: 410 })
  const { bucket, requests } = setup(created(), gone(), created(endpoint + '/two'), gone())
  const { error } = await bucket.uploadResumable('video', file).done
  expect(error?.status).toBe(410)
  expect(requests).toHaveLength(4)
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('bounds restarts even when every new upload loses the same second chunk', async () => {
  const gone = () => new Response(null, { status: 410 })
  const { bucket, requests } = setup(
    created(),
    patch(2),
    gone(),
    created(url + '2'),
    patch(2),
    gone()
  )
  const { error } = await bucket.uploadResumable('video', file, { chunkSize: 2 }).done
  expect(error?.status).toBe(410)
  expect(requests).toHaveLength(6)
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('a 404 from a custom account lookup does not expire the saved upload', async () => {
  const send = jest.fn().mockResolvedValueOnce(created())
  const bucket = new StorageClient(base, {}, send, {
    resumableUploadScope: (headers) => {
      if (headers && send.mock.calls.length) throw new StorageApiError('Lookup failed', 404, '404')
      return 'alice'
    },
  }).from('videos')
  const upload = bucket.uploadResumable('video', file, { retryDelays: [] })
  const { error } = await upload.done
  expect(send).toHaveBeenCalledTimes(1)
  expect((await bucket.listResumableUploads()).data?.map(({ id }) => id)).toEqual([upload.id])
  expect(error?.message).toContain('upload account')
})

test('releases the remote upload if persistence fails before the first chunk', async () => {
  const { adapter } = store()
  adapter.setItem = () => {
    throw new Error('quota')
  }
  const send = jest
    .fn()
    .mockResolvedValueOnce(created())
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  const bucket = new StorageClient(base, {}, send, { resumableUploadStore: adapter }).from('videos')
  const { error } = await bucket.uploadResumable('video', file).done
  expect(error?.message).toContain('upload store')
  expect(send.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'DELETE'])
})

test('does not report a failed write when only local cleanup failed', async () => {
  const { adapter } = store()
  adapter.removeItem = () => {
    throw new Error('storage unavailable')
  }
  const send = jest.fn().mockResolvedValueOnce(created()).mockResolvedValueOnce(patch(4, true))
  const bucket = new StorageClient(base, {}, send, { resumableUploadStore: adapter }).from('videos')
  const { data, error } = await bucket.uploadResumable('video', file).done
  expect(error).toBeNull()
  expect(data?.id).toBe('object')
  expect(send).toHaveBeenCalledTimes(2)
})

test('one corrupt entry cannot hide another upload or impersonate its id', async () => {
  const { adapter, items } = store()
  const send = jest
    .fn()
    .mockResolvedValueOnce(created())
    .mockRejectedValueOnce(new Error('offline'))
  const bucket = new StorageClient(base, {}, send, { resumableUploadStore: adapter }).from('videos')
  const upload = bucket.uploadResumable('video', file, { retryDelays: [] })
  await upload.done
  const [[key, record]] = items
  items.set(key + '-corrupt', '{')
  items.set(key + '-copy', record)
  const { data, error } = await bucket.listResumableUploads()
  expect(error).toBeNull()
  expect(data?.map((item) => item.id)).toEqual([upload.id])
})

test('uses the returned same-origin forwarded prefix verbatim', async () => {
  const location = 'https://example.test/external/upload/resumable/one'
  const { bucket, requests } = setup(created(location), patch(4, true))
  expect((await bucket.uploadResumable('video', file).done).error).toBeNull()
  expect(requests[1].url).toBe(location)
})

test('rejects an offset beyond the end of the source', async () => {
  const { bucket, requests } = setup(created(), new TypeError('lost'), head(5))
  const { error } = await bucket.uploadResumable('video', file).done
  expect(error?.message).toContain('Upload-Offset')
  expect(requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'HEAD'])
})

test('a path conflict on the last PATCH is terminal', async () => {
  const { bucket, requests } = setup(
    created(),
    new Response('The resource already exists\n', { status: 409 })
  )
  const { error } = await bucket.uploadResumable('video', file).done
  expect(error).toBeInstanceOf(StorageApiError)
  expect(error).toMatchObject({
    status: 409,
    code: 'KeyAlreadyExists',
    message: 'The resource already exists',
  })
  expect(requests).toHaveLength(2)
  expect((await bucket.listResumableUploads()).data).toEqual([])
})

test('honors throwOnError and does not retry a file size rejection', async () => {
  const { bucket, requests } = setup(new Response('File too large', { status: 413 }))
  await expect(bucket.throwOnError().uploadResumable('video', file).done).rejects.toMatchObject({
    status: 413,
    code: 'EntityTooLarge',
    message: 'File too large',
  })
  expect(requests).toHaveLength(1)
})

test.each(['https://other.test/upload/resumable/id', endpoint + '/../../object/id', 'invalid'])(
  'rejects an invalid Location before forwarding credentials to %s',
  async (location) => {
    const { bucket, requests } = setup(created(location))
    const { error } = await bucket.uploadResumable('video', file).done
    expect(error?.message).toContain('upload URL')
    expect(requests).toHaveLength(1)
  }
)

test('rejects non-object metadata before creating a resource', async () => {
  const { bucket, requests } = setup()
  const { error } = await bucket.uploadResumable('video', file, { metadata: [] }).done
  expect(error?.message).toContain('JSON object')
  expect(requests).toHaveLength(0)
})

test('aborting during a signed PATCH attempts DELETE and still cancels when DELETE fails', async () => {
  const controller = new AbortController()
  const requests: Request[] = []
  let saved = ''
  const { adapter, items } = store()
  const client = new StorageClient(
    base,
    {},
    async (input, init) => {
      const req = new Request(input, init)
      requests.push(req)
      if (req.method === 'POST') return created(endpoint + '/sign/id')
      if (req.method === 'DELETE') return new Response(null, { status: 500 })
      saved = [...items.values()].join('')
      controller.abort()
      throw req.signal.reason
    },
    { resumableUploadStore: adapter }
  )
  const { error } = await client.from('videos').uploadResumable('video', file, {
    token: 'secret-token',
    signal: controller.signal,
  }).done
  expect(error?.name).toBe('AbortError')
  expect(items.size).toBe(0)
  expect(saved).toContain('video')
  expect(saved).not.toContain('secret-token')
  expect(requests.map((req) => req.method)).toEqual(['POST', 'PATCH', 'DELETE'])
  expect(requests[1].signal.aborted).toBe(true)
  expect(requests[2].signal.aborted).toBe(false)
  expect(requests[2].headers.get('x-signature')).toBe('secret-token')
})

test('immediate cancellation settles even when paused before creation', async () => {
  const { bucket, requests } = setup()
  const upload = bucket.uploadResumable('video', file)
  upload.pause()
  upload.cancel()
  expect((await upload.done).error?.name).toBe('AbortError')
  expect(requests).toHaveLength(0)
})
