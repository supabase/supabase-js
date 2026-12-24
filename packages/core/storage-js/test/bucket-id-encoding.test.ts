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
