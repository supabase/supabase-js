import StorageFileApi from '../src/packages/StorageFileApi'

describe('StorageFileApi.toBase64()', () => {
  const api = new StorageFileApi('https://example.supabase.co/storage/v1', {}, 'test-bucket')

  it('encodes ASCII strings identically to Buffer UTF-8 base64', () => {
    expect(api.toBase64('')).toBe('')
    expect(api.toBase64('hello world')).toBe(Buffer.from('hello world', 'utf-8').toString('base64'))
    expect(api.toBase64('{"key":"value"}')).toBe(
      Buffer.from('{"key":"value"}', 'utf-8').toString('base64')
    )
  })

  it('encodes non-ASCII UTF-8 strings (accents, CJK, emoji) without throwing', () => {
    const samples = [
      'café',
      'こんにちは',
      '🚀✨',
      JSON.stringify({ author: 'José García', tag: '日本語' }),
    ]
    for (const sample of samples) {
      expect(api.toBase64(sample)).toBe(Buffer.from(sample, 'utf-8').toString('base64'))
    }
  })

  it('handles large strings without stack overflow', () => {
    const large = 'é'.repeat(50_000)
    expect(api.toBase64(large)).toBe(Buffer.from(large, 'utf-8').toString('base64'))
  })
})
