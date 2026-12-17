import type { QualifiedName, ShapeEmbed } from '@supabase/postgrest-planner'
import type { CallPlan } from './rpc'
import { relationKey } from '../keys'
import type { TracedColumn, TracedFunction } from '../tracer'
import { canonicalType, normalizeType } from './pg-types'
import { routineOfCall, routinesOf, type RoutineDescriptor } from './routines'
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
  /**
   * The body was traced. Rows of a function that was not are here only for a function the file declares columns of:
   * `columns` is then empty and says nothing, `setof` and `snapshot` are not the trace's
   */
  traced: boolean
  /** The verdict per output column name */
  columns: ReadonlyMap<string, TracedColumn>
  /** The overload by its signature (`RoutineDescriptor.signature.id`), where the file's declarations of its columns are found */
  routine?: string
  /** The table the rows are those of (`SETOF table`), where the planner hangs the embeds of the rows from */
  table: { schema: string; name: string } | null
}

/**
 * The traced function behind a call: the overload the planner chose (`routine.params`), found among the traced
 * functions of its name by argument names, then by types as `SupabaseDatabase` matches the dump's overloads. `undefined`
 * when the body was not traced or the overload cannot be told, unless the file declares columns of the overload.
 */
export function functionRowsOf(
  context: SelectsContext,
  plan: Pick<CallPlan, 'rpc' | 'routine'>
): FunctionRows | undefined {
  const { rpc, routine } = plan
  if (!rpc || !routine) return undefined
  const descriptor = routineOfCall(context.routines, plan)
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
  const source = rpc.source
  return rowsOf(
    context,
    found,
    source?.kind === 'relation' && !source.view
      ? { schema: source.schema, name: source.name }
      : null,
    descriptor
  )
}

/**
 * The traced function behind a computed relationship embed: the overload of the relationship's function whose only
 * argument is the row type of `parent`, the relation the embed hangs from (upstream's computed relationships take
 * exactly one argument). `undefined` when the body was not traced, so its rows stay all nullable, unless the file
 * declares columns of the function.
 */
export function computedRowsOf(
  context: SelectsContext,
  embed: ShapeEmbed,
  parent: QualifiedName
): FunctionRows | undefined {
  const fn = embed.relationship?.kind === 'computed' ? embed.relationship.function : null
  if (!fn) return undefined
  const found = (context.functions.get(relationKey(fn.schema, fn.name)) ?? []).filter(
    (f) => f.argTypes.length === 1 && takesRow(f.argTypes[0]!, parent)
  )
  // the rows are those of the relation the embed reads, a table or a view
  const returned = embed.shape.relation
  return rowsOf(
    context,
    found.length === 1 ? found[0] : undefined,
    context.tables.has(relationKey(returned.schema, returned.name)) ? returned : null,
    computedRoutine(context, fn, parent)
  )
}

/** Whether `type` is the row type of `relation`. */
function takesRow(type: string, relation: QualifiedName): boolean {
  const t = normalizeType(type)
  return t.dims === 0 && t.schema === relation.schema && t.name === relation.name
}

/**
 * The overload of a function that PostgREST reads as a computed field or relationship of `parent`: the one whose first
 * argument is the row type of `parent`, named or not, and no other is required (`computed`). A computed field may
 * have defaulted arguments after the row; a computed relationship takes the row alone.
 */
export function computedRoutine(
  context: SelectsContext,
  fn: { schema: string; name: string },
  parent: QualifiedName
): RoutineDescriptor | undefined {
  const found = routinesOf(context.routines, fn.schema, fn.name).filter(
    (r) => r.computed && takesRow(r.args[0]!.type, parent)
  )
  return found.length === 1 ? found[0] : undefined
}

/**
 * The rows of a function: what the trace of its body proved, with the overload that has it. Without a trace there are
 * rows only where the file declares columns of the function, for those declarations to find the overload by.
 */
function rowsOf(
  context: SelectsContext,
  found: TracedFunction | undefined,
  table: FunctionRows['table'],
  descriptor: RoutineDescriptor | undefined
): FunctionRows | undefined {
  const routine = descriptor?.signature.id
  if (!found) {
    return routine !== undefined && context.overrides.hasFields(routine)
      ? {
          traced: false,
          setof: descriptor!.result.setof,
          snapshot: false,
          columns: new Map(),
          table: null,
          routine,
        }
      : undefined
  }
  return {
    traced: true,
    setof: found.setof,
    snapshot: found.snapshot,
    columns: new Map(found.columns),
    table: table && { schema: table.schema, name: table.name },
    ...(routine === undefined ? {} : { routine }),
  }
}
