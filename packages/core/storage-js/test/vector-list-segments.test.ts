import { StorageClient } from '../src/index'

describe('VectorDataApi.listVectors() segment validation', () => {
  const makeIndex = () => {
    const fetch = jest.fn(async () => {
      return new Response(JSON.stringify({ vectors: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const client = new StorageClient(
      'http://localhost/storage/v1',
      {},
      fetch as unknown as typeof globalThis.fetch
    )
    return { index: client.vectors.from('bucket').index('idx'), fetch }
  }

  test.each([NaN, Infinity, 2.5, 0, 17])(
    'rejects segmentCount %s without calling fetch',
    async (segmentCount) => {
      const { index, fetch } = makeIndex()
      await expect(index.listVectors({ segmentCount })).rejects.toThrow(
        'segmentCount must be between 1 and 16'
      )
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  test.each([NaN, Infinity, 1.5, -1, 4])(
    'rejects segmentIndex %s for segmentCount 4 without calling fetch',
    async (segmentIndex) => {
      const { index, fetch } = makeIndex()
      await expect(index.listVectors({ segmentCount: 4, segmentIndex })).rejects.toThrow(
        'segmentIndex must be between 0 and 3'
      )
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  test.each([NaN, 0.5, -1])(
    'rejects segmentIndex %s even without segmentCount',
    async (segmentIndex) => {
      const { index, fetch } = makeIndex()
      await expect(index.listVectors({ segmentIndex })).rejects.toThrow(
        'segmentIndex must be a non-negative integer'
      )
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  test('accepts a valid segment configuration', async () => {
    const { index, fetch } = makeIndex()
    const { data, error } = await index.listVectors({ segmentCount: 4, segmentIndex: 2 })
    expect(error).toBeNull()
    expect(data).toEqual({ vectors: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
