import { createClient } from '../../src/index'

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

describe('storage uploads with onUploadProgress through createClient', () => {
  class FakeXMLHttpRequest {
    static last: FakeXMLHttpRequest
    requestHeaders: Record<string, string> = {}
    url = ''
    status = 0
    statusText = ''
    responseType = ''
    response: ArrayBuffer | null = null
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      FakeXMLHttpRequest.last = this
    }
    open(_method: string, url: string) {
      this.url = url
    }
    setRequestHeader(key: string, value: string) {
      this.requestHeaders[key.toLowerCase()] = value
    }
    getAllResponseHeaders() {
      return 'content-type: application/json\r\n'
    }
    send() {
      setTimeout(() => {
        this.upload.onprogress?.({ loaded: 3, total: 3, lengthComputable: true } as ProgressEvent)
        this.status = 200
        this.response = new TextEncoder().encode(
          JSON.stringify({ Id: 'object-id', Key: 'bucket/sample.bin' })
        ).buffer as ArrayBuffer
        this.onload?.()
      }, 0)
    }
  }

  beforeEach(() => {
    ;(globalThis as any).XMLHttpRequest = FakeXMLHttpRequest
  })
  afterEach(() => {
    delete (globalThis as any).XMLHttpRequest
  })

  test('sends with XMLHttpRequest and keeps the auth headers', async () => {
    const client = createClient('https://project.supabase.co', 'test-key', {
      accessToken: async () => 'test-token',
    })
    const onUploadProgress = jest.fn()

    const { error } = await client.storage
      .from('bucket')
      .upload('sample.bin', new Blob(['abc']), { onUploadProgress })

    expect(error).toBeNull()
    expect(onUploadProgress).toHaveBeenCalledWith({ loaded: 3, total: 3 })
    const xhr = FakeXMLHttpRequest.last
    expect(xhr.url).toBe('https://project.supabase.co/storage/v1/object/bucket/sample.bin')
    expect(xhr.requestHeaders.authorization).toBe('Bearer test-token')
    expect(xhr.requestHeaders.apikey).toBe('test-key')
  })

  test('keeps a custom global fetch and calls the callback once on completion', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ Id: 'object-id', Key: 'bucket/sample.bin' }), {
        headers: { 'content-type': 'application/json' },
      })
    )
    const client = createClient('https://project.supabase.co', 'test-key', {
      global: { fetch: fetchMock },
    })
    const onUploadProgress = jest.fn()

    const { error } = await client.storage
      .from('bucket')
      .upload('sample.bin', new Blob(['abc']), { onUploadProgress })

    expect(error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onUploadProgress.mock.calls).toEqual([[{ loaded: 3, total: 3 }]])
  })
})
