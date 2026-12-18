import type { TransformOptions } from '../types'

/**
 * Options for constructing a public object URL.
 */
export interface PublicObjectUrlOptions {
  /** Download the object, optionally with the given filename. */
  download?: string | boolean
  /** Transform the image before serving it. */
  transform?: TransformOptions
  /** Append a cache nonce to invalidate the cache. */
  cacheNonce?: string
  /** Serve a specific version of the object. */
  versionId?: string
}

/**
 * Set image transformation parameters on a query.
 *
 * @param query - The query to update in place.
 * @param transform - Image transformation options.
 * @returns The updated query.
 *
 * @example
 * ```typescript
 * const query = applyTransformOptsToQuery(new URLSearchParams(), { width: 64 })
 * query.toString() // 'width=64'
 * ```
 */
export function applyTransformOptsToQuery(
  query: URLSearchParams,
  transform: TransformOptions
): URLSearchParams {
  if (transform.width) query.set('width', transform.width.toString())
  if (transform.height) query.set('height', transform.height.toString())
  if (transform.resize) query.set('resize', transform.resize)
  if (transform.format) query.set('format', transform.format)
  if (transform.quality) query.set('quality', transform.quality.toString())

  return query
}

/**
 * Build a public object URL without creating a Storage client.
 *
 * @param projectUrl - The Supabase project URL, or an explicit Storage API base URL.
 * @param bucket - The public bucket name.
 * @param path - The object path within the bucket.
 * @param options - Download, transformation, cache, and version options.
 * @returns The public object URL.
 *
 * @example
 * ```typescript
 * const url = publicObjectUrl('https://xyzcompany.supabase.co', 'avatars', 'u/1.png', {
 *   transform: { width: 64, quality: 70 },
 * })
 * ```
 */
export function publicObjectUrl(
  projectUrl: string | { storageUrl: string },
  bucket: string,
  path: string,
  options?: PublicObjectUrlOptions
): string {
  const storageUrl =
    typeof projectUrl === 'string'
      ? projectUrl.replace(/\/+$/, '') + '/storage/v1'
      : projectUrl.storageUrl
  const objectPath = `${bucket}/${path.replace(/^\/+/, '')}`
  const query = new URLSearchParams()
  if (options?.download) query.set('download', options.download === true ? '' : options.download)
  if (options?.transform) applyTransformOptsToQuery(query, options.transform)
  if (options?.cacheNonce != null) query.set('cacheNonce', String(options.cacheNonce))
  if (options?.versionId != null) query.set('versionId', String(options.versionId))
  const queryString = query.toString()

  const wantsTransformation =
    typeof options?.transform === 'object' &&
    options.transform !== null &&
    Object.keys(options.transform).length > 0
  const renderPath = wantsTransformation ? 'render/image' : 'object'

  return (
    encodeURI(`${storageUrl}/${renderPath}/public/${objectPath}`) +
    (queryString ? `?${queryString}` : '')
  )
}
