import { GoTrueClientOptions } from '@supabase/auth-js'
import { RealtimeClientOptions } from '@supabase/realtime-js'
import { PostgrestError } from '@supabase/postgrest-js'
import type { StorageClientOptions } from '@supabase/storage-js'
import type {
  GenericSchema,
  GenericRelationship,
  GenericTable,
  GenericUpdatableView,
  GenericNonUpdatableView,
  GenericView,
  GenericFunction,
} from './rest/types/common/common'
export type {
  GenericSchema,
  GenericRelationship,
  GenericTable,
  GenericUpdatableView,
  GenericNonUpdatableView,
  GenericView,
  GenericFunction,
}

export interface SupabaseAuthClientOptions extends GoTrueClientOptions {}

export type Fetch = typeof fetch

/**
 * Configuration options for trace context propagation.
 *
 * Enables distributed tracing across Supabase services using W3C Trace Context
 * and OpenTelemetry standards. When enabled, the SDK automatically attaches
 * trace context headers (`traceparent`, `tracestate`, `baggage`) to outgoing
 * requests to Supabase domains. The resulting `trace_id` appears in API
 * Gateway and Edge Function logs, so logs forwarded through Log Drains can
 * be correlated back to the originating client-side span.
 *
 * Requires two opt-in steps: install `@opentelemetry/api` in the consuming
 * application, and load the tracing runtime with
 * `import '@supabase/supabase-js/tracing'` at the application entry point.
 * If the runtime is not loaded, the SDK logs a one-time warning and sends
 * requests without trace headers; if there is no active context at request
 * time, propagation silently no-ops. Not available via the CDN/UMD build.
 *
 * @example Enable with defaults
 * ```ts
 * import '@supabase/supabase-js/tracing'
 *
 * const supabase = createClient(url, key, {
 *   tracePropagation: { enabled: true },
 * })
 * ```
 *
 * @see https://www.w3.org/TR/trace-context/
 * @see https://opentelemetry.io/docs/concepts/context-propagation/
 * @see https://supabase.com/docs/guides/telemetry/client-side-tracing
 */
export interface TracePropagationOptions {
  /**
   * Enable trace propagation. Disabled by default.
   *
   * When enabled, automatically detects and propagates active trace context
   * from the OpenTelemetry API to outgoing Supabase requests. Trace context
   * is only propagated to Supabase domains (`*.supabase.co`, `*.supabase.in`,
   * `localhost`) for security — third-party hosts never receive trace headers.
   *
   * @default false
   *
   * @example
   * ```ts
   * import '@supabase/supabase-js/tracing'
   *
   * const supabase = createClient(url, key, {
   *   tracePropagation: { enabled: true },
   * })
   * ```
   */
  enabled?: boolean

  /**
   * Respect upstream sampling decisions.
   *
   * When true (the default), requests whose upstream trace is not sampled
   * (sampled flag = `0` in the `traceparent` header) carry only the
   * `traceparent` header — the sampled flag is preserved, so downstream
   * tracing never records them, while Supabase logs still get a `trace_id`
   * to correlate on. The `tracestate` and `baggage` headers are withheld on
   * these requests.
   *
   * Set to `false` to always propagate the full trace context
   * (`traceparent`, `tracestate`, `baggage`) regardless of the sampling
   * decision.
   *
   * @default true
   *
   * @example Always propagate the full context, ignore sampling
   * ```ts
   * import '@supabase/supabase-js/tracing'
   *
   * const supabase = createClient(url, key, {
   *   tracePropagation: { enabled: true, respectSamplingDecision: false },
   * })
   * ```
   */
  respectSamplingDecision?: boolean
}

export type SupabaseClientOptions<SchemaName> = {
  /**
   * The Postgres schema which your tables belong to. Must be on the list of exposed schemas in Supabase. Defaults to `public`.
   *
   * With generated `Database` types, this type-checks against schemas other than `public` only when the schema name is also passed as the second generic to `createClient`, e.g. `createClient<Database, 'myschema'>(url, key, { db: { schema: 'myschema' } })`. `supabase.schema('myschema').from(...)` infers its schema per call and needs no second generic.
   */
  db?: {
    schema?: SchemaName
    /**
     * Optional timeout in milliseconds for PostgREST requests.
     * When set, requests will automatically abort after this duration to prevent indefinite hangs.
     *
     * @example With timeout
     * ```ts
     * const supabase = createClient(url, key, {
     *   db: { timeout: 30000 } // 30 second timeout
     * })
     * ```
     */
    timeout?: number
    /**
     * Maximum URL length in characters before warnings/errors are triggered.
     * Defaults to 8000 characters. Used to provide helpful hints when URLs
     * exceed server limits.
     *
     * @example With custom URL length limit
     * ```ts
     * const supabase = createClient(url, key, {
     *   db: { urlLengthLimit: 10000 } // Custom limit
     * })
     * ```
     */
    urlLengthLimit?: number
    /**
     * Enable or disable automatic retries for transient PostgREST errors.
     * Defaults to `true`.
     */
    retry?: boolean
  }

  auth?: {
    /**
     * Automatically refreshes the token for logged-in users. Defaults to true.
     */
    autoRefreshToken?: boolean
    /**
     * Optional key name used for storing tokens in local storage.
     */
    storageKey?: string
    /**
     * Whether to persist a logged-in session to storage. Defaults to true.
     */
    persistSession?: boolean
    /**
     * Detect a session from the URL. Used for OAuth login callbacks. Defaults to true.
     *
     * Can be set to a function to provide custom logic for determining if a URL contains
     * a Supabase auth callback. The function receives the current URL and parsed parameters,
     * and should return true if the URL should be processed as a Supabase auth callback.
     *
     * This is useful when your app uses other OAuth providers (e.g., Facebook Login) that
     * also return access_token in the URL fragment, which would otherwise be incorrectly
     * intercepted by Supabase Auth.
     *
     * @example With custom detection logic
     * ```ts
     * detectSessionInUrl: (url, params) => {
     *   // Ignore Facebook OAuth redirects
     *   if (url.pathname === '/facebook/redirect') return false
     *   // Use default detection for other URLs
     *   return Boolean(params.access_token || params.error_description)
     * }
     * ```
     */
    detectSessionInUrl?: boolean | ((url: URL, params: { [parameter: string]: string }) => boolean)
    /**
     * A storage provider. Used to store the logged-in session.
     */
    storage?: SupabaseAuthClientOptions['storage']
    /**
     * A storage provider to store the user profile separately from the session.
     * Useful when you need to store the session information in cookies,
     * without bloating the data with the redundant user object.
     *
     * @experimental
     */
    userStorage?: SupabaseAuthClientOptions['userStorage']
    /**
     * OAuth flow to use - defaults to implicit flow. PKCE is recommended for mobile and server-side applications.
     */
    flowType?: SupabaseAuthClientOptions['flowType']
    /**
     * If debug messages for authentication client are emitted. Can be used to inspect the behavior of the library.
     */
    debug?: SupabaseAuthClientOptions['debug']
    /**
     * Provide your own locking mechanism based on the environment. By default
     * the auth client coordinates refreshes itself and the server resolves
     * cross-tab races. Passing a custom `lock` opts into a legacy path that
     * wraps every auth operation in your supplied lock.
     *
     * @deprecated Custom locks still work in v2.x for backwards compatibility.
     * The legacy lock path will be removed in v3 — drop this option from your
     * `createClient` options before upgrading.
     */
    lock?: SupabaseAuthClientOptions['lock']
    /**
     * If there is an error with the query, throwOnError will reject the promise by
     * throwing the error instead of returning it as part of a successful response.
     */
    throwOnError?: SupabaseAuthClientOptions['throwOnError']
    /**
     * Opt-in flags for experimental features. These APIs may change without
     * notice and are disabled by default.
     *
     * @experimental
     */
    experimental?: SupabaseAuthClientOptions['experimental']
    /**
     * Maximum time in milliseconds to wait for acquiring the custom lock
     * supplied via `lock`. Only consulted when a custom `lock` is passed.
     *
     * @default 5000
     *
     * @deprecated Only used by the legacy lock path. Will be removed in v3
     * along with the `lock` option.
     */
    lockAcquireTimeout?: SupabaseAuthClientOptions['lockAcquireTimeout']
    /**
     * If true, skips automatic initialization in the auth client constructor.
     * Useful for SSR contexts where initialization timing must be controlled to
     * prevent race conditions with HTTP response generation.
     *
     * @default false
     */
    skipAutoInitialize?: SupabaseAuthClientOptions['skipAutoInitialize']
  }
  /**
   * Options passed to the realtime-js instance
   */
  realtime?: RealtimeClientOptions
  storage?: StorageClientOptions
  global?: {
    /**
     * A custom `fetch` implementation.
     */
    fetch?: Fetch
    /**
     * Optional headers for initializing the client.
     */
    headers?: Record<string, string>
    /**
     * Appends metadata to `X-Client-Info` without replacing its existing value.
     * For example: `{ via: 'my-lib/1.2.0', middleware: 'oauth-protected-resource' }`.
     *
     * The key and value rules, including which keys are reserved, are defined in the
     * [spec](https://github.com/supabase/sdk/blob/main/packages/capability-matrix/specs/client/observability/client_info.md).
     * Invalid entries throw when the client is created.
     */
    clientInfo?: Record<string, string>
  }
  /**
   * Optional function for using a third-party authentication system with
   * Supabase. Leave unset when using Supabase Auth — session tokens are
   * refreshed automatically. Only needed when integrating a third-party
   * provider (e.g. Clerk, Auth0, Firebase).
   *
   * The function should return an access token or ID token (JWT) by
   * obtaining it from the third-party auth SDK. Note that this
   * function may be called concurrently and many times. Use memoization and
   * locking techniques if this is not supported by the SDKs.
   *
   * When set, the `auth` namespace of the Supabase client cannot be used.
   * Create another client if you wish to use Supabase Auth and third-party
   * authentications concurrently in the same application.
   *
   * For Realtime: also called on connect and on every heartbeat
   * (`realtime.heartbeatIntervalMs`, default 25000ms). The token must stay valid
   * past the next call, or Realtime closes the channel at expiry with no
   * automatic resubscribe. So, plan for some call time and overhead,
   * i.e. if hearbeats happen every 25 seconds and your token is still valid for 27
   * seconds it's probably safer to refresh right now rather than risk a race condition.
   */
  accessToken?: () => Promise<string | null>
  /**
   * Enable OpenTelemetry / W3C trace context propagation to Supabase services.
   *
   * Disabled by default. Pass `true` for the common case (auto-detect an
   * active OpenTelemetry context and inject `traceparent` / `tracestate` /
   * `baggage` headers) or an object for fine-grained control.
   *
   * Requires `@opentelemetry/api` to be installed in your application AND
   * the tracing runtime to be loaded with
   * `import '@supabase/supabase-js/tracing'` at your application entry
   * point. Without that import, the SDK logs a one-time warning and sends
   * requests without trace headers. Not available via the CDN/UMD build.
   * Trace headers are only attached to requests targeting Supabase domains,
   * so third-party hosts called through a custom `fetch` are never tagged.
   *
   * The resulting `trace_id` appears in Supabase logs (API Gateway, Edge
   * Functions), letting you correlate client-side spans with server-side
   * log entries — including logs forwarded via Log Drains.
   *
   * @example Shorthand — opt in with defaults
   * ```ts
   * import '@supabase/supabase-js/tracing'
   * import { createClient } from '@supabase/supabase-js'
   *
   * const supabase = createClient(url, key, { tracePropagation: true })
   * ```
   *
   * @example With an active OpenTelemetry span
   * ```ts
   * import '@supabase/supabase-js/tracing'
   * import { createClient } from '@supabase/supabase-js'
   * import { trace } from '@opentelemetry/api'
   *
   * const supabase = createClient(url, key, { tracePropagation: true })
   * const tracer = trace.getTracer('my-app')
   *
   * await tracer.startActiveSpan('fetch-users', async (span) => {
   *   // Request carries the active trace context.
   *   const { data, error } = await supabase.from('users').select('*')
   *   span.end()
   * })
   * ```
   *
   * @example Advanced — always propagate, even for non-sampled traces
   * ```ts
   * import '@supabase/supabase-js/tracing'
   *
   * const supabase = createClient(url, key, {
   *   tracePropagation: { enabled: true, respectSamplingDecision: false },
   * })
   * ```
   *
   * @see https://supabase.com/docs/guides/telemetry/client-side-tracing
   * @see https://www.w3.org/TR/trace-context/
   */
  tracePropagation?: TracePropagationOptions | boolean
  /**
   * Keeps this client's Realtime channels, Storage objects and auth session apart from
   * other clients of the same project, for example several development sessions sharing
   * one branch, or tenants of a multi-tenant app.
   *
   * When set:
   * - Realtime channel topics are prefixed: `channel('room')` joins `s07:room`. Realtime
   *   Authorization policies and `realtime.send()` calls see the prefixed topic.
   * - Storage object paths are prefixed: `upload('a.png')` stores `s07/a.png`. Paths
   *   returned by Storage stay relative to the namespace, except `fullPath`.
   * - Every request (Database, Auth, Storage, Edge Functions) sends an
   *   `x-supabase-namespace` header. Postgres can read it with
   *   `current_setting('request.headers', true)::json->>'x-supabase-namespace'`, and
   *   server-side code can adopt it with `namespaceFrom(req)`. Edge Functions called from
   *   a browser must allow the header in CORS; `corsHeaders` from
   *   `@supabase/supabase-js/cors` does.
   * - The default `auth.storageKey` includes the namespace, so sessions in the same browser
   *   don't overwrite each other's tokens.
   *
   * Must be 1-63 letters, digits, `-` or `_`, starting with a letter or digit. When unset,
   * the client behaves as before.
   *
   * The namespace is a convention, not an access boundary: RLS policies still decide what
   * each user can read and write, and anything that doesn't go through a namespaced client
   * (the SQL editor, cron jobs, triggers, other clients) ignores it.
   *
   * @example
   * ```ts
   * const supabase = createClient(url, key, { namespace: 's07' })
   *
   * supabase.channel('room') // joins `s07:room`
   * await supabase.storage.from('photos').upload('a.png', file) // stores `s07/a.png`
   * ```
   *
   * @example Adopt the caller's namespace in an Edge Function
   * ```ts
   * import { createClient, namespaceFrom } from '@supabase/supabase-js'
   *
   * Deno.serve(async (req) => {
   *   const supabase = createClient(url, key, { namespace: namespaceFrom(req) })
   *   // ...
   * })
   * ```
   */
  namespace?: string | undefined
}

/**
 * Helper types for query results.
 */
export type QueryResult<T> = T extends PromiseLike<infer U> ? U : never
export type QueryData<T> = T extends PromiseLike<{ data: infer U }> ? Exclude<U, null> : never
export type QueryError = PostgrestError

/**
 * Strips internal Supabase metadata from Database types.
 * Useful for libraries defining generic constraints on Database types.
 *
 * @example Stripping internal Supabase metadata
 * ```typescript
 * type CleanDB = DatabaseWithoutInternals<Database>
 * ```
 */
export type DatabaseWithoutInternals<DB> = Omit<DB, '__InternalSupabase'>
