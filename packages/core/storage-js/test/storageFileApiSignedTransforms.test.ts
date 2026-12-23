import StorageFileApi from '../src/packages/StorageFileApi'

const base = 'https://example.invalid/storage/v1'

describe('batch signed image URLs', () => {
  it('sends transformations once and preserves per-object errors and URL options', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            path: 'cat.png',
            error: null,
            signedURL: '/render/image/sign/avatars/cat.png?token=signed',
          },
          { path: 'missing.png', error: 'not found', signedURL: null },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const files = new StorageFileApi(base, {}, 'avatars', fetchMock)
    const transform = { width: 100, height: 200, resize: 'contain' as const }
    const options = { transform, download: 'cat picture.png', cacheNonce: 'v1' }
    const result = await files.createSignedUrls(['cat.png', 'missing.png'], 60, options)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      paths: ['cat.png', 'missing.png'],
      expiresIn: 60,
      transform,
    })
    expect(result.error).toBeNull()
    expect(result.data?.[0].signedUrl).toBe(
      `${base}/render/image/sign/avatars/cat.png?token=signed&download=cat+picture.png&cacheNonce=v1`
    )
    expect(result.data?.[1]).toEqual({
      path: 'missing.png',
      error: 'not found',
      signedURL: null,
      signedUrl: null,
    })
  })

  it('round-trips Unicode and reserved characters in URL options', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            path: 'cat.png',
            error: null,
            signedURL: '/render/image/sign/avatars/cat.png?token=signed',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const files = new StorageFileApi(base, {}, 'avatars', fetchMock)
    const download = 'café & cat.png'
    const cacheNonce = 'version+1&2'
    const result = await files.createSignedUrls(['cat.png'], 60, {
      transform: { width: 100 },
      download,
      cacheNonce,
    })

    expect(result.error).toBeNull()
    const url = new URL(result.data![0].signedUrl!)
    expect(url.searchParams.get('download')).toBe(download)
    expect(url.searchParams.get('cacheNonce')).toBe(cacheNonce)
    expect(url.searchParams.get('token')).toBe('signed')
  })

  it('preserves service errors when signing transformed images', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: 'Invalid transformation',
          statusCode: '400',
          error: 'Bad Request',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const files = new StorageFileApi(base, {}, 'avatars', fetchMock)
    const result = await files.createSignedUrls(['cat.png'], 60, { transform: { width: 100 } })
    expect(result.data).toBeNull()
    expect(result.error?.message).toBe('Invalid transformation')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('omits transformations when no option is supplied', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('[]', { status: 200 }))
    const files = new StorageFileApi(base, {}, 'avatars', fetchMock)
    await files.createSignedUrls(['cat.png'], 60)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      paths: ['cat.png'],
      expiresIn: 60,
    })
  })
})
