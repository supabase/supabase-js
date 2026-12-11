import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const AUTH_URL = 'https://project-ref.supabase.example/auth/v1'

const SESSION = {
  access_token: 'pkce-access-token',
  token_type: 'bearer',
  expires_in: 3600,
  refresh_token: 'pkce-refresh-token',
  user: {
    id: '11111111-1111-1111-1111-111111111111',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'user@example.test',
    app_metadata: {},
    user_metadata: {},
    created_at: '2024-01-01T00:00:00Z',
  },
}

const transientFailures: Array<[string, () => Promise<Response>]> = [
  [
    'the request never reaches the server',
    async () => {
      throw new TypeError('Failed to fetch')
    },
  ],
  [
    'the server answers 503',
    async () => new Response(JSON.stringify({ message: 'upstream unavailable' }), { status: 503 }),
  ],
]

describe('PKCE code exchange after a transient failure', () => {
  it.each(transientFailures)(
    'can be retried with the same code when %s',
    async (_label, firstExchange) => {
      const tokenBodies: Array<{ auth_code: string; code_verifier: string }> = []
      const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/token?grant_type=pkce')) {
          tokenBodies.push(JSON.parse(String(init?.body)))
          if (tokenBodies.length === 1) return firstExchange()
          return new Response(JSON.stringify(SESSION), { status: 200 })
        }
        // `/otp` (start of the magic-link flow)
        return new Response(JSON.stringify({}), { status: 200 })
      })

      const client = new GoTrueClient({
        url: AUTH_URL,
        storage: memoryLocalStorageAdapter({}),
        flowType: 'pkce',
        autoRefreshToken: false,
        persistSession: true,
        fetch,
      })

      // The user asks for a magic link; the SDK stores the code verifier.
      expect((await client.signInWithOtp({ email: 'user@example.test' })).error).toBeNull()

      // The callback exchanges the code, but the request fails on the way.
      const first = await client.exchangeCodeForSession('code-from-email')
      expect(first.error?.name).toBe('AuthRetryableFetchError')

      // The code was never redeemed, so trying again must work.
      const second = await client.exchangeCodeForSession('code-from-email')
      expect(second.error).toBeNull()
      expect(second.data.session?.access_token).toBe('pkce-access-token')
      expect(tokenBodies).toHaveLength(2)
      expect(tokenBodies[1].code_verifier).toBe(tokenBodies[0].code_verifier)
    }
  )
})
