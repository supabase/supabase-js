import {
  parseTraceParent,
  shouldPropagateToTarget,
  getDefaultPropagationTargets,
  type TraceContext,
  type TracePropagationTarget,
} from '@supabase/tracing'
import { isCloudflareWorkers } from './constants'
import { getTraceContextExtractor } from './tracingRegistry'
import type { TracePropagationOptions } from './types'

type Fetch = typeof fetch

export const resolveFetch = (customFetch?: Fetch): Fetch => {
  const baseFetch: Fetch = customFetch ?? ((...args) => fetch(...args))
  if (!isCloudflareWorkers()) {
    return (...args) => baseFetch(...args)
  }
  return (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    if (!headers.has('Accept-Encoding')) {
      headers.set('Accept-Encoding', 'gzip')
    }
    return baseFetch(input, { ...init, headers })
  }
}

export const resolveHeadersConstructor = () => {
  return Headers
}

/**
 * New-format Supabase API keys (`sb_publishable_…` / `sb_secret_…`) are not JWTs and
 * must never be sent as a Bearer token — they belong only in the `apikey` header.
 * All other keys (legacy JWT keys, `sb_temp_…` temporary keys, unrecognized `sb_`
 * subtypes) keep the Bearer fallback.
 */
const isNewApiKey = (key: string): boolean =>
  key.startsWith('sb_publishable_') || key.startsWith('sb_secret_')

const TEMP_KEY_PREFIX = 'sb_temp_'

const warnedKeySubtypes = new Set<string>()

/**
 * Warn (once per subtype) when an `sb_` key isn't a subtype this SDK version recognizes.
 * Never throws — the server, not the SDK, decides key validity. The key value is never
 * included in the message.
 */
export const checkApiKeyFormat = (key: string): void => {
  if (!key.startsWith('sb_') || isNewApiKey(key) || key.startsWith(TEMP_KEY_PREFIX)) {
    return
  }
  const subtype = key.match(/^sb_[a-zA-Z0-9]+_/)?.[0] ?? 'unknown'
  if (warnedKeySubtypes.has(subtype)) {
    return
  }
  warnedKeySubtypes.add(subtype)
  console.warn(
    '@supabase/supabase-js: Unrecognized Supabase API key format. The client will proceed ' +
      'and send this key as-is; if you see authentication errors you may need to upgrade ' +
      '@supabase/supabase-js to a version that recognizes this key type.'
  )
}

function createProjectApiMatcher(supabaseUrl: string): (input: RequestInfo | URL) => boolean {
  let projectOrigin: string | null = null
  let projectBasePath = ''
  try {
    const parsed = new URL(supabaseUrl)
    projectOrigin = parsed.origin
    const trimmed = parsed.pathname.replace(/\/+$/, '')
    projectBasePath = trimmed === '/' ? '' : trimmed
  } catch {
    projectOrigin = null
  }

  return (input: RequestInfo | URL): boolean => {
    if (!projectOrigin) {
      return false
    }
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof Request !== 'undefined' && input instanceof Request
            ? input.url
            : ''
    if (!rawUrl) {
      return false
    }
    try {
      const parsed = new URL(rawUrl, projectOrigin)
      if (parsed.origin !== projectOrigin) {
        return false
      }
      if (!projectBasePath) {
        return true
      }
      return (
        parsed.pathname === projectBasePath || parsed.pathname.startsWith(`${projectBasePath}/`)
      )
    } catch {
      return false
    }
  }
}

function isReplayableBody(body: BodyInit | null | undefined): boolean {
  if (body === null || body === undefined || typeof body === 'string') {
    return true
  }
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return true
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return true
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return true
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    try {
      for (const value of body.values()) {
        if (typeof value === 'string') {
          continue
        }
        if (typeof Blob !== 'undefined' && value instanceof Blob) {
          continue
        }
        return false
      }
      return true
    } catch {
      return false
    }
  }
  return false
}

function isReplayableRequestBody(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (init && 'body' in init && init.body !== undefined && init.body !== null) {
    return isReplayableBody(init.body)
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return input.body === null
  }
  return true
}

function cloneReplayableBody(body: BodyInit | null | undefined): BodyInit | null | undefined {
  if (body === null || body === undefined || typeof body === 'string') {
    return body
  }
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return new URLSearchParams(body.toString())
  }
  if (body instanceof ArrayBuffer) {
    return body.slice(0)
  }
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return body
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const copy = new FormData()
    for (const [key, value] of body.entries()) {
      if (typeof value === 'string') {
        copy.append(key, value)
      } else if (typeof File !== 'undefined' && value instanceof File) {
        copy.append(key, value, value.name)
      } else {
        copy.append(key, value)
      }
    }
    return copy
  }
  return body
}

function getJwtPrincipal(token: string | null): { sub: string; iss: string | null } | null {
  if (!token) {
    return null
  }
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) {
    return null
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const json =
      typeof atob === 'function'
        ? new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)))
        : Buffer.from(padded, 'base64').toString('utf8')
    const payload = JSON.parse(json) as { sub?: unknown; iss?: unknown }
    if (typeof payload?.sub !== 'string' || payload.sub.length === 0) {
      return null
    }
    const iss = typeof payload.iss === 'string' && payload.iss.length > 0 ? payload.iss : null
    return { sub: payload.sub, iss }
  } catch {
    return null
  }
}

export function isSameTokenPrincipal(
  failedToken: string | null,
  refreshedToken: string | null,
  anonKey?: string
): boolean {
  if (!failedToken || !refreshedToken || (anonKey && failedToken === anonKey)) {
    return false
  }
  const failedPrincipal = getJwtPrincipal(failedToken)
  if (failedPrincipal !== null) {
    const refreshedPrincipal = getJwtPrincipal(refreshedToken)
    return (
      refreshedPrincipal !== null &&
      refreshedPrincipal.sub === failedPrincipal.sub &&
      refreshedPrincipal.iss === failedPrincipal.iss
    )
  }
  return true
}

function createAbortError(signal: AbortSignal): Error {
  if ('reason' in signal && signal.reason instanceof Error) {
    return signal.reason
  }
  if ('reason' in signal && signal.reason !== undefined) {
    return Object.assign(new Error(String(signal.reason)), { name: 'AbortError' })
  }
  return Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
}

function awaitWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export interface FetchWithAuthOptions {
  omitApiKeyAsBearer?: boolean
  retryOnUnauthorized?: boolean
  refreshAccessToken?: (failedToken: string | null) => Promise<string | null>
}

export const fetchWithAuth = (
  supabaseKey: string,
  supabaseUrl: string,
  getAccessToken: () => Promise<string | null>,
  customFetch?: Fetch,
  tracePropagationOptions?: TracePropagationOptions,
  options?: FetchWithAuthOptions
): Fetch => {
  const fetch = resolveFetch(customFetch)
  const HeadersConstructor = resolveHeadersConstructor()

  // Pre-compute trace propagation state once. When disabled, the per-request
  // path skips all tracing work with a single truthy check.
  const traceEnabled = tracePropagationOptions?.enabled === true
  const respectSampling = tracePropagationOptions?.respectSamplingDecision !== false
  const traceTargets: TracePropagationTarget[] | null = traceEnabled
    ? getDefaultPropagationTargets(supabaseUrl)
    : null

  // Whether the API key may be used as the `Authorization` Bearer fallback when there is no
  // session token. Disabled for Edge Functions with a new-format key (see `isNewApiKey`).
  // Static per instance, so it is computed once here rather than on every request.
  const allowKeyAsBearer = !(options?.omitApiKeyAsBearer && isNewApiKey(supabaseKey))
  const retryOnUnauthorized = options?.retryOnUnauthorized === true
  const refreshAccessToken = options?.refreshAccessToken
  const isProjectApiUrl = retryOnUnauthorized ? createProjectApiMatcher(supabaseUrl) : null

  return async (input, init) => {
    const requestInput =
      typeof URL !== 'undefined' && input instanceof URL ? new URL(input.href) : input
    const realToken = await getAccessToken()
    const headers = new HeadersConstructor(init?.headers)

    if (!headers.has('apikey')) {
      headers.set('apikey', supabaseKey)
    }

    const hasCallerAuthorization =
      headers.has('Authorization') ||
      (typeof Request !== 'undefined' &&
        requestInput instanceof Request &&
        requestInput.headers.has('Authorization'))

    if (
      typeof Request !== 'undefined' &&
      requestInput instanceof Request &&
      !headers.has('Authorization') &&
      requestInput.headers.has('Authorization')
    ) {
      headers.set('Authorization', requestInput.headers.get('Authorization') as string)
    }

    let sentBearer: string | null = null
    if (!hasCallerAuthorization) {
      const bearer = realToken ?? (allowKeyAsBearer ? supabaseKey : null)
      if (bearer) {
        sentBearer = bearer
        headers.set('Authorization', `Bearer ${bearer}`)
      }
    }

    if (traceTargets) {
      const traceHeaders = getTraceHeaders(requestInput, traceTargets, respectSampling)

      if (traceHeaders) {
        if (traceHeaders.traceparent && !headers.has('traceparent')) {
          headers.set('traceparent', traceHeaders.traceparent)
        }
        if (traceHeaders.tracestate && !headers.has('tracestate')) {
          headers.set('tracestate', traceHeaders.tracestate)
        }
        if (traceHeaders.baggage && !headers.has('baggage')) {
          headers.set('baggage', traceHeaders.baggage)
        }
      }
    }

    const initSignal = init?.signal
    const requestSignal =
      initSignal === null
        ? undefined
        : initSignal !== undefined
          ? initSignal
          : typeof Request !== 'undefined' && requestInput instanceof Request
            ? requestInput.signal
            : undefined
    const canRetry =
      retryOnUnauthorized &&
      Boolean(refreshAccessToken) &&
      !hasCallerAuthorization &&
      isProjectApiUrl?.(requestInput) &&
      isReplayableRequestBody(requestInput, init)

    const requestInit: RequestInit =
      canRetry && init && 'body' in init && init.body !== undefined && init.body !== null
        ? { ...init, body: cloneReplayableBody(init.body), headers }
        : { ...init, headers }

    const response = await fetch(requestInput, requestInit)

    if (canRetry && refreshAccessToken && response.status === 401 && !requestSignal?.aborted) {
      let refreshedToken: string | null
      try {
        refreshedToken = await awaitWithAbortSignal(refreshAccessToken(sentBearer), requestSignal)
      } catch (error) {
        void response.body?.cancel?.().catch(() => {})
        throw error
      }
      if (
        refreshedToken &&
        refreshedToken !== sentBearer &&
        isSameTokenPrincipal(sentBearer, refreshedToken, supabaseKey) &&
        !requestSignal?.aborted
      ) {
        void response.body?.cancel?.().catch(() => {})
        const retryHeaders = new HeadersConstructor(headers)
        retryHeaders.set('Authorization', `Bearer ${refreshedToken}`)
        return fetch(requestInput, { ...requestInit, headers: retryHeaders })
      }
    }

    return response
  }
}

let warnedMissingTracingRuntime = false
let warnedNonW3CPropagator = false

/**
 * For tests only. Resets the one-time missing-tracing-runtime warning.
 *
 * @internal
 */
export function _resetTracingRuntimeWarning(): void {
  warnedMissingTracingRuntime = false
}

/**
 * For tests only. Resets the one-time non-W3C-propagator warning.
 *
 * @internal
 */
export function _resetNonW3CPropagatorWarning(): void {
  warnedNonW3CPropagator = false
}

function getTraceHeaders(
  input: RequestInfo | URL,
  targets: TracePropagationTarget[],
  respectSampling: boolean
): TraceContext | null {
  // Read the registry before the target check so the warning fires on the
  // first request with tracing enabled, not only on Supabase-target ones.
  // Reading per request (one globalThis property access) deliberately
  // supports late registration: with ESM evaluation order, `createClient`
  // can run in a module evaluated before the application entry point's
  // `import '@supabase/supabase-js/tracing'`.
  const extractTraceContext = getTraceContextExtractor()

  if (!extractTraceContext) {
    if (!warnedMissingTracingRuntime) {
      warnedMissingTracingRuntime = true
      console.warn(
        '@supabase/supabase-js: tracePropagation is enabled but the tracing runtime is not loaded, ' +
          "so trace headers will not be attached. Add `import '@supabase/supabase-js/tracing'` at " +
          'your application entry point (requires the OpenTelemetry API package to be installed). ' +
          'The CDN/UMD build does not support trace propagation.'
      )
    }
    return null
  }

  const targetUrl: string | URL =
    typeof input === 'string' ? input : input instanceof URL ? input : input.url

  if (!shouldPropagateToTarget(targetUrl, targets)) {
    return null
  }

  const traceContext = extractTraceContext()

  if (!traceContext || !traceContext.traceparent) {
    // An active propagator that writes vendor headers but no W3C
    // `traceparent` (e.g. Sentry without `propagateTraceparent: true`) is
    // otherwise indistinguishable from "no active trace" — warn once so the
    // user learns why no trace headers are attached. An empty carrier means
    // no active trace: normal, stay silent.
    if (traceContext?.carrierKeys?.length && !warnedNonW3CPropagator) {
      warnedNonW3CPropagator = true
      const sentryHint = traceContext.carrierKeys.includes('sentry-trace')
        ? ' Sentry detected: set `propagateTraceparent: true` in Sentry.init() to emit it.'
        : ' Configure your tracing SDK to emit W3C trace context on outgoing requests.'
      console.warn(
        '@supabase/supabase-js: tracePropagation is enabled and a tracing SDK is active, but its ' +
          `propagator wrote [${traceContext.carrierKeys.join(', ')}] and no W3C traceparent header, ` +
          'so trace headers will not be attached.' +
          sentryHint
      )
    }
    return null
  }

  if (respectSampling) {
    const parsed = parseTraceParent(traceContext.traceparent)
    if (parsed && !parsed.isSampled) {
      // Unsampled traces still carry `traceparent` so Supabase logs get a
      // trace_id to correlate on; the flag stays `00`, so downstream tracing
      // never records it as sampled. `tracestate` and `baggage` (the
      // vendor/application data channels) are withheld on these requests.
      return { traceparent: traceContext.traceparent }
    }
  }

  return traceContext
}
