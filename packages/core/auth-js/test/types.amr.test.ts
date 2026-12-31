import type { AMRMethod } from '../src/lib/types'

// The literal members of `AMRMethod`, without the `(string & {})` that keeps it open.
type KnownAMRMethod<T> = T extends unknown ? (string extends T ? never : T) : never

// Every method the Auth server writes into the `amr` claim, from `AuthenticationMethod.String()`
// in supabase/auth `internal/models/factor.go`. The `satisfies` check fails to compile when a
// method is missing from `AMRMethod` or when `AMRMethod` lists one that is not here.
const amrMethods = {
  oauth: true,
  password: true,
  otp: true,
  totp: true,
  recovery: true,
  'sso/saml': true,
  magiclink: true,
  'email/signup': true,
  email_change: true,
  anonymous: true,
  'mfa/phone': true,
  'mfa/webauthn': true,
  'mfa/recovery_code': true,
  web3: true,
  'oauth_provider/authorization_code': true,
  passkey: true,
  // Written only by Auth v2.19.0 and v2.19.1, kept for sessions from those versions.
  'mfa/totp': true,
} satisfies Record<KnownAMRMethod<AMRMethod>, true>

describe('AMRMethod', () => {
  it('lists the methods the Auth server writes into the amr claim', () => {
    expect(Object.keys(amrMethods)).toHaveLength(17)
  })
})
