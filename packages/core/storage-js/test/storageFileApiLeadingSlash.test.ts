import { StorageClient } from '../src/index'

describe('Leading slashes in paths sent in request bodies', () => {
  const fetchMock: jest.MockedFunction<typeof fetch> = jest.fn()
  const files = new StorageClient('http://localhost/storage/v1', {}, fetchMock).from('bucket')

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(
      async () => new Response('[]', { headers: { 'content-type': 'application/json' } })
    )
  })

  async function sentBody() {
    const [url, init] = fetchMock.mock.calls[0]
    return new Request(url, init).json()
  }

  test.each(['copy', 'move'] as const)('%s strips them', async (operation) => {
    await files[operation]('/folder/a.txt', '//folder/b.txt')
    expect(await sentBody()).toMatchObject({
      sourceKey: 'folder/a.txt',
      destinationKey: 'folder/b.txt',
    })
  })

  test('remove strips them from strings and versioned entries', async () => {
    await files.remove(['/folder/a.txt', { path: '/folder/b.txt', versionId: 'v1' }])
    expect(await sentBody()).toEqual({
      prefixes: ['folder/a.txt', { path: 'folder/b.txt', versionId: 'v1' }],
    })
  })

  test('createSignedUrls strips them', async () => {
    await files.createSignedUrls(['/folder/a.txt'], 60)
    expect(await sentBody()).toEqual({ expiresIn: 60, paths: ['folder/a.txt'] })
  })

  test('list strips them from the folder path', async () => {
    await files.list('/folder')
    expect(await sentBody()).toMatchObject({ prefix: 'folder' })
  })

  test('listV2 strips them from the prefix', async () => {
    await files.listV2({ prefix: '/folder/' })
    expect(await sentBody()).toEqual({ prefix: 'folder/' })
  })
})
