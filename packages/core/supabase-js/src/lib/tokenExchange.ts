import { resolveFetch } from './fetch'

type Fetch = typeof fetch

const DEFAULT_API_URL = 'https://api.supabase.com'
const GRANT_TYPE_TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
const TOKEN_TYPE_JWT = 'urn:ietf:params:oauth:token-type:jwt'
const DEFAULT_REFRESH_MARGIN_SECONDS = 60

/**
 * Options for {@link createTokenExchangeAccessToken}.
 */
export type TokenExchangeOptions = {
  /**
   * Ref of the project to issue tokens for. The subject token must be bound to this project.
   */
  projectRef: string
  /**
   * Returns the token to exchange, such as a Vercel OIDC token from `getVercelOidcToken()`.
   * Called each time a new project token is needed.
   */
  subjectToken: () => string | Promise<string>
  /**
   * Type of `subjectToken`. Defaults to `urn:ietf:params:oauth:token-type:jwt`.
   */
  subjectTokenType?: string
  /**
   * Token endpoint. Defaults to `https://api.supabase.com/v1/projects/{projectRef}/oauth/token`.
   */
  url?: string
  /**
   * Seconds before `expires_in` at which the cached token is replaced. Defaults to 60, which
   * keeps the token valid past the next Realtime heartbeat.
   */
  refreshMarginSeconds?: number
  /**
   * Custom `fetch` implementation.
   */
  fetch?: Fetch
}

/**
 * Error returned by the token endpoint, with the OAuth `error` code, its description and the
 * HTTP status.
 */
export class TokenExchangeError extends Error {
  readonly error: string
  readonly status: number

  constructor(error: string, description: string | undefined, status: number) {
    super(description ?? error)
    this.name = 'TokenExchangeError'
    this.error = error
    this.status = status
  }
}

type CachedToken = { accessToken: string; refreshAt: number }

/**
 * Creates an `accessToken` function that trades a token from a trusted issuer for a short-lived
 * JWT signed with the project's own key (OAuth 2.0 Token Exchange, RFC 8693).
 *
 * The exchanged token is accepted by every project service, including Auth admin and Edge
 * Functions with `verify_jwt` on, which reject tokens from other issuers. It is cached until
 * shortly before it expires, and concurrent calls share one request.
 *
 * Experimental: the token exchange grant is in beta. Use it on the server only.
 *
 * @example Vercel OIDC
 * ```ts
 * import { getVercelOidcToken } from '@vercel/oidc'
 * import { createClient, createTokenExchangeAccessToken } from '@supabase/supabase-js'
 *
 * const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
 *   accessToken: createTokenExchangeAccessToken({
 *     projectRef: process.env.SUPABASE_PROJECT_REF!,
 *     subjectToken: getVercelOidcToken,
 *   }),
 * })
 *
 * const { data, error } = await supabase.auth.admin.listUsers()
 * ```
 */
export function createTokenExchangeAccessToken(
  options: TokenExchangeOptions
): () => Promise<string> {
  const fetch = resolveFetch(options.fetch)
  const url =
    options.url ??
    `${DEFAULT_API_URL}/v1/projects/${encodeURIComponent(options.projectRef)}/oauth/token`
  const refreshMarginMs = (options.refreshMarginSeconds ?? DEFAULT_REFRESH_MARGIN_SECONDS) * 1000

  let cached: CachedToken | null = null
  let inFlight: Promise<string> | null = null

  const exchange = async (): Promise<string> => {
    const body = new URLSearchParams({
      grant_type: GRANT_TYPE_TOKEN_EXCHANGE,
      subject_token: await options.subjectToken(),
      subject_token_type: options.subjectTokenType ?? TOKEN_TYPE_JWT,
    })

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    })
    const payload = await response.json().catch(() => ({}))

    if (!response.ok) {
      throw new TokenExchangeError(
        payload.error ?? 'server_error',
        payload.error_description ?? payload.message,
        response.status
      )
    }

    const accessToken: string = payload.access_token
    const expiresInMs = Number(payload.expires_in) * 1000
    cached = { accessToken, refreshAt: Date.now() + expiresInMs - refreshMarginMs }
    return accessToken
  }

  return async () => {
    if (cached && Date.now() < cached.refreshAt) {
      return cached.accessToken
    }
    if (!inFlight) {
      cached = null
      inFlight = exchange().finally(() => {
        inFlight = null
      })
    }
    return inFlight
  }
}
