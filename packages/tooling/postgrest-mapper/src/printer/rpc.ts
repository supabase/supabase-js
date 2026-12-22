import type { PlanFilter, PlanForm, ResultShape, RpcInfo } from '@supabase/postgrest-planner'
import type { RpcMethod } from '../types'
import type { Application } from './overrides'
import { functionRowsOf } from './function-rows'
import { quote, quoteDouble } from './literal'
import { jsonExpr, jsonNullType, readsText } from './json-path'
import {
  leavesOutNullDefault,
  resultRowType,
  routineOfCall,
  type CallRange,
  type CallSignature,
  type RoutineDescriptor,
  type ValueResult,
} from './routines'
import type { SelectsContext } from './selects-context'
import {
  EntryError,
  SET_FUNCTION_REASON,
  columnKeyOf,
  derivedType,
  operandValueOf,
  orNull,
  printEmbeds,
  printResultShape,
  printSources,
  tuple,
} from './selects'
import type { RawEntry } from './selects'

// ---------------------------------------------------------------------------------------------------------------
// What the planner said about one call, and how it is stored
// ---------------------------------------------------------------------------------------------------------------

/** The overload the planner chose, from `routine.params`: what tells it apart from the others of its name. */
export interface CallRoutine {
  params: { name: string; type: string }[]
}

/** The parts of a successful plan of an RPC call (or of an operand request) the printer reads. */
export interface CallPlan {
  form: PlanForm | null
  shape: ResultShape | null
  rpc: RpcInfo | null
  /** `null` when the planner did not say */
  routine: CallRoutine | null
  filters: PlanFilter[]
  degraded: string[]
}

/** A plan, or the planner's rejection of the request. */
export type CallOutcome = { plan: CallPlan } | { error: string }

/** One (key set, method) of an entry: what the consumer's dispatch picks by. */
export interface RpcCall {
  keys: readonly string[]
  method: RpcMethod
  outcome: CallOutcome
  /**
   * The key set is an end of the signature of the function's only overload: when the calls of both ends of a method
   * agree, one call stands for every key set between them
   */
  signature?: CallSignature
  /** The plan of the same call with select `*`, where `source` comes from. Not needed for a `*` entry */
  star?: CallOutcome | undefined
}

/**
 * A range of the key sets of an entry's calls (`CallRange`) by one method, and the call of a key set of it the planner
 * dispatched to its overload, which answers for every key set of the range. `undefined`: none did, so the range answers
 * opaquely (`dynamic: true`, an unknown result that is never rejected).
 */
export interface RpcRange {
  range: CallRange
  method: RpcMethod
  call: RpcCall | undefined
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `PlanSuccess.routine` (untyped in the planner) as the parameters of the overload. `null` when it does not say. */
export function callRoutineOf(routine: unknown): CallRoutine | null {
  if (!isRecord(routine) || !Array.isArray(routine['params'])) return null
  const params: CallRoutine['params'] = []
  for (const p of routine['params']) {
    if (!isRecord(p) || typeof p['name'] !== 'string' || typeof p['type'] !== 'string') return null
    params.push({ name: p['name'], type: p['type'] })
  }
  return { params }
}

// ---------------------------------------------------------------------------------------------------------------
// `calls`
// ---------------------------------------------------------------------------------------------------------------

/** A call the printer cannot type; the message is the call's `error`. */
class CallError extends Error {}

const keysType = (keys: readonly string[]): string =>
  keys.length === 0 ? 'never' : keys.map(quote).join(' | ')

const byCall = (a: { keys: readonly string[]; method: string }, b: typeof a): number => {
  const x = a.keys.join('\0')
  const y = b.keys.join('\0')
  return x < y ? -1 : x > y ? 1 : a.method < b.method ? -1 : a.method > b.method ? 1 : 0
}

/** A call with the members that follow its key set, printed. */
interface PrintedCall {
  keys: readonly string[]
  method: RpcMethod
  signature?: CallSignature | undefined
  tail: string[]
  /** What the declarations changed in the members of `tail` */
  applied: Application[]
}

/** A call as the dispatch lists it: the members that tell it apart, then its answer. */
interface DispatchedCall {
  head: string[]
  tail: string[]
  applied: Application[]
}

/**
 * The calls in a stable order: the named key sets, then the calls of a signature, which answer for every key set
 * between their required and allowed keys. The consumer tests each call on its own (`PickCall`, `PickSig`; at most one
 * matches, as there is one call per key set and method and one signature per method), so the order decides nothing and
 * the number of calls is no limit. Those are the ends of a function's only overload, planned alone: they stand as one
 * call per method when their answers agree (an unnamed json or jsonb parameter of a POST takes any key set, so it allows
 * `string`), and stay the key sets they are when not. Each is the members that tell the call apart (`allowed`, or
 * `keys`, and `method`), then the answer.
 */
function dispatchOrder(calls: readonly PrintedCall[]): DispatchedCall[] {
  const named: PrintedCall[] = []
  const bySignature = new Map<RpcMethod, PrintedCall[]>()
  for (const call of calls) {
    if (!call.signature) named.push(call)
    else bySignature.set(call.method, [...(bySignature.get(call.method) ?? []), call])
  }
  const signed: (DispatchedCall & { method: RpcMethod })[] = []
  for (const [method, group] of bySignature) {
    const first = group[0]!
    const signature = first.signature!
    if (group.every((call) => JSON.stringify(call.tail) === JSON.stringify(first.tail))) {
      const body = signature.body && method === 'POST'
      signed.push({
        method,
        head: [
          `allowed: ${body ? 'string' : keysType(signature.allowed)}`,
          `method: ${quote(method)}`,
        ],
        tail: first.tail,
        applied: first.applied,
      })
    } else named.push(...group)
  }
  // the key sets a body call answers for are not worth a call of their own when the answer is the same
  const covered = (call: PrintedCall): boolean =>
    call.method === 'POST' &&
    signed.some(
      (s) =>
        s.method === 'POST' &&
        s.head[0] === 'allowed: string' &&
        JSON.stringify(s.tail) === JSON.stringify(call.tail)
    )
  return [
    ...named
      .filter((call) => !covered(call))
      .sort(byCall)
      .map((call) => ({
        head: [`keys: ${keysType(call.keys)}`, `method: ${quote(call.method)}`],
        tail: call.tail,
        applied: call.applied,
      })),
    ...signed.sort((a, b) => (a.method < b.method ? -1 : a.method > b.method ? 1 : 0)),
  ]
}

/**
 * The row of a scalar form, for one value and for each element of a set: `T | null`, unless the tracer proved the
 * routine never returns NULL (`RoutineResult.nullable`, the field `Returns` of the database type reads too). `void` is
 * sent as `null`.
 */
function scalarRow(
  context: SelectsContext,
  routine: RoutineDescriptor,
  result: ValueResult,
  keys: readonly string[] | undefined
): string {
  if (result.kind === 'void') return 'null'
  const row = resultRowType(result, context.types)
  // what the overrides file declares of the result: its value, or that it is never NULL, which holds of the calls that
  // send every argument that defaults to NULL. A call of a key set that leaves one out (the `{}` an unnamed json
  // overload admits) sends NULL: the one overload of a function is planned at the ends of its signature, which its
  // typed calls do not take (`keys` is `undefined`)
  const sendsNull =
    keys !== undefined && leavesOutNullDefault(routine, (a) => keys.includes(a.name))
  const declared = context.overrides.returned(routine.signature.id, row, result.nullable, sendsNull)
  if (declared) return declared.nullable ? orNull(declared.value) : declared.value
  return result.nullable ? orNull(row) : row
}

const CALL_INDENT = '          '

/** The planner's own reasons for a degraded call (` (media-handler:public.f)`), to say why there is no result. */
const degradedNotes = (plan: CallPlan): string =>
  plan.degraded.length ? ` (${plan.degraded.join(', ')})` : ''

function callMembers(
  context: SelectsContext,
  select: string,
  plan: CallPlan,
  star: CallOutcome | undefined,
  keys: readonly string[] | undefined
): string[] {
  if (
    plan.form !== 'single-scalar' &&
    plan.form !== 'setof-scalar' &&
    plan.form !== 'rowset' &&
    plan.form !== 'single-composite'
  ) {
    throw new CallError(`the planner returned no result form for this call${degradedNotes(plan)}`)
  }
  // the overload the planner chose, whose result the database type prints too: both say the same form
  const routine = routineOfCall(context.routines, plan)
  if (routine && routine.result.form !== plan.form) {
    throw new CallError(
      `the planner reports the form ${plan.form} for ${routine.signature.id}, which the catalog says is ${routine.result.form}`
    )
  }
  if (plan.form === 'single-scalar' || plan.form === 'setof-scalar') {
    if (!routine || routine.result.kind === 'table') {
      throw new CallError('the planner did not say which function overload the call is')
    }
    const form = plan.form === 'single-scalar' ? "'single-scalar'" : "'rows'"
    // Only `*` is the scalar the function returns. Any other select item (the planner has no columns to resolve it
    // against) may change its value (`pgrst_scalar:pgrst_scalar->>missing` is NULL), its name, and so the wire shape
    // of `single()`: it is printed `unknown`, which also drops the declared result and the proven non-null. Precision
    // loss, as for a dynamic select. A set of scalars keeps its marker with `one: unknown`: the row `single()` answers is
    // unproven too, which a cast of the element (`cast<number>().single()`) does not prove.
    if (select !== '*') {
      return [
        `form: ${form}`,
        'row: unknown',
        ...(plan.form === 'setof-scalar' ? ['scalar: true', 'one: unknown'] : []),
        'source: never',
      ]
    }
    // `scalar`: a set of scalars. The singular handler of PostgREST unwraps its `pgrst_scalar` column for one scalar
    // only, so `single()` answers the set's one row as `{ pgrst_scalar: value }`
    return [
      `form: ${form}`,
      `row: ${scalarRow(context, routine, routine.result, keys)}`,
      ...(plan.form === 'setof-scalar' ? ['scalar: true'] : []),
      'source: never',
    ]
  }
  if (!plan.shape)
    throw new CallError(`the planner returned no result shape for this call${degradedNotes(plan)}`)
  const rows = functionRowsOf(context, plan)
  const printed = printResultShape(
    context,
    plan.shape,
    plan.degraded,
    rows,
    plan.rpc?.function.schema,
    plan.rpc !== undefined
  )
  // what the declarations changed in the members of the row, the ones a later member of the same name replaced aside
  context.overrides.record(printed.applied)
  const members = [
    `form: ${plan.form === 'rowset' ? "'rows'" : "'single-row'"}`,
    `row: ${printed.row}`,
  ]
  // `source`: the unprojected row and the columns a filter fact on it reaches
  let starPrinted: ReturnType<typeof printResultShape> | undefined
  if (select === '*') starPrinted = printed
  else if (star && 'plan' in star && star.plan.shape) {
    starPrinted = printResultShape(
      context,
      star.plan.shape,
      star.plan.degraded,
      functionRowsOf(context, star.plan),
      star.plan.rpc?.function.schema,
      star.plan.rpc !== undefined
    )
  }
  // for a `*` select the source is the row: it is recorded once
  if (starPrinted && starPrinted !== printed)
    context.overrides.record(starPrinted.applied, ['source'])
  members.push(
    starPrinted
      ? `source: { row: ${starPrinted.row}; sources: ${printSources(starPrinted.sources)} }`
      : 'source: never'
  )
  if (select !== '*') {
    if (printed.sources.length > 0) members.push(`sources: ${printSources(printed.sources)}`)
    if (printed.embeds.length > 0) {
      members.push(`embeds: ${printEmbeds(printed.embeds, CALL_INDENT)}`)
    }
  }
  return members
}

/**
 * Why the SDK cannot call `routine` with the method of `call`, when it cannot: a VARIADIC argument or a body is POST
 * only, whatever the volatility (`RoutineDescriptor.methods`). It holds whatever the planner said of the result, so a
 * range no plan reached keeps it (`opaqueTail`).
 */
function methodRefusal(
  routine: RoutineDescriptor | undefined,
  call: Pick<RpcCall, 'keys' | 'method'>
): string | undefined {
  // except that a GET or HEAD without a key matches PostgREST's empty key set before its POST-only body fallback, and
  // calls an unnamed body parameter that has a default value with an empty JSONB argument (`REST/Plan.hs`)
  const emptyRead =
    call.keys.length === 0 &&
    routine?.transport.body != null &&
    routine.args[0]?.hasDefault === true
  return routine && !emptyRead && !routine.methods.includes(call.method)
    ? `${routine.signature.id} cannot be called with ${call.method}`
    : undefined
}

/** The members after the key set of a call: its answer, or why it has none. */
function tailOf(
  context: SelectsContext,
  select: string,
  call: RpcCall
): { tail: string[]; applied: Application[] } {
  const outcome = call.outcome
  if ('error' in outcome) return { tail: [`error: ${quoteDouble(outcome.error)}`], applied: [] }
  const refused = methodRefusal(routineOfCall(context.routines, outcome.plan), call)
  if (refused) return { tail: [`error: ${quoteDouble(refused)}`], applied: [] }
  try {
    const { value, applied } = context.overrides.capture(() =>
      callMembers(context, select, outcome.plan, call.star, call.signature ? undefined : call.keys)
    )
    return { tail: value, applied }
  } catch (error) {
    if (error instanceof EntryError) {
      return {
        tail: [`error: ${quoteDouble(`unresolved select item ${error.message}`)}`],
        applied: [],
      }
    }
    if (error instanceof CallError)
      return { tail: [`error: ${quoteDouble(error.message)}`], applied: [] }
    throw error
  }
}

/**
 * The answer of a range no planned key set reached: opaque (`dynamic: true`, an unknown result that is never rejected),
 * but for the method its overload cannot be called with, which does not depend on the result.
 */
function opaqueTail(
  { range, method }: RpcRange,
  context: SelectsContext
): ReturnType<typeof tailOf> {
  const routine = [...context.routines.values()]
    .flat()
    .find((r) => r.signature.id === range.overload)
  const refused = methodRefusal(routine, { keys: range.lo, method })
  return { tail: [refused ? `error: ${quoteDouble(refused)}` : 'dynamic: true'], applied: [] }
}

/**
 * Records what the declarations changed in the calls the dispatch lists, each in the call it is in: the calls it drops
 * (the key sets a body call answers for, the signature calls that collapse into one) are not in the output.
 */
function recordCalls(context: SelectsContext, calls: readonly DispatchedCall[]): void {
  for (const call of calls)
    context.overrides.record(call.applied, [], `calls[${call.head.join('; ')}]`)
}

/**
 * The members that tell a range apart: the ends of its key sets, the method, the overload (two ranges a key set lies in
 * that name different overloads are an ambiguous call) and whether it is the body fallback, which the consumer tries
 * after the overloads that take a key set by its names (`PickAll`). The answer follows
 */
const rangeHead = ({ range, method }: Pick<RpcRange, 'range' | 'method'>): string[] => [
  `range: [${keysType(range.lo)}, ${keysType(range.hi)}]`,
  `method: ${quote(method)}`,
  `overload: ${quote(range.overload)}`,
  ...(range.bodyFallback ? ['bodyFallback: true'] : []),
]

/** Ranges in a stable order, after the calls of key sets (the consumer tries a key set's own call first) */
const byHead = (a: { head: string[] }, b: { head: string[] }): number => {
  const x = a.head.join('; ')
  const y = b.head.join('; ')
  return x < y ? -1 : x > y ? 1 : 0
}

function printBlock(call: { head: string[]; tail: string[] }): string {
  const members = [...call.head, ...call.tail]
  return `        {\n${members.map((m) => `${CALL_INDENT}${m}`).join('\n')}\n        },`
}

/**
 * The `SupabaseSelects` entry of an RPC chain with select `select` (`{ calls }`, design v5 §5.2): one call per
 * (key set, method) the project sends, or per method for a function with one overload, in a stable order. For a `*` select the call carries `source`; for a projected
 * one also its own `sources` and `embeds`. Then one per range (`RpcRange`), answered as its call is for the range's
 * smallest key set: a STRICT function that a call leaving out an argument that defaults to NULL may answer NULL for is
 * typed so when any key set of the range leaves it out (`scalarRow`). `undefined` without calls.
 */
export function printRpcEntry(
  context: SelectsContext,
  key: string,
  select: string,
  calls: readonly RpcCall[],
  ranges: readonly RpcRange[] = []
): RawEntry | undefined {
  if (calls.length === 0 && ranges.length === 0) return undefined
  const blocks = context.overrides.within(
    `select ${key}`,
    () => {
      const listed = [
        ...dispatchOrder(calls.map((call) => ({ ...call, ...tailOf(context, select, call) }))),
        ...ranges
          .map((r) => ({
            head: rangeHead(r),
            ...(r.call
              ? tailOf(context, select, { ...r.call, keys: r.range.lo })
              : opaqueTail(r, context)),
          }))
          .sort(byHead),
      ]
      recordCalls(context, listed)
      return listed.map(printBlock)
    },
    key
  )
  return { key, body: `      calls: [\n${blocks.join('\n')}\n      ]` }
}

// ---------------------------------------------------------------------------------------------------------------
// `SupabaseOperands`
// ---------------------------------------------------------------------------------------------------------------

/**
 * An entry of `SupabaseOperands`: a relation's has one outcome, an RPC's one per call. `order` marks the entry of an
 * `.order()` column, which only says whether the column is accepted.
 */
export type OperandInput =
  | { key: string; operand: string; outcome: CallOutcome; order?: true }
  | {
      key: string
      operand: string
      calls: readonly {
        keys: readonly string[]
        method: RpcMethod
        outcome: CallOutcome
        signature?: CallSignature
      }[]
      /** The ranges of the calls (`RpcRange`), each with the outcome of its call; `undefined` answers opaquely */
      ranges?: readonly { range: CallRange; method: RpcMethod; outcome: CallOutcome | undefined }[]
      order?: true
    }

type OperandType =
  | {
      type: string
      embed?: string[]
      kind?: 'embed'
      expr?: string
      jnull?: string
      removes?: true
    }
  | { ok: true; removes?: true }
  | { error: string }

/** The columns every table has and PostgREST's catalog doesn't list. */
const SYSTEM_COLUMNS: ReadonlySet<string> = new Set([
  'ctid',
  'xmin',
  'xmax',
  'cmin',
  'cmax',
  'tableoid',
])
/**
 * The type a filter on `operand` compares against, from the planner's `filters` of the `is.null` request. `what` names
 * the use of the column in a failure.
 */
function operandTypeOf(
  context: SelectsContext,
  plan: CallPlan,
  operand: string,
  what: 'filter' | 'order column' = 'filter'
): OperandType {
  const filter = plan.filters[0]
  if (!filter) return { type: 'unknown' }
  if (filter.kind === 'embed') return { type: 'unknown', embed: filter.tested, kind: 'embed' }
  const embed = filter.embed.length > 0 ? { embed: filter.embed } : {}
  const prov = filter.provenance
  if (prov.kind === 'unresolved') {
    // without a catalog (or for a scalar function) the planner cannot tell a missing column from a computed one; nor
    // can it place what its catalog leaves out but PostgreSQL accepts: the system columns, and for an order a computed
    // field that returns a set (`function public.f returns a set`; a filter on it is rejected in WHERE)
    const unknowable =
      plan.degraded.some((d) => d.startsWith('computed-field:') || d.startsWith('rpc-columns:')) ||
      prov.reason === 'the function returns a scalar' ||
      SYSTEM_COLUMNS.has(filter.column) ||
      (what === 'order column' && SET_FUNCTION_REASON.test(prov.reason))
    // an order by a computed field that returns a set (or may: the catalog does not tell) removes the row of the embed it
    // orders when the set is empty, which a consumer has to know to keep that embed nullable (the order of the root
    // removes no embed)
    const removes =
      what === 'order column' &&
      filter.embed.length > 0 &&
      (SET_FUNCTION_REASON.test(prov.reason) ||
        plan.degraded.some((d) => d.startsWith('computed-field:')))
    if (unknowable)
      return { type: 'unknown', ...embed, ...(removes ? { removes: true as const } : {}) }
    return { error: `unresolved ${what} \`${operand}\`: ${prov.reason}` }
  }
  // what a select of the column returns, without its NULL: through the traces and the declarations of the column or of
  // the function whose rows it is
  const rows = plan.rpc ? functionRowsOf(context, plan) : undefined
  const type =
    operandValueOf(
      context,
      filter,
      plan.shape,
      plan.degraded,
      rows,
      plan.rpc?.function.schema ?? plan.shape?.relation.schema,
      plan.rpc !== undefined
    ) ?? 'unknown'
  // what a fact on the column reaches: a root path over a stored column only (a function's rows are not one)
  if (
    prov.kind !== 'plain' ||
    prov.functionRows === true ||
    filter.jsonPath.length === 0 ||
    filter.embed.length > 0
  ) {
    return { type, ...embed }
  }
  const k = columnKeyOf(context, prov.source)
  const ofType = context.overrides.type(
    prov.source,
    'read',
    derivedType(context, k.column, filter.pgType ?? 'jsonb'),
    k.nullable ?? filter.nullable
  )
  const expr = { expr: jsonExpr(prov.source.column, filter.jsonPath) }
  // an `IS NOT NULL` on a `->` path keeps a JSON `null` (it only removes a missing member): the type says whether there is one
  return readsText(filter.jsonPath)
    ? { type, ...expr }
    : { type, ...expr, jnull: jsonNullType(context.importFrom, ofType, filter.jsonPath) }
}

/**
 * Whether the `is.null` probe of an order operand resolved it to a column that removes no row: the one filter of the
 * request is on a plain column (or a system column) and the operand is one term. The order of an embed is validated by
 * that probe alone, and an order term that is a set-returning computed field removes the row of its embed when the
 * set is empty. Where the probe is absent (an operand named like a query parameter, a related order), resolves an
 * embed (a function that is also a computed relationship, `get_user_messages(id)` next to the order by it) or
 * cannot establish every term (`a,b` is one filter on a name that is no column), the order may be that function.
 * Precision loss, on purpose: a related order (`channels(id)`) and a system column it cannot tell are not told apart
 * from a function here, and the embed they order stays nullable.
 */
function probeEstablishesOrder(plan: CallPlan, operand: string): boolean {
  const filter = plan.filters[0]
  if (!filter || filter.kind === 'embed' || operand.includes(',')) return false
  return filter.provenance.kind !== 'unresolved'
}

function operandOutcome(
  context: SelectsContext,
  operand: string,
  outcome: CallOutcome,
  order: boolean,
  embedOrder: boolean
): OperandType {
  if ('error' in outcome) return { error: outcome.error }
  const { value: typed, applied } = context.overrides.capture(() =>
    operandTypeOf(context, outcome.plan, operand, order ? 'order column' : 'filter')
  )
  // an order column is accepted or not: the planner validated it as an order, the filter on it resolved the column.
  // The type it resolved is not printed, so what a declaration did to it did not reach the output. The order of an
  // embed (`order@` key) removes rows unless the probe established that it orders by plain columns
  if (order && !('error' in typed)) {
    const removes =
      ('removes' in typed && typed.removes === true) ||
      (embedOrder && !probeEstablishesOrder(outcome.plan, operand))
    return removes ? { ok: true, removes: true } : { ok: true }
  }
  context.overrides.record(applied)
  return typed
}

const operandMembers = (t: OperandType): string[] =>
  'error' in t
    ? [`error: ${quoteDouble(t.error)}`]
    : 'ok' in t
      ? ['ok: true', ...(t.removes ? ['removes: true'] : [])]
      : [
          `type: ${t.type}`,
          ...(t.embed ? [`embed: ${tuple(t.embed)}`] : []),
          ...(t.kind ? [`kind: ${quote(t.kind)}`] : []),
          ...(t.expr ? [`expr: ${quote(t.expr)}`] : []),
          ...(t.jnull ? [`jnull: ${t.jnull}`] : []),
        ]

/**
 * `interface SupabaseOperands { ... }`, indented for `declare global { ... }`, entries sorted by key (the first of a
 * key repeated wins). A relation's entry is `{ type, embed?, kind? }` (`kind: 'embed'` when the filter tests an embed itself) or `{ error }`, `{ ok: true }` (`{ ok: true; removes: true }` for the order of an embed unless its probe resolved a plain column: a computed field that returns a set removes the row of the embed it orders when its set is empty) or `{ error }` for an
 * `.order()` column (the key starts with `order|` or `order@`); an RPC's is `{ calls }` matched by the same dispatch as the call.
 * Empty without entries.
 */
export function printOperands(context: SelectsContext, entries: readonly OperandInput[]): string {
  const sorted = [...entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const seen = new Set<string>()
  const blocks: string[] = []
  for (const entry of sorted) {
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    if ('calls' in entry && entry.calls.length === 0 && !entry.ranges?.length) continue
    blocks.push(
      context.overrides.within(`operand ${entry.key}`, () => printOperand(context, entry))
    )
  }
  if (blocks.length === 0) return ''
  return `  interface SupabaseOperands {\n${blocks.join('\n')}\n  }`
}

function printOperand(context: SelectsContext, entry: OperandInput): string {
  if ('calls' in entry) {
    const members = (outcome: CallOutcome) =>
      context.overrides.capture(() =>
        operandMembers(
          operandOutcome(
            context,
            entry.operand,
            outcome,
            entry.order === true,
            entry.key.startsWith('order@')
          )
        )
      )
    const listed = [
      ...dispatchOrder(
        entry.calls.map((call) => {
          const { value, applied } = members(call.outcome)
          return { ...call, tail: value, applied }
        })
      ),
      ...(entry.ranges ?? [])
        .map((r) => {
          const { value, applied } = r.outcome
            ? members(r.outcome)
            : { value: ['dynamic: true'], applied: [] }
          return { head: rangeHead(r), tail: value, applied }
        })
        .sort(byHead),
    ]
    recordCalls(context, listed)
    const lines = listed.map((call) => `        { ${[...call.head, ...call.tail].join('; ')} },`)
    return `    ${quote(entry.key)}: {\n      calls: [\n${lines.join('\n')}\n      ]\n    }`
  }
  const members = operandMembers(
    operandOutcome(
      context,
      entry.operand,
      entry.outcome,
      entry.order === true,
      entry.key.startsWith('order@')
    )
  )
  return `    ${quote(entry.key)}: { ${members.join('; ')} }`
}
