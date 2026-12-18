import type { ShapeField } from '@supabase/postgrest-planner'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import type { SupplementaryRelation } from '../schema'
import type { TracedColumn } from '../tracer'
import { tsTypeOf, type TypeContext } from './pg-types'
import type { PrintDatabaseInput } from './types'

/**
 * What the database says about the columns of the relations `SupabaseDatabase` prints: one source for the printer, which
 * spells the types from it, and for the override validation, which checks a declaration against it.
 */

export type Placement = 'Tables' | 'Views'

export const placementOf = (r: SupplementaryRelation): Placement =>
  r.kind === 'r' || r.kind === 'p' ? 'Tables' : 'Views'
/** Tables and foreign tables carry their own NOT NULL, a view's nullability is traced */
export const isTraced = (r: SupplementaryRelation): boolean => r.kind === 'v' || r.kind === 'm'

/** What `printDatabase` knows about one printed relation. */
export interface PrintedRelation {
  relation: SupplementaryRelation
  placement: Placement
  fields: readonly ShapeField[]
  traces: ReadonlyMap<string, TracedColumn> | undefined
  /**
   * The view traced as the row a write answers with and takes (`writeTraceKey`): the predicates its write bypasses do not
   * hold of it. The read trace for a view whose write bypasses none.
   */
  writeTraces: ReadonlyMap<string, TracedColumn> | undefined
  /** The view traced as the statement an INSTEAD OF trigger below takes writes it (`triggerTraceKey`), when it has one */
  triggerTraces: ReadonlyMap<string, TracedColumn> | undefined
  /**
   * The columns an interception receives for the statement, by name: an INSTEAD OF trigger or an INSTEAD rule gets the
   * whole `NEW` row. The view's own when it has one, else the ones that pass through every view down to a view with one.
   * A column some layer computes (an expression of a column below) is no column the interception receives. Which one
   * answers the statement is another matter (`takenByTrigger`, `intercepted`): a view with a trigger and a rule receives
   * the columns for both.
   */
  interceptedColumns: { insert: ReadonlySet<string>; update: ReadonlySet<string> }
}

/**
 * The key the traces of a view take under for a write PostgreSQL carries out: the view's own query traced without the
 * predicates the write does not enforce (`predicatesUnenforced`, from `writeEnforcement` of the statements no INSTEAD OF
 * trigger takes). A view has one only when such a write bypasses a predicate: that is what
 * `SelectsContext.unenforcedViews` says. The way a select entry of such a
 * statement is keyed (`w|`). The trace keys of a write and of a trigger start with a NUL, which no PostgreSQL identifier
 * holds: no `relationKey` can be one, whatever the schema is called (`"w|public"`).
 */
export const writeTraceKey = (relation: string): string => `\0w|${relation}`

/**
 * The key the traces of a view take under when its statement is written through an INSTEAD OF trigger of a relation
 * below it (`takenByTrigger`): the view's own query, traced over what the trigger returns, with the predicates the walks of
 * the statements the trigger takes do not enforce.
 */
export const triggerTraceKey = (relation: string): string => `\0t|${relation}`

/** The relations that are printed: exposed, and in the schema cache (they have a plan), by `relationKey`. */
export function printedRelations(
  input: Pick<PrintDatabaseInput, 'supplementary' | 'plans' | 'traces'>
): Map<string, PrintedRelation> {
  const printed = new Map<string, PrintedRelation>()
  for (const relation of input.supplementary.relations) {
    const k = relationKey(relation.schema, relation.name)
    const fields = input.plans.get(k)
    if (!fields) continue
    printed.set(k, {
      relation,
      placement: placementOf(relation),
      fields,
      traces: isTraced(relation) ? input.traces.get(k) : undefined,
      writeTraces: isTraced(relation)
        ? (input.traces.get(writeTraceKey(k)) ?? input.traces.get(k))
        : undefined,
      triggerTraces: isTraced(relation) ? input.traces.get(triggerTraceKey(k)) : undefined,
      interceptedColumns: { insert: new Set(), update: new Set() },
    })
  }
  const layers = new Map(
    [...input.supplementary.relations, ...input.supplementary.referencedRelations].map((r) => [
      relationKey(r.schema, r.name),
      r,
    ])
  )
  for (const p of printed.values()) {
    for (const mode of ['insert', 'update'] as const) {
      if (p.placement !== 'Views' || !intercepted(p.relation, mode)) continue
      const columns = p.interceptedColumns[mode] as Set<string>
      for (const c of p.relation.columns)
        if (reachesInterception(layers, input.traces, p.relation, c.name, mode)) columns.add(c.name)
    }
  }
  return printed
}

/**
 * Whether the column of a view is the very column of the view below it, through every layer down to the relation with
 * the INSTEAD OF trigger or the INSTEAD rule for the statement. A layer PostgreSQL rewrites a write through hands on the
 * columns it passes through; one it computes (`upper(label)`) is not a column of the layer below, and the interception
 * does not receive it. The layers are the exposed views and the ones of a schema that is not exposed, whichever the outer
 * view selects from; a layer without a trace passes nothing through.
 */
function reachesInterception(
  layers: ReadonlyMap<string, SupplementaryRelation>,
  traces: ReadonlyMap<string, ReadonlyMap<string, TracedColumn>>,
  relation: SupplementaryRelation,
  column: string,
  mode: 'insert' | 'update'
): boolean {
  if (relation.insteadTriggers[mode] || relation.insteadRules[mode]) return true
  const via = traces.get(relationKey(relation.schema, relation.name))?.get(column)?.via
  if (via === undefined) return false
  const next = layers.get(relationKey(via.schema, via.relation))
  return next !== undefined && reachesInterception(layers, traces, next, via.column, mode)
}

/**
 * Whether an INSTEAD OF trigger takes the statement of the relation: one of its own, or one of a view it selects from,
 * which takes the write the relation is rewritten to. What the statement answers with is the row the trigger returns
 * (`TriggerRow`, and the `t|` select entries), and what the trigger receives is what the application wrote.
 */
export const takenByTrigger = (r: SupplementaryRelation, mode: 'insert' | 'update'): boolean =>
  r.insteadTriggers[mode] || r.insteadTriggersBelow[mode]

/** The statements a relation answers: `insert`, `update` and `delete` */
export type Statement = 'insert' | 'update' | 'delete'
export const STATEMENTS: readonly Statement[] = ['insert', 'update', 'delete']

/**
 * Whether a relation answers the statement with something other than what it stores or reads: an INSTEAD OF trigger takes it
 * (`takenByTrigger`, an INSERT or an UPDATE of a view), or an INSTEAD rule does, the relation's own (a table's included: the
 * rule takes the statement before anything is written) or one of a relation it is rewritten down to. What the statement
 * answers with is the row the trigger returns, or the rule's RETURNING list (`TriggerRow`, and the `t|` select entries),
 * and the relation's query proves nothing of it. No check option applies to a DELETE, so it has no `interceptedColumns` or
 * `Insert`/`Update` input either: only a rule takes one.
 */
export const intercepted = (r: SupplementaryRelation, statement: Statement): boolean =>
  (statement !== 'delete' && takenByTrigger(r, statement)) ||
  r.insteadRules[statement] ||
  r.insteadRulesBelow[statement]

/**
 * The statements a printed relation accepts: a table all of them, a view the ones `pg_relation_is_updatable` says it
 * takes automatically and the ones an INSTEAD OF trigger takes.
 */
export const writableOf = (p: PrintedRelation): { insert: boolean; update: boolean } =>
  p.placement === 'Views'
    ? {
        insert: p.relation.updatable.insert || takenByTrigger(p.relation, 'insert'),
        update: p.relation.updatable.update || takenByTrigger(p.relation, 'update'),
      }
    : { insert: true, update: true }

/**
 * The column a column goes by: the base column a view column passes through from, else its own. With `triggered` it is
 * the column of the row an INSTEAD OF trigger returns: a view the trigger is below has its own query traced over that
 * row, any other view's query says nothing of it, so the column is its own, NULL.
 */
export function columnOf(
  p: PrintedRelation,
  column: string,
  triggered = false
): { column: ColumnRef; nullable?: boolean; queryNull?: string } {
  const own = { schema: p.relation.schema, relation: p.relation.name, column }
  if (triggered && !p.triggerTraces) return { column: own, nullable: true }
  const traced = (triggered ? p.triggerTraces : p.traces)?.get(column)
  return traced
    ? {
        column: traced.source ?? own,
        nullable: traced.nullable,
        ...(traced.queryNull ? { queryNull: traced.queryNull } : {}),
      }
    : { column: own }
}

/** A column of `Row`, as `select=*` returns it. */
export interface ReadFact {
  name: string
  pgType: string | null
  /** The column of the relation itself: what an override is keyed by */
  own: ColumnRef
  /** The column the value is typed by: the base column of a view column */
  base: ColumnRef
  nullable: boolean
  /** Why the view's query makes the column NULL whatever the data holds (`TracedColumn.queryNull`), when it does */
  queryNull?: string
}

/**
 * The plain columns of `Row`: any other provenance (`select=*` yields plain columns only) carries no source to override.
 * With `triggered` the fact is that of the row an INSTEAD OF trigger returns, which the view's query says nothing of:
 * the column's own type, and NULL whatever the query proves, but for what a view above the trigger enforces itself.
 */
export function readFact(
  p: PrintedRelation,
  field: ShapeField,
  triggered = false
): ReadFact | undefined {
  if (field.provenance.kind !== 'plain') return undefined
  const own = { schema: p.relation.schema, relation: p.relation.name, column: field.name }
  const k = columnOf(p, field.name, triggered)
  return {
    name: field.name,
    pgType: field.pgType,
    own,
    base: k.column,
    nullable: k.nullable ?? (triggered || field.nullable),
    ...(k.queryNull ? { queryNull: k.queryNull } : {}),
  }
}

/** Whether any statement of the relation is intercepted (`intercepted`) */
export const triggerWritten = (r: SupplementaryRelation): boolean =>
  STATEMENTS.some((statement) => intercepted(r, statement))

/** `relationKey(schema, name)` of every relation an INSTEAD OF trigger or an INSTEAD rule takes a statement of. */
export const triggerViewsOf = (relations: readonly SupplementaryRelation[]): Set<string> =>
  new Set(relations.filter(triggerWritten).map((r) => relationKey(r.schema, r.name)))

/** A column of `Insert` or `Update`, from the catalog. */
export interface WriteFact {
  name: string
  pgType: string
  own: ColumnRef
  base: ColumnRef
  nullable: boolean
  /** The key the database makes the statement need: only an insert of a table column that is NOT NULL with no default */
  required: boolean
}

/**
 * The columns a write can set: a generated column and an identity `ALWAYS` one cannot be written, and neither can a
 * view column that is not a plain reference to a column of an updatable table, unless an INSTEAD OF trigger or an INSTEAD
 * rule takes the statement: either receives every column of the view in `NEW`, whatever the view's query proves of it, so
 * each takes the column's own type and NULL. The columns follow the interception that exists for the statement, not the
 * one that answers it: a view with a trigger and a rule is answered by the rule, and the trigger's columns stay.
 */
export function writeFacts(p: PrintedRelation, mode: 'insert' | 'update'): WriteFact[] {
  const facts: WriteFact[] = []
  const columns = [...p.relation.columns].sort((a, b) => a.attnum - b.attnum)
  const trigger = p.placement === 'Views' && takenByTrigger(p.relation, mode)
  // a statement a rule takes passes what the application wrote to the rule as well, and no CHECK OPTION looks at it
  const taken = p.placement === 'Views' && intercepted(p.relation, mode)
  for (const c of columns) {
    // a view over the view the interception is on takes the columns that pass through every layer, not an expression of them
    const through = taken && p.interceptedColumns[mode].has(c.name)
    if (c.generated !== null || c.identity === 'always' || !(c.updatable || through)) continue
    const own = { schema: p.relation.schema, relation: p.relation.name, column: c.name }
    // a statement PostgreSQL carries out takes what it lets through, which a predicate no CHECK OPTION guards does not narrow
    const k = columnOf(trigger ? p : { ...p, traces: p.writeTraces }, c.name, trigger)
    facts.push({
      name: c.name,
      pgType: c.type,
      own,
      base: k.column,
      // what the trigger or the rule receives is what the application wrote: NULL, whatever a view above it enforces of the
      // row it returns
      nullable: taken || (k.nullable ?? !c.notNull),
      required:
        mode === 'insert' &&
        !isTraced(p.relation) &&
        c.notNull &&
        !c.hasDefault &&
        c.identity === null,
    })
  }
  return facts
}

/**
 * What the database says a column holds, before its nullability and before any declaration: the JSON Schema type of
 * the column the value is typed by when it has one, else the type of its Postgres type. The generated module prints it
 * as is, and the validation of a declaration checks against it: nothing the application writes sits between the
 * catalog and either. `bypassSchema` is for the response of an interception (the `TriggerRow`), which can hold a value
 * the CHECK constraints of the stored column refuse.
 */
export function derivedColumnType(
  column: ColumnRef,
  pgType: string | null,
  ctx: TypeContext,
  jsonSchemas: ReadonlyMap<string, string>,
  bypassSchema = false
): string {
  return (
    (bypassSchema ? undefined : jsonSchemas.get(columnKey(column))) ??
    (pgType === null ? 'unknown' : tsTypeOf(pgType, ctx))
  )
}
