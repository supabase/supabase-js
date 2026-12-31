import { StorageClient } from '../src/index'
import StorageFileApi from '../src/packages/StorageFileApi'
import StorageAnalyticsClient from '../src/packages/StorageAnalyticsClient'

const base = 'https://example.invalid/storage/v1'
const headers = { apikey: 'test-key' }

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('bucket ids containing URL delimiters', () => {
  test.each([
    ['getBucket', (client: StorageClient) => client.getBucket('my?bucket')],
    ['updateBucket', (client: StorageClient) => client.updateBucket('my?bucket', { public: true })],
    ['emptyBucket', (client: StorageClient) => client.emptyBucket('my?bucket')],
    ['deleteBucket', (client: StorageClient) => client.deleteBucket('my?bucket')],
  ])('%s encodes the bucket id', async (_name, run) => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ message: 'ok' }))
    const client = new StorageClient(base, headers, fetchMock as unknown as typeof fetch)

    const result = await (run(client) as Promise<{ error: unknown }>)

    expect(result.error).toBeNull()
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${base}/bucket/my%3Fbucket${_name === 'emptyBucket' ? '/empty' : ''}`
    )
  })

  test('object endpoints encode the bucket id', async () => {
    const fetchMock = jest.fn().mockImplementation(async (url: string) => {
      if (url.includes('/object/sign/')) return jsonResponse([])
      if (url.includes('/object/list-v2/')) return jsonResponse({ folders: [], objects: [] })
      return jsonResponse([])
    })
    const files = new StorageFileApi(
      base,
      headers,
      'my?bucket',
      fetchMock as unknown as typeof fetch
    )

    expect((await files.createSignedUrls(['a.png'], 60)).error).toBeNull()
    expect((await files.remove(['a.png'])).error).toBeNull()
    expect((await files.list()).error).toBeNull()
    expect((await files.listV2()).error).toBeNull()

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${base}/object/sign/my%3Fbucket`,
      `${base}/object/my%3Fbucket`,
      `${base}/object/list/my%3Fbucket`,
      `${base}/object/list-v2/my%3Fbucket`,
    ])
  })

  const objectRoutes: [string, string, (files: StorageFileApi) => PromiseLike<unknown>][] = [
    ['upload', 'object', (files) => files.upload('a.png', Buffer.from('{}'))],
    ['update', 'object', (files) => files.update('a.png', Buffer.from('{}'))],
    ['download', 'object', (files) => files.download('a.png')],
    [
      'transformed download',
      'render/image/authenticated',
      (files) => files.download('a.png', { transform: { width: 100 } }),
    ],
    ['info', 'object/info', (files) => files.info('a.png')],
    ['exists', 'object/info', (files) => files.exists('a.png')],
    ['createSignedUrl', 'object/sign', (files) => files.createSignedUrl('a.png', 60)],
    [
      'createSignedUploadUrl',
      'object/upload/sign',
      (files) => files.createSignedUploadUrl('a.png'),
    ],
    [
      'uploadToSignedUrl',
      'object/upload/sign',
      (files) => files.uploadToSignedUrl('a.png', 'test-token', Buffer.from('{}')),
    ],
  ]

  describe.each(objectRoutes)('%s', (_name, route, run) => {
    test.each([
      ['my?bucket', 'my%3Fbucket'],
      ['my#bucket', 'my%23bucket'],
      ['my?bucket/folder', 'my%3Fbucket/folder'],
      ['my%20bucket', 'my%20bucket'],
      ['my%3Fbucket', 'my%3Fbucket'],
    ])('requests bucket %s as %s', async (bucket, encoded) => {
      const fetchMock = jest.fn().mockImplementation(async () =>
        jsonResponse({
          url: `/object/upload/sign/${encoded}/a.png?token=test-token`,
          signedURL: `/object/sign/${encoded}/a.png?token=test-token`,
        })
      )
      const files = new StorageFileApi(base, headers, bucket, fetchMock as unknown as typeof fetch)

      expect(await run(files)).toMatchObject({ error: null })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const url = new URL(fetchMock.mock.calls[0][0])
      expect(url.origin + url.pathname).toBe(`${base}/${route}/${encoded}/a.png`)
      expect(url.hash).toBe('')
    })
  })

  test.each([
    ['my?bucket', 'my%3Fbucket'],
    ['my#bucket', 'my%23bucket'],
    ['my?bucket/folder', 'my%3Fbucket/folder'],
    ['my bucket', 'my%20bucket'],
  ])('getPublicUrl encodes bucket %s as %s', (bucket, encoded) => {
    const files = new StorageFileApi(base, headers, bucket)

    expect(files.getPublicUrl('a.png').data.publicUrl).toBe(
      `${base}/object/public/${encoded}/a.png`
    )
    expect(files.getPublicUrl('a.png', { download: true }).data.publicUrl).toBe(
      `${base}/object/public/${encoded}/a.png?download=`
    )
    expect(files.getPublicUrl('a.png', { transform: { width: 100 } }).data.publicUrl).toBe(
      `${base}/render/image/public/${encoded}/a.png?width=100`
    )
  })

  test('preserves already-encoded bucket names', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse([]))
    const files = new StorageFileApi(
      base,
      headers,
      'my%20bucket',
      fetchMock as unknown as typeof fetch
    )

    await files.list()

    expect(fetchMock.mock.calls[0][0]).toBe(`${base}/object/list/my%20bucket`)
  })

  test('analytics deleteBucket encodes the bucket id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ message: 'ok' }))
    const analytics = new StorageAnalyticsClient(
      `${base}/iceberg`,
      headers,
      fetchMock as unknown as typeof fetch
    )

    const result = await analytics.deleteBucket('my?bucket')

    expect(result.error).toBeNull()
    expect(fetchMock.mock.calls[0][0]).toBe(`${base}/iceberg/bucket/my%3Fbucket`)
  })
})
