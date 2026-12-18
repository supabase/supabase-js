import type { QualifiedName, ShapeEmbed } from '@supabase/postgrest-planner'
import type { CallPlan } from './rpc'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import { wireFieldsOf, type WireField } from '../schema'
import type { BodyAdaptation, TracedColumn, TracedFunction } from '../tracer'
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
  /**
   * How the trace read the body against the declared result (`TracedFunction.adaptation`): only a `positional` reading
   * proves anything of a column, a whole datum proves none. `unknown` when the body was not traced
   */
  adaptation: BodyAdaptation
  /**
   * The verdict per output column name: a column of the overload's wire the trace has a verdict for, bound by its
   * ordinal (`verdictOf`). A column whose name another has (`WireField.ambiguous`) is not here
   */
  columns: ReadonlyMap<string, TracedColumn>
  /**
   * The names that more than one column of the overload's wire has (`WireField.ambiguous`), each with the type of the
   * column the response presents (the later one) when no other column of that name has the type, else `null`. The planner
   * reaches a column of the rows by its name alone, so a field it reports under such a name is the presented column only
   * where its type says so (`presents`): nothing is proven of, or declared for, any other
   */
  shared: ReadonlyMap<string, string | null>
  /** The overload by its signature (`RoutineDescriptor.signature.id`), where the file's declarations of its columns are found */
  routine?: string
  /** The table the rows are those of (`SETOF table`), where the planner hangs the embeds of the rows from */
  table: { schema: string; name: string } | null
}

/**
 * The rows of the function a call invokes: the overload the planner chose (`routineOfCall`) with the trace of its body.
 * `undefined` when the overload cannot be told, or its body was not traced and the file declares no column of it.
 */
export function functionRowsOf(
  context: SelectsContext,
  plan: Pick<CallPlan, 'rpc' | 'routine'>
): FunctionRows | undefined {
  const { rpc } = plan
  if (!rpc) return undefined
  const source = rpc.source
  return rowsOf(
    context,
    routineOfCall(context.routines, plan),
    source?.kind === 'relation' && !source.view
      ? { schema: source.schema, name: source.name }
      : null
  )
}

/**
 * The rows of an overload as `Functions[...]['Returns']` prints them: the same trace-backed rows as a call of it
 * (`functionRowsOf`), found by the overload itself, not by what the planner said of a call.
 */
export function routineRowsOf(
  context: SelectsContext,
  descriptor: RoutineDescriptor
): FunctionRows | undefined {
  return rowsOf(context, descriptor, null)
}

/**
 * What the trace of a body found of a column of the rows, by the column's ordinal and checked to be the column it was
 * traced as (`undefined` if it is not): bound to the verified wire field, never to a name another column can have.
 */
export function evidenceOf(
  traced: TracedFunction | undefined,
  field: WireField
): TracedColumn | undefined {
  const found = traced?.columns[field.ordinal - 1]
  return found?.ordinal === field.ordinal && found.name === field.name ? found.column : undefined
}

/**
 * What the trace of a body proved of a column of the rows. A column that is `ambiguous` has no proof: nothing proven under
 * a name two columns share is proven of either (what the query makes NULL stays evidence, `evidenceOf`).
 */
export function verdictOf(
  traced: TracedFunction | undefined,
  field: WireField
): TracedColumn | undefined {
  return field.ambiguous ? undefined : evidenceOf(traced, field)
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
  // a whole datum proves no attribute, and a body not read positionally proves none either
  const nullable = !rows?.setof || traced.nullable || rows.adaptation !== 'positional'
  return {
    nullable,
    floor: {
      column: own ? !rows?.setof : nullable,
      field: !rows?.setof || traced.queryNull !== undefined,
    },
  }
}

/**
 * The rows of the function behind a computed relationship embed: the overload of the relationship's function whose only
 * argument is the row type of `parent`, the relation the embed hangs from (upstream's computed relationships take
 * exactly one argument), with the trace of its body. `undefined` when the overload cannot be told, or its body was not
 * traced, so its rows stay all nullable, unless the file declares columns of the function.
 */
export function computedRowsOf(
  context: SelectsContext,
  embed: ShapeEmbed,
  parent: QualifiedName
): FunctionRows | undefined {
  const fn = embed.relationship?.kind === 'computed' ? embed.relationship.function : null
  if (!fn) return undefined
  // the rows are those of the relation the embed reads, a table or a view
  const returned = embed.shape.relation
  return rowsOf(
    context,
    computedRoutine(context, fn, parent, true),
    context.tables.has(relationKey(returned.schema, returned.name)) ? returned : null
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
 * have defaulted arguments after the row; a computed relationship takes the row alone (`relationship`).
 */
export function computedRoutine(
  context: SelectsContext,
  fn: { schema: string; name: string },
  parent: QualifiedName,
  relationship = false
): RoutineDescriptor | undefined {
  const found = routinesOf(context.routines, fn.schema, fn.name).filter(
    (r) => r.computed && takesRow(r.args[0]!.type, parent) && (!relationship || r.args.length === 1)
  )
  return found.length === 1 ? found[0] : undefined
}

/**
 * The rows of a function: what the trace of its body proved, with the overload that has it, bound to the columns of the
 * overload's wire. Without a trace there are rows only where the file declares columns of the function, for those
 * declarations to find the overload by.
 */
function rowsOf(
  context: SelectsContext,
  descriptor: RoutineDescriptor | undefined,
  table: FunctionRows['table']
): FunctionRows | undefined {
  if (!descriptor) return undefined
  const routine = descriptor.signature.id
  const found = context.functions.get(routine)
  const wire = wireFieldsOf(descriptor.output) ?? []
  const shared = sharedNames(wire)
  if (!found) {
    return context.overrides.hasFields(routine)
      ? {
          traced: false,
          setof: descriptor.result.setof,
          snapshot: false,
          adaptation: 'unknown',
          columns: new Map(),
          shared,
          table: null,
          routine,
        }
      : undefined
  }
  const columns = new Map<string, TracedColumn>()
  for (const field of wire) {
    const verdict = verdictOf(found, field)
    if (verdict) columns.set(field.name, verdict)
  }
  return {
    traced: true,
    setof: found.setof,
    snapshot: found.snapshot,
    adaptation: found.adaptation,
    columns,
    shared,
    table: table && { schema: table.schema, name: table.name },
    routine,
  }
}

/** `FunctionRows.shared` of the columns of a wire */
function sharedNames(wire: readonly WireField[]): Map<string, string | null> {
  const shared = new Map<string, string | null>()
  for (const field of wire) {
    if (!field.ambiguous) continue
    // the later column of a name is the one the response presents (`presentedFields`)
    const same = wire.filter((f) => f.name === field.name)
    const presented = same[same.length - 1]!
    shared.set(
      field.name,
      same.every((f) => f === presented || !sameType(f.type, presented.type))
        ? presented.type
        : null
    )
  }
  return shared
}

/**
 * Whether the field the planner reports as `column` of the rows, with the type `pgType`, is the column the response
 * presents under that name. A name only one column has is that column. Of a name several have, the planner reports the
 * column by the name alone (and not always the one the response presents), so the type is the only thing that tells: it
 * is the presented column's where no other column of the name has that type.
 */
export function presents(
  rows: Pick<FunctionRows, 'shared'> | undefined,
  column: string,
  pgType: string | null
): boolean {
  if (!rows?.shared.has(column)) return true
  const presented = rows.shared.get(column)
  return (
    presented !== null && presented !== undefined && pgType !== null && sameType(pgType, presented)
  )
}
