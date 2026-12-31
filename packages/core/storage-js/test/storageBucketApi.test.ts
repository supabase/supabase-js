import {
  StorageClient,
  type AbortIncompleteMultipartUpload,
  type BucketLifecycleConfiguration,
  type LifecycleRule,
  type NoncurrentVersionExpiration,
} from '../src/index'
import { StorageApiError, StorageUnknownError } from '../src/lib/common/errors'

// Create a simple Response implementation for testing
class MockResponse {
  ok: boolean
  status: number
  statusText: string
  private body: string

  constructor(body: string, options: { status: number; statusText: string }) {
    this.body = body
    this.status = options.status
    this.statusText = options.statusText
    this.ok = this.status >= 200 && this.status < 300
  }

  json() {
    return Promise.resolve(JSON.parse(this.body))
  }
}

// Supabase CLI local development defaults
const URL = 'http://127.0.0.1:54321/storage/v1'
const KEY = 'test-api-key'

describe('Bucket API Error Handling', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('URL Construction', () => {
    test.each(['my%20bucket', 'my bucket'])(
      'preserves the existing bucket request URL for %s',
      async (bucket) => {
        const base = 'https://example.invalid/proxy/storage/v1'
        const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ id: bucket })))
        const client = new StorageClient(base, {}, fetchMock)

        const result = await client.getBucket(bucket)

        expect(result.error).toBeNull()
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(fetchMock.mock.calls[0][0]).toBe(`${base}/bucket/${bucket}`)
      }
    )

    const urlTestCases = [
      [
        'https://blah.supabase.co/storage/v1',
        'https://blah.storage.supabase.co/storage/v1',
        'update legacy prod host to new host',
      ],
      [
        'https://blah.supabase.red/storage/v1',
        'https://blah.storage.supabase.red/storage/v1',
        'update legacy staging host to new host',
      ],
      [
        'https://blah.storage.supabase.co/storage/v1',
        'https://blah.storage.supabase.co/storage/v1',
        'accept new host without modification',
      ],
      [
        'https://blah.supabase.co.example.com/storage/v1',
        'https://blah.supabase.co.example.com/storage/v1',
        'not modify non-platform hosts',
      ],
      [
        'http://localhost:1234/storage/v1',
        'http://localhost:1234/storage/v1',
        'support local host with port without modification',
      ],
      ['http://localhost:1234', 'http://localhost:1234', 'support local host only with port'],
    ]

    urlTestCases.forEach(([inputUrl, expectUrl, description]) => {
      it('should ' + description + ' if useNewHostname is true', () => {
        const storage = new StorageClient(inputUrl, { apikey: KEY }, undefined, {
          useNewHostname: true,
        })
        expect(storage['url']).toBe(expectUrl)
      })
      it('should not modify host if useNewHostname is false', () => {
        const storage = new StorageClient(inputUrl, { apikey: KEY }, undefined, {
          useNewHostname: false,
        })
        expect(storage['url']).toBe(inputUrl)
      })
    })
  })

  describe('listBuckets', () => {
    it('handles missing authorization errors if header is not provided', async () => {
      const storage = new StorageClient(URL)
      const { data, error } = await storage.listBuckets()
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      // Supabase CLI returns "Invalid Compact JWS" when no auth header is provided
      expect(error?.message).toBe('Invalid Compact JWS')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().listBuckets()).rejects.toThrow('Invalid Compact JWS')
    })

    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.listBuckets()
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().listBuckets()).rejects.toThrow('Network failure')
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      // Create an error that's not a Response object
      const nonResponseError = new TypeError('Invalid argument')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      // Check that the error is wrapped in a StorageUnknownError
      const { data, error } = await storage.listBuckets()
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Invalid argument')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().listBuckets()).rejects.toThrow('Invalid argument')
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the get method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'get')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.listBuckets()).rejects.toThrow('Unexpected error')

      // Clean up
      mockFn.mockRestore()
    })

    it('constructs query string with limit option', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({ limit: 10 })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?limit=10`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('constructs query string with offset option', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({ offset: 5 })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?offset=5`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('constructs query string with sortColumn option', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({ sortColumn: 'name' })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?sortColumn=name`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('constructs query string with sortOrder option', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({ sortOrder: 'desc' })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?sortOrder=desc`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('constructs query string with search option', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({ search: 'test-bucket' })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?search=test-bucket`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('constructs query string with multiple options', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({
        limit: 20,
        offset: 10,
        sortColumn: 'created_at',
        sortOrder: 'asc',
        search: 'my-bucket',
      })

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket?limit=20&offset=10&search=my-bucket&sortColumn=created_at&sortOrder=asc`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })

    it('handles empty options object', async () => {
      const storage = new StorageClient(URL, { apikey: KEY })
      const mockGet = jest.spyOn(require('../src/lib/common/fetch'), 'get').mockResolvedValue([])

      await storage.listBuckets({})

      expect(mockGet).toHaveBeenCalledWith(
        expect.any(Function),
        `${URL}/bucket`,
        expect.objectContaining({
          headers: expect.any(Object),
        })
      )

      mockGet.mockRestore()
    })
  })

  describe('getBucket', () => {
    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.getBucket('non-existent-bucket')
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().getBucket('non-existent-bucket')).rejects.toThrow(
        'Network failure'
      )
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      const nonResponseError = new TypeError('Invalid bucket format')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.getBucket('test-bucket')
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Invalid bucket format')
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the get method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'get')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error in getBucket')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.getBucket('test-bucket')).rejects.toThrow(
        'Unexpected error in getBucket'
      )

      // Clean up
      mockFn.mockRestore()
    })
  })

  describe('createBucket', () => {
    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.createBucket('new-bucket')
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().createBucket('new-bucket')).rejects.toThrow(
        'Network failure'
      )
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      const nonResponseError = new TypeError('Invalid bucket configuration')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.createBucket('test-bucket')
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Invalid bucket configuration')
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the post method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'post')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error in createBucket')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.createBucket('test-bucket')).rejects.toThrow(
        'Unexpected error in createBucket'
      )

      // Clean up
      mockFn.mockRestore()
    })
  })

  describe('updateBucket', () => {
    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.updateBucket('existing-bucket', { public: true })
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(
        storage.throwOnError().updateBucket('existing-bucket', { public: true })
      ).rejects.toThrow('Network failure')
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      const nonResponseError = new TypeError('Invalid update options')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.updateBucket('test-bucket', { public: true })
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Invalid update options')
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the put method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'put')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error in updateBucket')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.updateBucket('test-bucket', { public: true })).rejects.toThrow(
        'Unexpected error in updateBucket'
      )

      // Clean up
      mockFn.mockRestore()
    })
  })

  describe('emptyBucket', () => {
    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.emptyBucket('existing-bucket')
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().emptyBucket('existing-bucket')).rejects.toThrow(
        'Network failure'
      )
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      const nonResponseError = new TypeError('Operation not supported')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.emptyBucket('test-bucket')
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Operation not supported')
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the post method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'post')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error in emptyBucket')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.emptyBucket('test-bucket')).rejects.toThrow(
        'Unexpected error in emptyBucket'
      )

      // Clean up
      mockFn.mockRestore()
    })
  })

  describe('deleteBucket', () => {
    it('handles network errors', async () => {
      const mockError = new Error('Network failure')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(mockError))
      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.deleteBucket('existing-bucket')
      expect(data).toBeNull()
      expect(error).not.toBeNull()
      expect(error?.message).toBe('Network failure')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().deleteBucket('existing-bucket')).rejects.toThrow(
        'Network failure'
      )
    })

    it('wraps non-Response errors as StorageUnknownError', async () => {
      const nonResponseError = new TypeError('Invalid delete operation')
      global.fetch = jest.fn().mockImplementation(() => Promise.reject(nonResponseError))

      const storage = new StorageClient(URL, { apikey: KEY })

      const { data, error } = await storage.deleteBucket('test-bucket')
      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageUnknownError)
      expect(error?.message).toBe('Invalid delete operation')

      // throws when .throwOnError is enabled
      await expect(storage.throwOnError().deleteBucket('test-bucket')).rejects.toThrow(
        'Invalid delete operation'
      )
    })

    it('throws non-StorageError exceptions', async () => {
      // Create a storage client
      const storage = new StorageClient(URL, { apikey: KEY })

      // Create a spy on the remove method that will throw a non-StorageError
      const mockFn = jest
        .spyOn(require('../src/lib/common/fetch'), 'remove')
        .mockImplementationOnce(() => {
          const error = new Error('Unexpected error in deleteBucket')
          // Ensure it's not recognized as a StorageError
          Object.defineProperty(error, 'name', { value: 'CustomError' })
          throw error
        })

      // The error should be thrown all the way up
      await expect(storage.deleteBucket('test-bucket')).rejects.toThrow(
        'Unexpected error in deleteBucket'
      )

      // Clean up
      mockFn.mockRestore()
    })
  })

  describe('purgeBucketCache', () => {
    const PURGE_URL = 'http://localhost:8000/storage/v1'
    const BUCKET = 'avatars'

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('issues DELETE to /cdn/{bucket} and returns the server message', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.purgeBucketCache(BUCKET)

      expect(error).toBeNull()
      expect(data?.message).toBe('success')
      expect(fetchMock).toHaveBeenCalledWith(
        `${PURGE_URL}/cdn/${BUCKET}`,
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('surfaces server errors via StorageApiError', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            statusCode: '403',
            error: 'Forbidden',
            message: 'Feature not enabled',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.purgeBucketCache(BUCKET)

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageApiError)
      expect(error?.message).toBe('Feature not enabled')
    })

    it('appends transformations query param when transformations option is true', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.purgeBucketCache(BUCKET, { transformations: true })

      expect(error).toBeNull()
      expect(data?.message).toBe('success')
      expect(fetchMock).toHaveBeenCalledWith(
        `${PURGE_URL}/cdn/${BUCKET}?transformations=true`,
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('omits transformations query param when transformations option is not provided', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.purgeBucketCache(BUCKET)

      expect(error).toBeNull()
      expect(data?.message).toBe('success')
      expect(fetchMock).toHaveBeenCalledWith(
        `${PURGE_URL}/cdn/${BUCKET}`,
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('forwards the AbortController signal to fetch', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const controller = new AbortController()
      const { error } = await client.purgeBucketCache(BUCKET, undefined, {
        signal: controller.signal,
      })

      expect(error).toBeNull()
      expect(fetchMock).toHaveBeenCalledWith(
        `${PURGE_URL}/cdn/${BUCKET}`,
        expect.objectContaining({ method: 'DELETE', signal: controller.signal })
      )
    })

    it('percent-encodes URL delimiters in the bucket id', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(PURGE_URL, { apikey: 'service-role-token' })
      const { error } = await client.purgeBucketCache('my?bucket')

      expect(error).toBeNull()
      expect(fetchMock).toHaveBeenCalledWith(
        `${PURGE_URL}/cdn/my%3Fbucket`,
        expect.objectContaining({ method: 'DELETE' })
      )
    })
  })

  describe('bucket lifecycle configuration', () => {
    const LIFECYCLE_URL = 'http://localhost:8000/storage/v1'
    const BUCKET = 'avatars'
    const lifecycleConfiguration = {
      rules: [
        {
          id: 'expire-history',
          status: 'Enabled' as const,
          filter: {},
          noncurrentVersionExpiration: {
            noncurrentDays: 30,
            newerNoncurrentVersions: 2,
          },
        },
      ],
    }

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('gets lifecycle configuration from GET /bucket/{id}/lifecycle', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify(lifecycleConfiguration), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.getBucketLifecycle(BUCKET)

      expect(error).toBeNull()
      expect(data).toEqual(lifecycleConfiguration)
      expect(fetchMock).toHaveBeenCalledWith(
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({ method: 'GET' })
      )
    })

    it('replaces lifecycle configuration via PUT /bucket/{id}/lifecycle', async () => {
      const expectedBody = JSON.stringify(lifecycleConfiguration)
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(expectedBody, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.updateBucketLifecycle(BUCKET, lifecycleConfiguration)

      expect(error).toBeNull()
      expect(data).toEqual(lifecycleConfiguration)
      expect(fetchMock).toHaveBeenCalledWith(
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({
          method: 'PUT',
          body: expectedBody,
        })
      )
    })

    it('deletes lifecycle configuration via DELETE /bucket/{id}/lifecycle', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Successfully deleted' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.deleteBucketLifecycle(BUCKET)

      expect(error).toBeNull()
      expect(data).toEqual({ message: 'Successfully deleted' })
      expect(fetchMock).toHaveBeenCalledWith(
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('surfaces NoSuchLifecycleConfiguration as StorageApiError', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            statusCode: '400',
            error: 'NoSuchLifecycleConfiguration',
            message: 'The lifecycle configuration does not exist',
            code: 'NoSuchLifecycleConfiguration',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.getBucketLifecycle(BUCKET)

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageApiError)
      expect(error?.message).toBe('The lifecycle configuration does not exist')
    })

    it('percent-encodes URL delimiters in the bucket id', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(JSON.stringify(lifecycleConfiguration), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { error } = await client.getBucketLifecycle('my?bucket')

      expect(error).toBeNull()
      expect(fetchMock).toHaveBeenCalledWith(
        `${LIFECYCLE_URL}/bucket/my%3Fbucket/lifecycle`,
        expect.objectContaining({ method: 'GET' })
      )
    })

    it('supports abortIncompleteMultipartUpload-only rules on PUT and GET', async () => {
      const multipartAction: AbortIncompleteMultipartUpload = { daysAfterInitiation: 7 }
      const requestConfig: BucketLifecycleConfiguration = {
        rules: [
          {
            status: 'Enabled',
            filter: {},
            abortIncompleteMultipartUpload: multipartAction,
          },
        ],
      }
      const responseConfig: BucketLifecycleConfiguration = {
        rules: [
          {
            id: 'generated-rule-id',
            status: 'Enabled',
            filter: {},
            abortIncompleteMultipartUpload: multipartAction,
          },
        ],
      }

      const expectedRequestBody = JSON.stringify(requestConfig)
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(responseConfig), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(responseConfig), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const putResult = await client.updateBucketLifecycle(BUCKET, requestConfig)

      expect(putResult.error).toBeNull()
      expect(putResult.data).toEqual(responseConfig)
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({
          method: 'PUT',
          body: expectedRequestBody,
        })
      )

      const getResult = await client.getBucketLifecycle(BUCKET)

      expect(getResult.error).toBeNull()
      expect(getResult.data).toEqual(responseConfig)
      expect(getResult.data?.rules[0].abortIncompleteMultipartUpload).toEqual({
        daysAfterInitiation: 7,
      })
      expect(getResult.data?.rules[0].noncurrentVersionExpiration).toBeUndefined()
    })

    it('supports combined rules with both noncurrentVersionExpiration and abortIncompleteMultipartUpload', async () => {
      const noncurrentAction: NoncurrentVersionExpiration = {
        noncurrentDays: 30,
        newerNoncurrentVersions: 2,
      }
      const multipartAction: AbortIncompleteMultipartUpload = {
        daysAfterInitiation: 7,
      }
      const combinedConfiguration: BucketLifecycleConfiguration = {
        rules: [
          {
            id: 'combined-rule',
            status: 'Enabled',
            filter: {},
            noncurrentVersionExpiration: noncurrentAction,
            abortIncompleteMultipartUpload: multipartAction,
          },
          {
            id: 'disabled-multipart-only',
            status: 'Disabled',
            filter: {},
            abortIncompleteMultipartUpload: { daysAfterInitiation: 14 },
          },
        ],
      }

      const expectedBody = JSON.stringify(combinedConfiguration)
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(
          new Response(expectedBody, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(expectedBody, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const putResult = await client.updateBucketLifecycle(BUCKET, combinedConfiguration)

      expect(putResult.error).toBeNull()
      expect(putResult.data).toEqual(combinedConfiguration)
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({
          method: 'PUT',
          body: expectedBody,
        })
      )

      const getResult = await client.getBucketLifecycle(BUCKET)

      expect(getResult.error).toBeNull()
      expect(getResult.data).toEqual(combinedConfiguration)
    })

    it('passes payload through and surfaces service validation errors as StorageApiError', async () => {
      const invalidConfiguration: BucketLifecycleConfiguration = {
        rules: [
          {
            id: 'invalid-days',
            status: 'Enabled',
            filter: {},
            abortIncompleteMultipartUpload: { daysAfterInitiation: 0 },
          },
        ],
      }
      const expectedBody = JSON.stringify(invalidConfiguration)
      const fetchMock = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            statusCode: '400',
            error: 'InvalidParameter',
            message: 'daysAfterInitiation must be between 1 and 2147483647',
            code: 'InvalidParameter',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
      )
      global.fetch = fetchMock

      const client = new StorageClient(LIFECYCLE_URL, { apikey: 'service-role-token' })
      const { data, error } = await client.updateBucketLifecycle(BUCKET, invalidConfiguration)

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(StorageApiError)
      expect(error?.message).toBe('daysAfterInitiation must be between 1 and 2147483647')
      expect((error as StorageApiError).code).toBe('InvalidParameter')
      expect(fetchMock).toHaveBeenCalledWith(
        `${LIFECYCLE_URL}/bucket/${BUCKET}/lifecycle`,
        expect.objectContaining({
          method: 'PUT',
          body: expectedBody,
        })
      )
    })

    it('supports extensible LifecycleRule interface typing', () => {
      interface NamedLifecycleRule extends LifecycleRule {
        label: string
      }

      const noncurrentOnly: LifecycleRule = {
        status: 'Enabled',
        filter: {},
        noncurrentVersionExpiration: { noncurrentDays: 30 },
      }
      const multipartOnly: LifecycleRule = {
        status: 'Enabled',
        filter: {},
        abortIncompleteMultipartUpload: { daysAfterInitiation: 7 },
      }
      const bothActions: NamedLifecycleRule = {
        label: 'combined',
        id: 'both',
        status: 'Disabled',
        filter: {},
        noncurrentVersionExpiration: { noncurrentDays: 30, newerNoncurrentVersions: 2 },
        abortIncompleteMultipartUpload: { daysAfterInitiation: 7 },
      }

      const summarizeRule = (rule: LifecycleRule): { noncurrent?: number; multipart?: number } => ({
        ...(rule.noncurrentVersionExpiration
          ? { noncurrent: rule.noncurrentVersionExpiration.noncurrentDays }
          : {}),
        ...(rule.abortIncompleteMultipartUpload
          ? { multipart: rule.abortIncompleteMultipartUpload.daysAfterInitiation }
          : {}),
      })

      expect(summarizeRule(noncurrentOnly)).toEqual({ noncurrent: 30 })
      expect(summarizeRule(multipartOnly)).toEqual({ multipart: 7 })
      expect(summarizeRule(bothActions)).toEqual({ noncurrent: 30, multipart: 7 })
    })
  })
})
