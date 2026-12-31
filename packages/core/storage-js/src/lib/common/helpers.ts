type Fetch = typeof fetch

/**
 * Resolves the fetch implementation to use
 * Uses custom fetch if provided, otherwise uses native fetch
 *
 * @param customFetch - Optional custom fetch implementation
 * @returns Resolved fetch function
 */
export const resolveFetch = (customFetch?: Fetch): Fetch => {
  if (customFetch) {
    return (...args) => customFetch(...args)
  }
  return (...args) => fetch(...args)
}

/**
 * Resolves the Response constructor to use
 * Returns native Response constructor
 *
 * @returns Response constructor
 */
export const resolveResponse = (): typeof Response => {
  return Response
}

/**
 * Determine if input is a plain object
 * An object is plain if it's created by either {}, new Object(), or Object.create(null)
 *
 * @param value - Value to check
 * @returns True if value is a plain object
 * @source https://github.com/sindresorhus/is-plain-obj
 */
export const isPlainObject = (value: object): boolean => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const prototype = Object.getPrototypeOf(value)
  return (
    (prototype === null ||
      prototype === Object.prototype ||
      Object.getPrototypeOf(prototype) === null) &&
    !(Symbol.toStringTag in value) &&
    !(Symbol.iterator in value)
  )
}

/**
 * Recursively converts object keys from snake_case to camelCase
 * Used for normalizing API responses
 *
 * @param item - Object to convert
 * @returns Converted object with camelCase keys
 */
export const recursiveToCamel = (item: Record<string, any>): unknown => {
  if (Array.isArray(item)) {
    return item.map((el) => recursiveToCamel(el))
  } else if (typeof item === 'function' || item !== Object(item)) {
    return item
  }

  const result: Record<string, any> = {}
  Object.entries(item).forEach(([key, value]) => {
    const newKey = key.replace(/([-_][a-z])/gi, (c) => c.toUpperCase().replace(/[-_]/g, ''))
    result[newKey] = recursiveToCamel(value)
  })

  return result
}

/**
 * Validates if a given bucket name is valid according to Supabase Storage API rules
 * Mirrors backend validation from: storage/src/storage/limits.ts:isValidBucketName()
 *
 * Rules:
 * - Length: 1-100 characters
 * - Allowed characters: alphanumeric (a-z, A-Z, 0-9), underscore (_), and safe special characters
 * - Safe special characters: ! - . * ' ( ) space & $ @ = ; : + , ?
 * - Forbidden: path separators (/, \), path traversal (..), leading/trailing whitespace
 *
 * AWS S3 Reference: https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-keys.html
 *
 * @param bucketName - The bucket name to validate
 * @returns true if valid, false otherwise
 */
export const isValidBucketName = (bucketName: string): boolean => {
  if (!bucketName || typeof bucketName !== 'string') {
    return false
  }

  // Check length constraints (1-100 characters)
  if (bucketName.length === 0 || bucketName.length > 100) {
    return false
  }

  // Check for leading/trailing whitespace
  if (bucketName.trim() !== bucketName) {
    return false
  }

  // Explicitly reject path separators (security)
  // Note: Consecutive periods (..) are allowed by backend - the AWS restriction
  // on relative paths applies to object keys, not bucket names
  if (bucketName.includes('/') || bucketName.includes('\\')) {
    return false
  }

  // Validate against allowed character set
  // Pattern matches backend regex: /^(\w|!|-|\.|\*|'|\(|\)| |&|\$|@|=|;|:|\+|,|\?)*$/
  // This explicitly excludes path separators (/, \) and other problematic characters
  const bucketNameRegex = /^[\w!.\*'() &$@=;:+,?-]+$/
  return bucketNameRegex.test(bucketName)
}

/**
 * Normalizes a number array to float32 format
 * Ensures all vector values are valid 32-bit floats
 *
 * @param values - Array of numbers to normalize
 * @returns Normalized float32 array
 */
export const normalizeToFloat32 = (values: number[]): number[] => {
  // Use Float32Array to ensure proper precision
  return Array.from(new Float32Array(values))
}

/**
 * Validates vector dimensions match expected dimension
 * Throws error if dimensions don't match
 *
 * @param vector - Vector data to validate
 * @param expectedDimension - Expected vector dimension
 * @throws Error if dimensions don't match
 */
export const validateVectorDimension = (
  vector: { float32: number[] },
  expectedDimension?: number
): void => {
  if (expectedDimension !== undefined && vector.float32.length !== expectedDimension) {
    throw new Error(
      `Vector dimension mismatch: expected ${expectedDimension}, got ${vector.float32.length}`
    )
  }
}

/**
 * Percent-encodes each segment of a storage path so URL delimiters within a
 * key (e.g. `?`, `#`) can't be interpreted as a querystring/fragment start.
 *
 * Splits on `/` so real path separators stay literal — the storage server
 * routes on them and decodes each segment back to the original key.
 *
 * @param path - A bucket id or `bucketId/objectKey` path
 * @returns The path with each `/`-delimited segment percent-encoded
 */
export const encodeStoragePath = (path: string): string =>
  path.split('/').map(encodeURIComponent).join('/')

/**
 * Encodes a path for `POST /object/sign`. That route signs the path after
 * `decodeURI`, while the redemption route compares it fully decoded, so a
 * percent-encoded `&`, `+`, `=` or `@` makes the signature mismatch. Only the
 * characters that cannot travel raw (`?`, `#`) are escaped beyond `encodeURI`.
 *
 * @param path - A `bucketId/objectKey` path
 * @returns The path encoded so signing and redemption read the same key
 */
export const encodeSignPath = (path: string): string =>
  encodeURI(path).replace(/[?#]/g, encodeURIComponent)

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Re-encodes the path of a signed URL returned by the storage server so each
 * segment is percent-encoded exactly once.
 *
 * The server echoes the object path still encoded on some routes
 * (`/object/sign`) and decoded on others (`/object/upload/sign`), and a key may
 * itself contain `?`, so the query is split off at the last `?token=`.
 *
 * @param signedPath - A path such as `/object/sign/bucket/key?token=...`
 * @returns The same path with every segment encoded once
 */
export const normalizeSignedPath = (signedPath: string): string => {
  const queryStart = signedPath.lastIndexOf('?token=')
  const path = queryStart === -1 ? signedPath : signedPath.slice(0, queryStart)
  const query = queryStart === -1 ? '' : signedPath.slice(queryStart)

  return (
    path
      .split('/')
      .map((segment) => encodeURIComponent(decodeSegment(segment)))
      .join('/') + query
  )
}
