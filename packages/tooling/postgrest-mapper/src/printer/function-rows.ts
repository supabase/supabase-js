import type { QualifiedName, ShapeEmbed } from '@supabase/postgrest-planner'
import type { CallPlan } from './rpc'
import { relationKey } from '../keys'
import type { TracedColumn, TracedFunction } from '../tracer'
import { canonicalType, normalizeType } from './pg-types'
import type { SelectsContext } from './selects-context'

/**
 * What the tracer proved about the rows of the function a call invokes (design v5 §4.3): the rows of an RPC, or of a
 * computed relationship (`select('*, f(*)')`), which calls the function the same way.
 */
export interface FunctionRows {
  /** `SETOF` / `RETURNS TABLE`: false for one row, which can be a null composite expanded to a row of nulls */
  setof: boolean
  /** `STABLE` or `IMMUTABLE`: the function runs on the snapshot of the calling statement */
  snapshot: boolean
  /** The verdict per output column name */
  columns: ReadonlyMap<string, TracedColumn>
  /** The table the rows are those of (`SETOF table`), where the planner hangs the embeds of the rows from */
  table: { schema: string; name: string } | null
}

/**
 * The traced function behind a call: the overload the planner chose (`routine.params`), found among the traced
 * functions of its name by argument names, then by types as `SupabaseDatabase` matches the dump's overloads. `undefined`
 * when the body was not traced or the overload cannot be told.
 */
export function functionRowsOf(
  context: SelectsContext,
  plan: Pick<CallPlan, 'rpc' | 'routine'>
): FunctionRows | undefined {
  const { rpc, routine } = plan
  if (!rpc || !routine) return undefined
  const overloads = context.functions.get(relationKey(rpc.function.schema, rpc.function.name)) ?? []
  const named = overloads.filter(
    (f) =>
      f.argNames.length === routine.params.length &&
      f.argNames.every((n, i) => n === routine.params[i]!.name)
  )
  // compared by type even when one overload has the names: an untraced overload of other types may be the one called
  const typed = named.filter(
    (f) =>
      f.argTypes.length === routine.params.length &&
      f.argTypes.every((t, i) => canonicalType(t) === canonicalType(routine.params[i]!.type))
  )
  const found: TracedFunction | undefined = typed.length === 1 ? typed[0] : undefined
  if (!found) return undefined
  const source = rpc.source
  return rowsOf(
    found,
    source?.kind === 'relation' && !source.view
      ? { schema: source.schema, name: source.name }
      : null
  )
}

/**
 * The traced function behind a computed relationship embed: the overload of the relationship's function whose only
 * argument is the row type of `parent`, the relation the embed hangs from (upstream's computed relationships take
 * exactly one argument). `undefined` when the body was not traced, so its rows stay all nullable.
 */
export function computedRowsOf(
  context: SelectsContext,
  embed: ShapeEmbed,
  parent: QualifiedName
): FunctionRows | undefined {
  const fn = embed.relationship?.kind === 'computed' ? embed.relationship.function : null
  if (!fn) return undefined
  const takesParent = (type: string): boolean => {
    const t = normalizeType(type)
    return t.dims === 0 && t.schema === parent.schema && t.name === parent.name
  }
  const found = (context.functions.get(relationKey(fn.schema, fn.name)) ?? []).filter(
    (f) => f.argTypes.length === 1 && takesParent(f.argTypes[0]!)
  )
  if (found.length !== 1) return undefined
  // the rows are those of the relation the embed reads, a table or a view
  const returned = embed.shape.relation
  return rowsOf(
    found[0]!,
    context.tables.has(relationKey(returned.schema, returned.name)) ? returned : null
  )
}

function rowsOf(found: TracedFunction, table: FunctionRows['table']): FunctionRows {
  return {
    setof: found.setof,
    snapshot: found.snapshot,
    columns: new Map(found.columns),
    table: table && { schema: table.schema, name: table.name },
  }
}
