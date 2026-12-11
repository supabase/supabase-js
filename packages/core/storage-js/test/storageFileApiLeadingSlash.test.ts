import { StorageClient } from '../src/index'

describe('Paths sent in request bodies', () => {
  let fetchMock: jest.MockedFunction<typeof fetch>
  let files: ReturnType<StorageClient['from']>

  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ Key: 'bucket/folder/b.txt', data: [] }), {
        headers: { 'content-type': 'application/json' },
      })
    )
    files = new StorageClient('http://localhost/storage/v1', {}, fetchMock).from('bucket')
  })

  async function sentBody(): Promise<Record<string, unknown>> {
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0]
    return JSON.parse(init?.body as string)
  }

  test.each(['copy', 'move'] as const)(
    '%s strips a leading slash from both paths',
    async (operation) => {
      await files[operation]('/folder/a.txt', '/folder/b.txt')

      expect(await sentBody()).toMatchObject({
        sourceKey: 'folder/a.txt',
        destinationKey: 'folder/b.txt',
      })
    }
  )

  test('remove strips a leading slash from every prefix', async () => {
    await files.remove(['/folder/a.txt', '/folder/b.txt'])

    expect(await sentBody()).toMatchObject({ prefixes: ['folder/a.txt', 'folder/b.txt'] })
  })

  test('remove keeps versioned entries and normalizes their path', async () => {
    await files.remove([{ path: '/folder/a.txt', versionId: 'v1' }])

    expect(await sentBody()).toMatchObject({
      prefixes: [{ path: 'folder/a.txt', versionId: 'v1' }],
    })
  })

  test('remove normalizes a mixed batch of strings and versioned entries', async () => {
    await files.remove(['/folder/a.txt', { path: '/folder/b.txt', versionId: 'v2' }])

    expect(await sentBody()).toMatchObject({
      prefixes: ['folder/a.txt', { path: 'folder/b.txt', versionId: 'v2' }],
    })
  })

  test('list strips a leading slash from the prefix', async () => {
    await files.list('/folder')

    expect(await sentBody()).toMatchObject({ prefix: 'folder' })
  })

  test('createSignedUrls strips a leading slash from every path', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            error: null,
            path: 'folder/a.txt',
            signedURL: 'http://localhost/a',
            signedUrl: 'http://localhost/a',
          },
          {
            error: null,
            path: 'folder/b.txt',
            signedURL: 'http://localhost/b',
            signedUrl: 'http://localhost/b',
          },
        ]),
        { headers: { 'content-type': 'application/json' } }
      )
    )

    await files.createSignedUrls(['/folder/a.txt', '/folder/b.txt'], 60)

    expect(await sentBody()).toMatchObject({ paths: ['folder/a.txt', 'folder/b.txt'] })
  })

  test('listV2 strips a leading slash from the prefix', async () => {
    await files.listV2({ prefix: '/folder' })

    expect(await sentBody()).toMatchObject({ prefix: 'folder' })
  })
})
