import type { PlanRequest } from '@supabase/postgrest-planner'
import { operandKey, orderKey, relationKey, selectKey } from '../keys'
import type { CallRange, CallSignature, RoutineSignature } from '../printer'
import type { FunctionTarget, RpcMethod, ScanResult } from '../types'

/**
 * The `select` query parameter postgrest-js sends for a select string: whitespace is removed except inside double
 * quotes. A copy of postgrest-js `src/normalizeSelect.ts` (the mapper does not depend on the client); the drift
 * test in `test/generate-requests.test.ts` runs both over the same inputs.
 */
export function normalizeSelect(select: string): string {
  let quoted = false
  let out = ''
  for (const c of select) {
    if (/\s/.test(c) && !quoted) continue
    if (c === '"') quoted = !quoted
    out += c
  }
  return out
}

/** One entry of `SupabaseSelects` to plan: the key the consumer looks up and the request that produces it. */
export interface PlanKey {
  /** `${kind}|${schema}|${relation}|${select}`, the select as written (not normalised) */
  key: string
  /** `t` is a write an INSTEAD OF trigger takes: the same request as `w`, answered with the row the trigger returns */
  kind: 'r' | 'w' | 't'
  schema: string
  relation: string
  /** The raw cooked select string */
  select: string
  /** How many schemas the chain could be in: a relation missing from one of several is not an error */
  schemaCount: number
  /**
   * The scanner could not connect the select to this relation: it was paired with a relation the file names. A
   * failed plan of such a pair is dropped, not reported.
   */
  speculative: boolean
}

/**
 * Every select key of a relation the scan asks for, sorted and deduplicated. `triggerViews` are the
 * `relationKey(schema, name)` of the views an INSTEAD OF trigger takes a statement of. A bare `*` select has no entry (the
 * consumer derives it from `SupabaseDatabase`). RPC chains and operands have their own keys (`planRpcOf`,
 * `planOperandsOf`).
 */
export function planKeysOf(scan: ScanResult, triggerViews: ReadonlySet<string>): PlanKey[] {
  const keys = new Map<string, PlanKey>()
  const put = (entry: PlanKey): void => {
    const known = keys.get(entry.key)
    if (!known) {
      keys.set(entry.key, entry)
      return
    }
    known.schemaCount = Math.max(known.schemaCount, entry.schemaCount)
    known.speculative = known.speculative && entry.speculative
  }
  // the scan does not tell the statement of a write, so a view an INSTEAD OF trigger takes a statement of is planned twice:
  // as `w` for the statements PostgreSQL writes itself, and as `t` for the ones the trigger takes
  const add = (entry: PlanKey): void => {
    put(entry)
    if (entry.kind !== 'w' || !triggerViews.has(relationKey(entry.schema, entry.relation))) return
    put({ ...entry, key: `t${entry.key.slice(1)}`, kind: 't' })
  }
  for (const request of scan.selects) {
    const { target, select } = request
    if (target.kind === 'f' || target.schemas === 'exposed' || select === '*') continue
    for (const schema of target.schemas) {
      add({
        key: selectKey(target, schema, select),
        kind: target.kind,
        schema,
        relation: target.relation,
        select,
        schemaCount: target.schemas.length,
        speculative: false,
      })
    }
  }
  for (const pair of scan.fallbacks) {
    if (pair.target.kind !== 'relation' || pair.schemas === 'exposed' || pair.select === '*')
      continue
    for (const kind of pair.target.kinds) {
      for (const schema of pair.schemas) {
        const target = { kind, schemas: pair.schemas, relation: pair.target.name }
        add({
          key: selectKey(target, schema, pair.select),
          kind,
          schema,
          relation: pair.target.name,
          select: pair.select,
          schemaCount: pair.schemas.length,
          speculative: true,
        })
      }
    }
  }
  return [...keys.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The request the runtime would send for the key, as the planner takes it: `GET` for a read, a `POST` asking for the
 * representation for a mutation (the body is not part of the shape; the planner needs one to see an insert).
 */
export function planRequestOf(
  key: Pick<PlanKey, 'kind' | 'schema' | 'relation' | 'select'>
): PlanRequest {
  const url = `/${encodeURIComponent(key.relation)}?select=${encodeURIComponent(normalizeSelect(key.select))}`
  if (key.kind === 'r') return { method: 'GET', url, headers: { 'Accept-Profile': key.schema } }
  return {
    method: 'POST',
    url,
    headers: {
      'Content-Profile': key.schema,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: '{}',
  }
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

// ---------------------------------------------------------------------------------------------------------------
// RPC calls
// ---------------------------------------------------------------------------------------------------------------

/** The overloads of every function, by `relationKey(schema, function)` (`routineSignatures`). */
export type Signatures = ReadonlyMap<string, readonly RoutineSignature[]>

/** At most this many optional keys of a function with several overloads are enumerated: the consumer treats more as dynamic. */
export const MAX_MAYBE_KEYS = 6

/** The sorted key sets of every subset of `optional` added to `required`. */
function subsetsOf(required: readonly string[], optional: readonly string[]): string[][] {
  const out: string[][] = []
  for (let mask = 0; mask < 1 << optional.length; mask++) {
    const keys = [...required, ...optional.filter((_, i) => mask & (1 << i))]
    out.push(keys.sort())
  }
  return out
}

/** One key set a call is planned with. A non-exact one is a guess: failing to plan it is not reported. */
export interface CallVariant {
  keys: string[]
  exact: boolean
  /** The key set is an end of the signature of the function's only overload */
  signature?: CallSignature
}

/**
 * The key sets a call with several overloads can serialize that each overload takes, one interval per overload.
 *
 * The call sends the keys of `keys` not in `maybe` (established present) and any subset of `maybe` (`Sent`). An overload
 * takes a key set `K` by its names when `required <= K <= required + optional` (`REST/Plan.hs` `matchesParams`), so the
 * sets the call may send that it takes are `lo <= K <= hi` with `lo` the sure keys and its required ones and `hi` the
 * call's keys it allows; none when `lo` is not within `hi`. An overload whose lone unnamed json or jsonb parameter takes
 * the whole body of a POST also takes, as the fallback, any set the call may send (`bodyFallback`). Which key sets an
 * overload takes is all that is planned per overload: the evidence the scanner withheld only widens an interval.
 */
function intersectionsOf(
  keys: readonly string[],
  maybe: readonly string[],
  signatures: readonly RoutineSignature[]
): CallRange[] {
  const sorted = [...keys].sort()
  const sure = sorted.filter((k) => !maybe.includes(k))
  const out: CallRange[] = []
  for (const s of signatures) {
    const lo = [...new Set([...sure, ...s.required])].sort()
    const hi = sorted.filter((k) => s.required.includes(k) || s.optional.includes(k))
    if (lo.every((k) => hi.includes(k))) out.push({ lo, hi, overload: s.id, bodyFallback: false })
    if (s.body) out.push({ lo: sure, hi: sorted, overload: s.id, bodyFallback: true })
  }
  return out
}

/**
 * Whether the key sets of an interval are listed one by one: at most `MAX_MAYBE_KEYS + 1` of its keys vary, the bound the
 * consumer enumerates the maybe-keys of a call to (`KeySetsOf`; one more, as a key the overload requires does not vary)
 */
const listed = (r: CallRange): boolean => r.hi.length - r.lo.length <= MAX_MAYBE_KEYS + 1

/** Whether `keys` lies in the range */
export const inRange = (keys: readonly string[], r: CallRange): boolean =>
  r.lo.every((k) => keys.includes(k)) && keys.every((k) => r.hi.includes(k))

/**
 * The ranges of a call with several overloads, with the method it is sent with: every interval of `intersectionsOf`
 * with more keys that vary than the generator lists, which the consumer matches a key set against (`PickAll`). The body
 * fallback is a POST's only. None for an unknown key set or a function with one overload: the consumer reads the first
 * as dynamic and the second by its signature.
 */
export function rangesOf(
  keys: readonly string[] | null,
  signatures: readonly RoutineSignature[],
  maybe: readonly string[],
  method: RpcMethod
): CallRange[] {
  if (keys === null || signatures.length === 1) return []
  return intersectionsOf(keys, maybe, signatures).filter(
    (r) => !listed(r) && (!r.bodyFallback || method === 'POST')
  )
}

/**
 * The key sets to plan for an rpc target. A function with one overload is planned at the two ends of its signature,
 * its required keys and all of its keys, whatever the call passes; a literal key set outside that range (which no
 * overload takes) is planned as written, to say why. A function with several overloads is planned per key set, as
 * PostgREST picks the overload by it: the key set as written, and every key set of each interval an overload takes
 * (`intersectionsOf`) that has at most `MAX_MAYBE_KEYS + 1` keys that vary (the consumer looks up the same sets); a
 * larger interval is a range (`rangesOf`); an unknown key set per overload, its required keys plus every subset of its
 * optional ones. Whether the overloads a key may stand for are optional says nothing about the call: a
 * key written with a literal value is always sent. Only the set with every key is exact (a smaller one is a guess that
 * need not match any overload).
 */
export function variantsOf(
  keys: readonly string[] | null,
  signatures: readonly RoutineSignature[],
  maybe: readonly string[] = []
): CallVariant[] {
  const seen = new Map<string, CallVariant>()
  const add = (variant: CallVariant): void => {
    const id = JSON.stringify(variant.keys)
    const known = seen.get(id)
    if (!known) seen.set(id, variant)
    else {
      known.exact ||= variant.exact
      if (variant.signature) known.signature = variant.signature
    }
  }
  const only = signatures.length === 1 ? signatures[0]! : undefined
  if (only) {
    const required = [...only.required].sort()
    const allowed = [...only.required, ...only.optional].sort()
    const signature = { allowed, body: only.body }
    add({ keys: required, exact: true, signature })
    add({ keys: allowed, exact: true, signature })
    if (keys !== null) {
      const literal = [...keys].sort()
      if (
        !(required.every((k) => literal.includes(k)) && literal.every((k) => allowed.includes(k)))
      )
        add({ keys: literal, exact: true })
    }
  } else if (keys === null) {
    for (const signature of signatures) {
      if (signature.optional.length > MAX_MAYBE_KEYS) continue
      for (const set of subsetsOf(signature.required, signature.optional)) {
        add({ keys: set, exact: true })
      }
    }
  } else {
    const literal = [...keys].sort()
    add({ keys: literal, exact: true })
    for (const r of intersectionsOf(literal, maybe, signatures)) {
      if (!listed(r)) continue
      for (const set of subsetsOf(
        r.lo,
        r.hi.filter((k) => !r.lo.includes(k))
      ))
        add({ keys: set, exact: set.length === literal.length })
    }
  }
  return [...seen.values()].sort((a, b) => {
    const x = JSON.stringify(a.keys)
    const y = JSON.stringify(b.keys)
    return x < y ? -1 : x > y ? 1 : 0
  })
}

/** Whether an overload takes the key set `keys` by its names (`REST/Plan.hs` `matchesParams`): `required <= keys <= required + optional` */
const takes = (s: RoutineSignature, keys: readonly string[]): boolean =>
  s.required.every((k) => keys.includes(k)) &&
  keys.every((k) => s.required.includes(k) || s.optional.includes(k))

/**
 * The interior key set to plan for a range whose two ends no plan can verify (both are another overload's too, as
 * `s119_amb`'s `{a}` and `{a, k1..k8}` are): one at which the planner can say what the range answers, as PostgREST
 * dispatches it to the range's overload (the only overload that takes it by its names, or for the body fallback none).
 * At most one, from two greedy climbs in key order, each step one key further than the last: up from the lower end,
 * then down from the upper end. Enough because the overloads that share an end rarely share the sets in between: each
 * step leaves behind the rivals that do not take the key it adds. Only overloads that between them take every set of
 * both climbs defeat it, as the same names under other types do for every set (a true shadow). Precision loss, on
 * purpose: such a range stays opaque and says so (`rangesByEntry`), and a set this predicts wrong is one more plan that
 * does not reach the overload: the planner is the judge.
 */
export function representativesOf(
  range: CallRange,
  signatures: readonly RoutineSignature[]
): string[][] {
  const reaches = (keys: readonly string[]): boolean => {
    const takers = signatures.filter((s) => takes(s, keys))
    return range.bodyFallback
      ? takers.length === 0
      : takers.length === 1 && takers[0]!.id === range.overload
  }
  // an end the planner dispatches to the range's overload verifies it: nothing more to plan
  if (reaches(range.lo) || reaches(range.hi)) return []
  const between = range.hi.filter((k) => !range.lo.includes(k))
  for (let n = 1; n < between.length; n++) {
    const up = [...range.lo, ...between.slice(0, n)].sort()
    if (reaches(up)) return [up]
  }
  for (let n = 1; n < between.length; n++) {
    const down = range.hi.filter((k) => !between.slice(0, n).includes(k))
    if (reaches(down)) return [down]
  }
  return []
}

/**
 * Whether `variantsOf` lists every key set a call can serialize that an overload takes. A function with one overload
 * answers the same whatever the key set (a set outside its signature is an error), so its ends say it all. With
 * several overloads the answer depends on the key set: an unknown key set is listed per overload, which needs each to
 * have at most `MAX_MAYBE_KEYS` optional keys and none to take the whole body; a key set written as an object literal
 * is listed unless an overload has more than `MAX_MAYBE_KEYS + 1` keys that vary (`intersectionsOf`): the ranges past
 * that bound do not count, as the grading reads planned key sets only.
 */
export function canEnumerate(
  keys: readonly string[] | null,
  maybe: readonly string[],
  signatures: readonly RoutineSignature[]
): boolean {
  if (signatures.length === 1) return true
  // Precision loss: an unknown key set may be none of the overloads' own, and then the single unnamed json parameter of
  // a POST answers (REST/Plan.hs `findProc`), so such a function is never listed for an unknown key set
  return keys === null
    ? signatures.every((s) => !s.body && s.optional.length <= MAX_MAYBE_KEYS)
    : intersectionsOf(keys, maybe, signatures).every(listed)
}

/** One (key set, method) of an rpc `SupabaseSelects` entry to plan. */
export interface RpcPlanKey {
  /** Unique among every planned item; the cache key */
  id: string
  /** The `SupabaseSelects` key: `f|${schema}|${function}|${select}` */
  entry: string
  schema: string
  function: string
  select: string
  keys: string[]
  method: RpcMethod
  exact: boolean
  /** The key set lies in a range of a call (`PlannedSet.ranged`) */
  ranged?: true
  /** The key set is an end of the signature of the function's only overload (`CallVariant`) */
  signature?: CallSignature
  /** The ranges the key set is an end of, which its plan may answer for (`PlannedSet.range`) */
  ranges?: CallRange[]
  /** How many schemas the chain could be in */
  schemaCount: number
}

/**
 * A key set to plan for a call: one of `variantsOf`, or an end of one of its ranges (`range`), which stands for the
 * range when the planner dispatches it to the range's overload. `ranged`: it lies in a range, so its plan is its own
 * answer even when it failed (a guessed key set is otherwise dropped then), as the consumer prefers it to the range's
 */
interface PlannedSet extends CallVariant {
  ranged: boolean
  range?: CallRange
}

function plannedSetsOf(
  target: Pick<FunctionTarget, 'keys' | 'maybe' | 'method'>,
  overloads: readonly RoutineSignature[]
): PlannedSet[] {
  const ranges = rangesOf(target.keys, overloads, target.maybe ?? [], target.method)
  return [
    ...variantsOf(target.keys, overloads, target.maybe).map((v) => ({
      ...v,
      ranged: ranges.some((r) => inRange(v.keys, r)),
    })),
    ...ranges.flatMap((range) =>
      [range.lo, range.hi, ...representativesOf(range, overloads)].map((keys) => ({
        keys,
        exact: false,
        ranged: true,
        range,
      }))
    ),
  ]
}

/** Adds what a plan key stands for of `set` to it: an id names the same request whatever call plans it */
function merge(
  known: { exact: boolean; ranged?: true; ranges?: CallRange[] },
  set: PlannedSet,
  exact: boolean
): void {
  known.exact ||= exact
  if (set.ranged) known.ranged = true
  const range = set.range
  if (range && !known.ranges?.some((r) => JSON.stringify(r) === JSON.stringify(range)))
    known.ranges = [...(known.ranges ?? []), range]
}

/** The id of an rpc call (`RpcPlanKey.id`); with select `*` it is the call whose `source` a projected call takes. */
export const callIdOf = (
  key: Pick<RpcPlanKey, 'schema' | 'function' | 'keys' | 'method'>,
  select: string
): string =>
  `call|${key.schema}|${key.function}|${select}|${JSON.stringify(key.keys)}|${key.method}`

/**
 * Every rpc call the scan asks for: the function's schema (a function no schema of the chain defines gets no entry, the
 * consumer reports it itself), the select, the key set and the method. Sorted by id.
 *
 * A select the scanner could not connect to a chain (a helper that takes the rpc builder and calls `.select(...)`) is
 * paired with every function of its file (`scan.fallbacks`): it is planned for the key sets and methods the file calls
 * the function with, or for every overload of the function when none was seen. Such a pairing is a guess: it is not
 * `exact`, so a failed plan of it is dropped like the ones of a guessed key set, unless the key set lies in a range,
 * where the failure is that key set's answer (`PlannedSet.ranged`).
 */
export function planRpcOf(scan: ScanResult, signatures: Signatures): RpcPlanKey[] {
  const out = new Map<string, RpcPlanKey>()
  const add = (
    target: Pick<FunctionTarget, 'function' | 'keys' | 'maybe' | 'method'> & {
      schemas: string[]
    },
    schema: string,
    select: string,
    guessed: boolean
  ): void => {
    const overloads = signatures.get(relationKey(schema, target.function))
    if (!overloads) return
    for (const variant of plannedSetsOf(target, overloads)) {
      const id = callIdOf(
        { schema, function: target.function, keys: variant.keys, method: target.method },
        select
      )
      const exact = variant.exact && !guessed
      const known = out.get(id)
      if (known) {
        merge(known, variant, exact)
        continue
      }
      const key: RpcPlanKey = {
        id,
        entry: selectKey({ kind: 'f', ...target }, schema, select),
        schema,
        function: target.function,
        select,
        keys: variant.keys,
        method: target.method,
        exact,
        ...(variant.signature ? { signature: variant.signature } : {}),
        schemaCount: target.schemas.length,
      }
      merge(key, variant, exact)
      out.set(id, key)
    }
  }
  for (const request of scan.selects) {
    const { target, select } = request
    if (target.kind !== 'f' || target.schemas === 'exposed') continue
    for (const schema of target.schemas)
      add({ ...target, schemas: target.schemas }, schema, select, false)
  }
  for (const pair of scan.fallbacks) {
    if (pair.target.kind !== 'function' || pair.schemas === 'exposed' || pair.select === '*')
      continue
    const name = pair.target.name
    for (const schema of pair.schemas) {
      const seen = new Map<string, Pick<FunctionTarget, 'keys' | 'maybe' | 'method'>>()
      for (const { target } of scan.selects) {
        if (target.kind !== 'f' || target.function !== name) continue
        if (target.schemas !== 'exposed' && !target.schemas.includes(schema)) continue
        seen.set(JSON.stringify([target.keys, target.maybe, target.method]), target)
      }
      // none seen (the call is in another file than the helper): the function as any of its overloads takes it
      const calls = seen.size > 0 ? [...seen.values()] : [{ keys: null, method: 'POST' as const }]
      for (const { keys, maybe, method } of calls) {
        add(
          { function: name, keys, maybe, method, schemas: pair.schemas },
          schema,
          pair.select,
          true
        )
      }
    }
  }
  return [...out.values()].sort(byId)
}

// ---------------------------------------------------------------------------------------------------------------
// Operands
// ---------------------------------------------------------------------------------------------------------------

/** One `SupabaseOperands` entry (relation) or one call of one (rpc) to plan. */
export type OperandPlanKey = {
  /** Unique among every planned item; the cache key */
  id: string
  /** The `SupabaseOperands` key: `OKey` for a filter operand, `OrdKey` for an `.order()` column */
  entry: string
  /** The context the column is used in: a filter operand or an `.order()` column */
  via: 'column' | 'order'
  /** The `SupabaseSelects` key of the chain's select */
  selectEntry: string
  schema: string
  select: string
  operand: string
  /** the embed an `.order()` column belongs to (`referencedTable`), for `via: 'order'` */
  table?: string
  schemaCount: number
} & (
  | { kind: 'r' | 'w'; relation: string }
  | {
      kind: 'f'
      function: string
      keys: string[]
      method: RpcMethod
      exact: boolean
      ranged?: true
      signature?: CallSignature
      ranges?: CallRange[]
    }
)

/**
 * The operands the scan reports, expanded per schema (and per call for an rpc): the columns of filters and of
 * `.order()`, each under its own key. An operand through `referencedTable` is not planned: its key (`@table`) is never
 * looked up, the consumer reads the options.
 */
export function planOperandsOf(scan: ScanResult, signatures: Signatures): OperandPlanKey[] {
  const out = new Map<string, OperandPlanKey>()
  for (const request of scan.operands) {
    const { target, select, operand, table } = request
    if (request.via === 'referencedTable' || target.schemas === 'exposed') continue
    const via = request.via
    for (const schema of target.schemas) {
      const entry =
        via === 'order'
          ? orderKey(target, schema, select, operand, table)
          : operandKey(target, schema, select, operand)
      const base = {
        entry,
        via,
        selectEntry: selectKey(target, schema, select),
        schema,
        select,
        operand,
        ...(table === undefined ? {} : { table }),
        schemaCount: target.schemas.length,
      }
      if (target.kind !== 'f') {
        const id = `op|${entry}`
        if (!out.has(id)) {
          out.set(id, { ...base, id, kind: target.kind, relation: target.relation })
        }
        continue
      }
      const overloads = signatures.get(relationKey(schema, target.function))
      if (!overloads) continue
      for (const variant of plannedSetsOf(target, overloads)) {
        const id = `rpcop|${entry}|${JSON.stringify(variant.keys)}|${target.method}`
        const known = out.get(id)
        if (known) {
          if (known.kind === 'f') {
            merge(known, variant, variant.exact)
            if (variant.signature) known.signature = variant.signature
          }
          continue
        }
        const key: OperandPlanKey & { kind: 'f' } = {
          ...base,
          id,
          kind: 'f',
          function: target.function,
          keys: variant.keys,
          method: target.method,
          exact: variant.exact,
          ...(variant.signature ? { signature: variant.signature } : {}),
        }
        merge(key, variant, variant.exact)
        out.set(id, key)
      }
    }
  }
  return [...out.values()].sort(byId)
}

// ---------------------------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------------------------

const q = encodeURIComponent

/** The query parameters PostgREST reads by name: a column called like one can't be probed with `column=is.null`. */
const RESERVED_PARAMS: ReadonlySet<string> = new Set([
  'select',
  'order',
  'limit',
  'offset',
  'columns',
  'on_conflict',
  'and',
  'or',
  'not',
])

/**
 * The parameters that validate `operand`: its `is.null` filter, which resolves the column, and for an `.order()`
 * column the `order` parameter, which the planner checks as an order. With a `table` both are the embed's
 * (`table.order`, `table.column`); a related-order column of the embed (`channels(id)`) has no filter, which would read
 * it as a column of the embed: the order alone checks its embed. An order column named like a query parameter
 * (`order`, `limit`, ...) has no filter either, which the planner would read as that parameter (`order=is.null` is a
 * second order): the order alone checks it, and it leaves the column itself to the database.
 */
function operandParams(operand: string, order: boolean, table?: string): string[] {
  const prefix = table === undefined ? '' : `${q(table)}.`
  const params = order ? [`${prefix}order=${q(operand)}.asc`] : []
  const probed = table === undefined || !operand.includes('(')
  if (probed && !(order && RESERVED_PARAMS.has(operand)))
    params.push(`${prefix}${q(operand)}=is.null`)
  return params
}

/**
 * The request the runtime sends for an rpc call: `POST` carries the arguments as a JSON body, `GET` and `HEAD` as query
 * parameters (the planner reads the names, never the values). `operand` adds the `is.null` filter an operand entry is
 * typed from; `order` adds the `order` parameter an order entry is validated by, of the embed `table` (a dotted path)
 * when the column belongs to one.
 */
export function rpcRequestOf(
  call: Pick<RpcPlanKey, 'schema' | 'function' | 'select' | 'keys' | 'method'>,
  operand?: string,
  order?: boolean,
  table?: string
): PlanRequest {
  const params: string[] = []
  if (call.method !== 'POST') for (const k of call.keys) params.push(`${q(k)}=1`)
  if (call.select !== '*') params.push(`select=${q(normalizeSelect(call.select))}`)
  if (operand !== undefined) params.push(...operandParams(operand, order === true, table))
  const url = `/rpc/${q(call.function)}${params.length > 0 ? `?${params.join('&')}` : ''}`
  if (call.method !== 'POST') {
    return { method: call.method, url, headers: { 'Accept-Profile': call.schema } }
  }
  return {
    method: 'POST',
    url,
    headers: { 'Content-Profile': call.schema, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(call.keys.map((k) => [k, null]))),
  }
}

/**
 * The request of an operand: the chain's select with `operand=is.null` (design v5 section 4.2). An `.order()` column
 * adds `order=operand.asc`: the planner rejects an order column that is not an embed of the select or not a to-one
 * one (PGRST108, PGRST118, PGRST100), and the `is.null` filter resolves the column, which an order alone leaves to the
 * database. The column of an order through `referencedTable` is the embed's: `table.order` and `table.column`, where
 * the planner rejects a `table` that is not an embedded resource of the select (PGRST108, as the server does). An
 * order column named like a query parameter (`RESERVED_PARAMS`) gets no `is.null`: it would be read as that parameter.
 */
export function operandRequestOf(key: OperandPlanKey): PlanRequest {
  const order = key.via === 'order'
  if (key.kind === 'f') return rpcRequestOf(key, key.operand, order, key.table)
  const url = `/${q(key.relation)}?select=${q(normalizeSelect(key.select))}&${operandParams(
    key.operand,
    order,
    key.table
  ).join('&')}`
  if (key.kind === 'r') return { method: 'GET', url, headers: { 'Accept-Profile': key.schema } }
  return {
    method: 'PATCH',
    url,
    headers: {
      'Content-Profile': key.schema,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: '{}',
  }
}
