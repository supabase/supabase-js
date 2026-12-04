import { applyTransformOptsToQuery, publicObjectUrl, StorageClient } from '../src'
import type { PublicObjectUrlOptions } from '../src'

describe('publicObjectUrl', () => {
  const projectUrl = 'https://example.invalid/proxy'

  test.each<{ options?: PublicObjectUrlOptions; route: string; query?: string }>([
    { route: 'object/public' },
    { options: { transform: {}, download: false }, route: 'object/public' },
    { options: { transform: { width: 0 } }, route: 'render/image/public' },
    {
      options: { download: true, cacheNonce: '', versionId: '' },
      route: 'object/public',
      query: '?download=&cacheNonce=&versionId=',
    },
    {
      options: {
        download: 'my image+&.png',
        transform: { width: 64, height: 32, resize: 'contain', format: 'origin', quality: 70 },
        cacheNonce: 'v +&',
        versionId: 'old/1',
      },
      route: 'render/image/public',
      query:
        '?download=my+image%2B%26.png&width=64&height=32&resize=contain&format=origin&quality=70&cacheNonce=v+%2B%26&versionId=old%2F1',
    },
  ])('builds $route with $options', ({ options, route, query = '' }) => {
    const expected =
      projectUrl + '/storage/v1/' + route + '/my%20bucket/a//caf%C3%A9%2520.jpg' + query
    const path = '//a//caf\u00e9%20.jpg'
    expect(publicObjectUrl(projectUrl + '/', 'my bucket', path, options)).toBe(expected)

    const fetch = jest.fn()
    const files = new StorageClient(projectUrl + '/storage/v1', {}, fetch).from('my bucket')
    expect(files.getPublicUrl(path, options)).toEqual({ data: { publicUrl: expected } })
    expect(fetch).not.toHaveBeenCalled()
  })

  test('preserves a custom Storage endpoint as the base', () => {
    const storageUrl = 'https://example.invalid/custom-storage'
    const expected = storageUrl + '/object/public/avatars/u/1.png'
    expect(publicObjectUrl({ storageUrl }, 'avatars', 'u/1.png')).toBe(expected)
    expect(new StorageClient(storageUrl).from('avatars').getPublicUrl('u/1.png')).toEqual({
      data: { publicUrl: expected },
    })
  })
})

describe('applyTransformOptsToQuery', () => {
  test('updates the original query, replacing duplicates and preserving unrelated parameters', () => {
    const query = new URLSearchParams('download=&width=10&width=20&cacheNonce=abc')
    expect(
      applyTransformOptsToQuery(query, {
        width: 64,
        height: 32,
        resize: 'cover',
        format: 'origin',
        quality: 70,
      })
    ).toBe(query)
    expect(query.toString()).toBe(
      'download=&width=64&cacheNonce=abc&height=32&resize=cover&format=origin&quality=70'
    )
  })

  test('preserves existing values when options are absent or falsy', () => {
    const query = new URLSearchParams('height=20')
    expect(applyTransformOptsToQuery(query, {})).toBe(query)
    applyTransformOptsToQuery(query, { width: 0, quality: 0 })
    expect(query.toString()).toBe('height=20')
  })
})
