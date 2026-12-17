import type { QualifiedName, ShapeEmbed } from '@supabase/postgrest-planner'
import type { CallPlan } from './rpc'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import type { TracedColumn, TracedFunction } from '../tracer'
import { normalizeType, sameType } from './pg-types'
import { NO_FLOOR, type NullFloor } from './overrides'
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
  const source = rpc.source
  return rowsOf(
    context,
    tracedFunction(context, rpc.function, routine.params),
    source?.kind === 'relation' && !source.view
      ? { schema: source.schema, name: source.name }
      : null,
    routineOfCall(context.routines, plan)
  )
}

/**
 * The traced function of an overload by its arguments (`params`: names and types), found among the traced functions of
 * its name by argument names, then by types as `SupabaseDatabase` matches the dump's overloads.
 */
function tracedFunction(
  context: SelectsContext,
  fn: { schema: string; name: string },
  params: readonly { name: string; type: string }[]
): TracedFunction | undefined {
  const overloads = context.functions.get(relationKey(fn.schema, fn.name)) ?? []
  const named = overloads.filter(
    (f) => f.argNames.length === params.length && f.argNames.every((n, i) => n === params[i]!.name)
  )
  // compared by type even when one overload has the names: an untraced overload of other types may be the one called
  const typed = named.filter(
    (f) =>
      f.argTypes.length === params.length &&
      f.argTypes.every((t, i) => sameType(t, params[i]!.type))
  )
  return typed.length === 1 ? typed[0] : undefined
}

/**
 * The rows of an overload as `Functions[...]['Returns']` prints them: the same trace-backed rows as a call of it
 * (`functionRowsOf`), found by the overload itself, not by what the planner said of a call.
 */
export function routineRowsOf(
  context: SelectsContext,
  descriptor: RoutineDescriptor
): FunctionRows | undefined {
  const { schema, name } = descriptor.signature
  return rowsOf(
    context,
    tracedFunction(context, { schema, name }, descriptor.args),
    null,
    descriptor
  )
}

/**
 * The columns a declaration may name for a column of the rows of a function, the first that has one winning: the
 * column of the relation the function returns (`exposed`) when the trace found the body read it through that very
 * relation, a view, and the stored column the trace found it is unchanged. A declaration about the view's column says
 * what its query leaves, and the rows of a body that read the stored column some other way, the table below the view
 * or another view, need not satisfy that query: the same stored column is no evidence of the view.
 */
export function declarableBy(exposed: ColumnRef | undefined, traced: TracedColumn): ColumnRef[] {
  const through =
    exposed !== undefined &&
    traced.via !== undefined &&
    columnKey(traced.via) === columnKey(exposed)
  return [...(through ? [exposed] : []), ...(traced.source ? [traced.source] : [])]
}

/**
 * What the rows of a function leave of the NULL of a column (`nullable`), and what is left of it once the NULL the file
 * declares away is gone (`floor`): a declaration lowers `nullable` to `floor`, no further. A single composite can be a
 * null one, expanded to a row of nulls: every field of it is nullable whatever the trace says, whoever declares it. In a
 * set, a declaration about a stored column removes the column's own NULL when the trace found every NULL of it belongs to
 * that column, the view's own (`viewNull`) for the column of the view the body read, the stored column's (`storedNull`)
 * for the table's: `floor.column`. A declaration about the function's field itself is the file's word for the field, so
 * it removes whatever the data makes NULL (a stored column's, an aggregate over no row, a strict operator over a NULL
 * operand): `floor.field`. What the query makes stays for both, a NULL it makes itself (`queryNull`) among it, whether
 * the column is tied to a stored one or not. `refs` are the columns that may declare it (`declarableBy`), the first the
 * file declares winning. A column the trace has no verdict on is nullable, and has no NULL the query is known to add.
 */
export function rowNulls(
  overrides: { declares(ref: ColumnRef): boolean },
  refs: readonly ColumnRef[],
  traced: TracedColumn | undefined,
  rows: FunctionRows | undefined
): { nullable: boolean; floor: NullFloor } {
  if (!traced) return { nullable: true, floor: NO_FLOOR }
  const winner = refs.find((ref) => overrides.declares(ref))
  const own =
    winner !== undefined && traced.via !== undefined && columnKey(winner) === columnKey(traced.via)
      ? traced.viewNull
      : traced.storedNull
  const nullable = !rows?.setof || traced.nullable
  return {
    nullable,
    floor: {
      column: own ? !rows?.setof : nullable,
      field: !rows?.setof || traced.queryNull !== undefined,
    },
  }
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
