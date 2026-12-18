import { GoTrueClient } from '../src/index'
import { AuthApiError, AuthRetryableFetchError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { AuthSettings } from '../src/lib/types'

// Fetch is always mocked in this file, so the URL is never resolved.
const TEST_URL = 'http://localhost:9999'
const SETTINGS_URL = `${TEST_URL}/settings`
const TEST_HEADERS = { apikey: 'test-publishable-key' }

const SETTINGS: AuthSettings = {
  external: {
    anonymous_users: false,
    apple: false,
    azure: false,
    bitbucket: false,
    discord: false,
    facebook: false,
    snapchat: false,
    figma: false,
    fly: false,
    github: true,
    gitlab: false,
    google: true,
    keycloak: false,
    kakao: false,
    linkedin: false,
    linkedin_oidc: false,
    notion: false,
    spotify: false,
    slack: false,
    slack_oidc: false,
    workos: false,
    twitch: false,
    twitter: false,
    email: true,
    phone: false,
    zoom: false,
  },
  disable_signup: false,
  mailer_autoconfirm: true,
  phone_autoconfirm: false,
  sms_provider: 'twilio',
  saml_enabled: false,
  saml_private_key_next_configured: false,
  passkeys_enabled: true,
}

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers({ 'x-supabase-api-version': '2024-01-01' }),
  json: () => Promise.resolve(body),
})

const createClient = ({ throwOnError = false }: { throwOnError?: boolean } = {}) => {
  const mockFetch = jest.fn()
  const client = new GoTrueClient({
    url: TEST_URL,
    headers: TEST_HEADERS,
    storageKey: 'settings-methods-test',
    storage: memoryLocalStorageAdapter(),
    autoRefreshToken: false,
    persistSession: true,
    fetch: mockFetch as unknown as typeof fetch,
    throwOnError,
  })
  return { client, mockFetch }
}

describe('getSettings', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('issues GET /settings with the client headers and no session', async () => {
    const { client, mockFetch } = createClient()
    mockFetch.mockResolvedValueOnce(jsonResponse(SETTINGS))

    const { data, error } = await client.getSettings()

    expect(error).toBeNull()
    expect(data).toEqual(SETTINGS)
    expect(data?.passkeys_enabled).toBe(true)
    expect(data?.external.google).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [url, params] = mockFetch.mock.calls[0]
    expect(url).toBe(SETTINGS_URL)
    expect(params.method).toBe('GET')
    expect(params.headers.apikey).toBe(TEST_HEADERS.apikey)
    expect(params.headers.Authorization).toBeUndefined()
  })

  test('returns a provider the type does not list yet', async () => {
    const { client, mockFetch } = createClient()
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ ...SETTINGS, external: { ...SETTINGS.external, new_provider: true } })
    )

    const { data } = await client.getSettings()

    expect(data?.external['new_provider']).toBe(true)
  })

  test('returns the API error', async () => {
    const { client, mockFetch } = createClient()
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ code: 401, error_code: 'no_api_key', msg: 'No API key found in request' }, 401)
    )

    const { data, error } = await client.getSettings()

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthApiError)
    expect(error?.status).toBe(401)
  })

  test('returns a retryable error when the request fails', async () => {
    const { client, mockFetch } = createClient()
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'))

    const { data, error } = await client.getSettings()

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthRetryableFetchError)
  })

  test('throws the error when throwOnError is set', async () => {
    const { client, mockFetch } = createClient({ throwOnError: true })
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ code: 401, error_code: 'no_api_key', msg: 'No API key found in request' }, 401)
    )

    await expect(client.getSettings()).rejects.toBeInstanceOf(AuthApiError)
  })
})
