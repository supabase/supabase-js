import { decodeJWT } from './helpers'
import type { AuthSnapshot, JwtPayload, Session } from './types'

type ReadySnapshot = Exclude<AuthSnapshot, { status: 'loading' }>

const SIGNED_OUT_AUTH_SNAPSHOT: ReadySnapshot = Object.freeze({ status: 'signed-out' })

export function createAuthSnapshot(session: Session | null): ReadySnapshot {
  if (session) {
    try {
      const { payload } = decodeJWT(session.access_token)
      if (typeof payload?.sub === 'string' && payload.sub.length > 0) {
        return { status: 'signed-in', userId: payload.sub, claims: payload }
      }
    } catch {
      // The session can carry an opaque or malformed token.
    }
  }
  return SIGNED_OUT_AUTH_SNAPSHOT
}

const VOLATILE_CLAIMS = new Set(['exp', 'iat', 'nbf', 'jti'])

export function authSnapshotChanged(previous: AuthSnapshot, next: ReadySnapshot): boolean {
  if (previous.status === 'signed-in' && next.status === 'signed-in') {
    return previous.userId !== next.userId || !claimsEqual(previous.claims, next.claims)
  }
  return previous.status !== next.status
}

function claimsEqual(previous: JwtPayload, next: JwtPayload): boolean {
  const previousKeys = Object.keys(previous).filter((key) => !VOLATILE_CLAIMS.has(key))
  const nextKeys = Object.keys(next).filter((key) => !VOLATILE_CLAIMS.has(key))
  return (
    previousKeys.length === nextKeys.length &&
    previousKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(next, key) && jsonEqual(previous[key], next[key])
    )
  )
}

// Claims are decoded JSON. Object key order is irrelevant and array order matters.
function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false

  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const keys = Object.keys(leftRecord)
  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        jsonEqual(leftRecord[key], rightRecord[key])
    )
  )
}
