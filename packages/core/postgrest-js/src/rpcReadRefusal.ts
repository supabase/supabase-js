import PostgrestError from './PostgrestError'

/**
 * Stable `code` of the client-side error returned when `rpc()` refuses a `GET` or `HEAD` request. PostgREST error
 * codes all start with `PGRST` followed by digits, so this one can't collide with an upstream code.
 */
export const RPC_READ_REFUSAL_CODE = 'PGRSTJS01'

/**
 * An argument whose encoded text starts with an operator expression. On `GET` and `HEAD` PostgREST reads arguments from the
 * query string and turns such a value into a filter on the result (or a parse error), so it can't be sent as an
 * argument. Upstream's grammar is `pOpExpr` in `QueryParams.hs`. The regex errs only towards refusing.
 *
 * The type-level twin is `OpName` in `src/types/planner/rpc.ts`; keep the two in sync.
 */
export const RPC_READ_OPERATOR_PATTERN =
  /^(not\.|in\.|is\.|isdistinct\.|(fts|plfts|phfts|wfts)(\([^)]*\))?\.|(neq|cs|cd|ov|sl|sr|nxr|nxl|adj)\.|(eq|gte|gt|lte|lt|like|ilike|match|imatch)(\((any|all)\))?\.)/

const RESERVED_KEYS = ['select', 'columns', 'on_conflict']
const RESERVED_LAST_SEGMENTS = ['order', 'limit', 'offset', 'and', 'or']

const isReservedKey = (key: string): boolean =>
  RESERVED_KEYS.includes(key) || RESERVED_LAST_SEGMENTS.includes(key.split('.').pop()!)

/**
 * The reasons a `GET` or `HEAD` rpc can't carry its arguments in the query string, one per offending argument. It
 * takes the arguments as they are sent, encoded, so a non-string value whose text reads as a filter is caught too.
 */
export function rpcReadRefusals(encodedArgs: readonly (readonly [string, string])[]): string[] {
  const refusals: string[] = []
  for (const [key, text] of encodedArgs) {
    if (isReservedKey(key)) refusals.push(`GET and HEAD refuse the reserved key '${key}'`)
    if (RPC_READ_OPERATOR_PATTERN.test(text))
      refusals.push(`GET and HEAD refuse a value read as a filter for '${key}'`)
  }
  return refusals
}

/** The client-side error for a refused `GET` or `HEAD` rpc, or `null` when the encoded arguments can be sent. */
export function rpcReadRefusal(
  encodedArgs: readonly (readonly [string, string])[]
): PostgrestError | null {
  const refusals = rpcReadRefusals(encodedArgs)
  if (refusals.length === 0) return null
  return new PostgrestError({
    message: refusals.join('; '),
    details: '',
    hint: 'Call the function with POST (omit `get` and `head`) to send the arguments in the request body.',
    code: RPC_READ_REFUSAL_CODE,
  })
}

/**
 * A thrown value as text. Reading it can throw too (`String(Object.create(null))`, a `message` getter), so it falls
 * back to a fixed text rather than escaping `rpc()` as a synchronous throw.
 */
function causeText(cause: unknown): string {
  try {
    return cause instanceof Error ? String(cause.message) : String(cause)
  } catch {
    return 'unserializable value'
  }
}

/** The client-side error for a `GET` or `HEAD` rpc argument that can't be serialized (an invalid `Date`, a cycle). */
export function rpcEncodingError(key: string, cause: unknown): PostgrestError {
  const reason = causeText(cause)
  return new PostgrestError({
    message: `GET and HEAD cannot encode the value of '${key}': ${reason}`,
    details: '',
    hint: 'Call the function with POST (omit `get` and `head`) to send the arguments in the request body.',
    code: RPC_READ_REFUSAL_CODE,
  })
}
