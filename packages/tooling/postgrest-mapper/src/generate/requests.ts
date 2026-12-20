import type { PlanRequest } from '@supabase/postgrest-planner'
import { operandKey, orderKey, relationKey, selectKey } from '../keys'
import type { CallSignature, RoutineSignature } from '../printer'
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
const MAX_MAYBE_KEYS = 6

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
 * The key sets a call with several overloads can serialize that an overload takes, and whether this lists all of them.
 *
 * The call carries the keys written for sure and any subset of `maybe`, the keys whose value may be `undefined` and so
 * be dropped from the request. An overload selects a key set `K` when `required <= K <= required + optional`, or
 * whatever `K` is when it takes the whole body. So a maybe-key that the overload requires is sent whenever it is
 * selected, one it does not take is dropped whenever it is selected, and only its optional keys that may be absent
 * vary: the sets are the overload's fixed keys plus any subset of those. Only these are planned (any other subset
 * selects no overload, an error that is not planned for a guessed key set either), so the bound counts the keys that
 * vary, not the keys the scanner could not prove defined. With `MAX_MAYBE_KEYS + 1` varying keys the one tail key is
 * sent or absent next to every subset of the first ones: every key set, so `complete`. Precision loss: with more than
 * that the first ones vary and the rest are all sent or all absent, plus every set that omits one key (`complete` is
 * false); a call that sends some of the later ones and leaves out two or more of the others is not planned.
 *
 * Where that bound is reached, the sets are also the ones planned with only the keys of a treatment of `prior` varying, the
 * others sent (`Sent.prior`: what a member read out of a held object, or a value with a `toJSON`, was planned as before
 * round 43, and the data properties of an object whose accessor withholds its proof), so such a key that is now a
 * maybe-key does not displace the sets an established strict consumer needs. The keys of a treatment vary independently of
 * one another, as `maybe` does, and each treatment is bounded as `maybe` is (at most `MAX_MAYBE_KEYS + 1` varying keys are
 * all listed, so the treatments add at most a few enumerations). Precision loss: those treatments are planned though the
 * key may be absent, and only at the bound (a prior key never makes a set that is listed less complete).
 */
function serializedKeySets(
  literal: readonly string[],
  maybe: readonly string[],
  signatures: readonly RoutineSignature[],
  prior?: readonly (readonly string[])[]
): { sets: string[][]; complete: boolean } {
  const all = keySetsOf(literal, maybe, signatures)
  if (!all.bounded || !prior) return all
  return {
    sets: [...all.sets, ...prior.flatMap((vary) => keySetsOf(literal, vary, signatures).sets)],
    complete: all.complete,
  }
}

function keySetsOf(
  literal: readonly string[],
  maybe: readonly string[],
  signatures: readonly RoutineSignature[]
): { sets: string[][]; complete: boolean; bounded: boolean } {
  const absent = maybe.filter((k) => literal.includes(k))
  const sure = literal.filter((k) => !absent.includes(k))
  const sets: string[][] = []
  let complete = true
  let bounded = false
  for (const s of signatures) {
    if (!s.body && !sure.every((k) => s.required.includes(k) || s.optional.includes(k))) continue
    const need = s.body ? [] : s.required.filter((k) => !sure.includes(k))
    if (!need.every((k) => absent.includes(k))) continue
    const vary = absent.filter((k) => !need.includes(k) && (s.body || s.optional.includes(k)))
    const fixed = [...sure, ...need]
    const head = vary.slice(0, MAX_MAYBE_KEYS)
    const tail = vary.slice(MAX_MAYBE_KEYS)
    sets.push(...subsetsOf([...fixed, ...tail], head))
    if (tail.length > 0) {
      bounded = true
      // one tail key is fully enumerated (sent or absent next to every subset of the head); more are not
      if (tail.length > 1) complete = false
      sets.push(...subsetsOf(fixed, head))
      for (const k of vary) sets.push([...fixed, ...vary.filter((v) => v !== k)].sort())
    }
  }
  return { sets, complete, bounded }
}

/**
 * The key sets to plan for an rpc target. A function with one overload is planned at the two ends of its signature,
 * its required keys and all of its keys, whatever the call passes; a literal key set outside that range (which no
 * overload takes) is planned as written, to say why. A function with several overloads is planned per key set, as
 * PostgREST picks the overload by it: the key set as written, and every other key set the call can serialize that an
 * overload takes (`serializedKeySets`: the keys it carries for sure plus any subset of `maybe`, the keys whose value may
 * be `undefined`; the consumer looks up the same sets); an unknown key set per overload, its required keys plus every
 * subset of its optional ones. Whether the overloads a key may stand for are optional says nothing about the call: a
 * key written with a literal value is always sent. Only the set with every key is exact (a smaller one is a guess that
 * need not match any overload).
 */
export function variantsOf(
  keys: readonly string[] | null,
  signatures: readonly RoutineSignature[],
  maybe: readonly string[] = [],
  prior?: readonly (readonly string[])[]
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
    for (const set of serializedKeySets(literal, maybe, signatures, prior).sets)
      add({ keys: set, exact: set.length === literal.length })
  }
  return [...seen.values()].sort((a, b) => {
    const x = JSON.stringify(a.keys)
    const y = JSON.stringify(b.keys)
    return x < y ? -1 : x > y ? 1 : 0
  })
}

/**
 * Whether `variantsOf` lists every key set a call can serialize that an overload takes. A function with one overload
 * answers the same whatever the key set (a set outside its signature is an error), so its ends say it all. With
 * several overloads the answer depends on the key set: an unknown key set is listed per overload, which needs each to
 * have at most `MAX_MAYBE_KEYS` optional keys and none to take the whole body; a key set written as an object literal
 * is listed unless an overload has more than `MAX_MAYBE_KEYS + 1` keys that vary (`serializedKeySets`).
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
    : serializedKeySets(keys, maybe, signatures).complete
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
  /** The key set is an end of the signature of the function's only overload (`CallVariant`) */
  signature?: CallSignature
  /** How many schemas the chain could be in */
  schemaCount: number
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
 * `exact`, so a failed plan of it is dropped like the ones of a guessed key set.
 */
export function planRpcOf(scan: ScanResult, signatures: Signatures): RpcPlanKey[] {
  const out = new Map<string, RpcPlanKey>()
  const add = (
    target: Pick<FunctionTarget, 'function' | 'keys' | 'maybe' | 'prior' | 'method'> & {
      schemas: string[]
    },
    schema: string,
    select: string,
    guessed: boolean
  ): void => {
    const overloads = signatures.get(relationKey(schema, target.function))
    if (!overloads) return
    for (const variant of variantsOf(target.keys, overloads, target.maybe, target.prior)) {
      const id = callIdOf(
        { schema, function: target.function, keys: variant.keys, method: target.method },
        select
      )
      const exact = variant.exact && !guessed
      const known = out.get(id)
      if (known) {
        known.exact ||= exact
        continue
      }
      out.set(id, {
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
      })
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
      const seen = new Map<string, Pick<FunctionTarget, 'keys' | 'maybe' | 'prior' | 'method'>>()
      for (const { target } of scan.selects) {
        if (target.kind !== 'f' || target.function !== name) continue
        if (target.schemas !== 'exposed' && !target.schemas.includes(schema)) continue
        seen.set(JSON.stringify([target.keys, target.maybe, target.prior, target.method]), target)
      }
      // none seen (the call is in another file than the helper): the function as any of its overloads takes it
      const calls = seen.size > 0 ? [...seen.values()] : [{ keys: null, method: 'POST' as const }]
      for (const { keys, maybe, prior, method } of calls) {
        add(
          { function: name, keys, maybe, prior, method, schemas: pair.schemas },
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
      signature?: CallSignature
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
      for (const variant of variantsOf(target.keys, overloads, target.maybe, target.prior)) {
        const id = `rpcop|${entry}|${JSON.stringify(variant.keys)}|${target.method}`
        const known = out.get(id)
        if (known) {
          if (known.kind === 'f') {
            known.exact ||= variant.exact
            if (variant.signature) known.signature = variant.signature
          }
          continue
        }
        out.set(id, {
          ...base,
          id,
          kind: 'f',
          function: target.function,
          keys: variant.keys,
          method: target.method,
          exact: variant.exact,
          ...(variant.signature ? { signature: variant.signature } : {}),
        })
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
