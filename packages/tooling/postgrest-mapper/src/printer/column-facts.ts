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
}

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
    })
  }
  return printed
}

/**
 * The statements a printed relation accepts: a table all of them, a view the ones `pg_relation_is_updatable` says it
 * takes automatically and the ones an INSTEAD OF trigger takes.
 */
export const writableOf = (p: PrintedRelation): { insert: boolean; update: boolean } =>
  p.placement === 'Views'
    ? {
        insert: p.relation.updatable.insert || p.relation.insteadTriggers.insert,
        update: p.relation.updatable.update || p.relation.insteadTriggers.update,
      }
    : { insert: true, update: true }

/** The column a column goes by: the base column a view column passes through from, else its own. */
export function columnOf(
  p: PrintedRelation,
  column: string
): { column: ColumnRef; nullable?: boolean; queryNull?: string } {
  const own = { schema: p.relation.schema, relation: p.relation.name, column }
  const traced = p.traces?.get(column)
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
 * the column's own type, and NULL whatever the query proves.
 */
export function readFact(
  p: PrintedRelation,
  field: ShapeField,
  triggered = false
): ReadFact | undefined {
  if (field.provenance.kind !== 'plain') return undefined
  const own = { schema: p.relation.schema, relation: p.relation.name, column: field.name }
  if (triggered) return { name: field.name, pgType: field.pgType, own, base: own, nullable: true }
  const k = columnOf(p, field.name)
  return {
    name: field.name,
    pgType: field.pgType,
    own,
    base: k.column,
    nullable: k.nullable ?? field.nullable,
    ...(k.queryNull ? { queryNull: k.queryNull } : {}),
  }
}

/**
 * Whether an INSTEAD OF trigger takes the insert or the update of the relation. What a statement it takes answers with
 * is the row the trigger returns (`TriggerRow`, and the `t|` select entries); the statements it does not take keep what
 * the view proves.
 */
export const triggerWritten = (r: SupplementaryRelation): boolean =>
  r.insteadTriggers.insert || r.insteadTriggers.update

/** `relationKey(schema, name)` of every view an INSTEAD OF trigger takes a statement of. */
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
 * view column that is not a plain reference to a column of an updatable table, unless an INSTEAD OF trigger takes the
 * statement: the trigger receives every column of the view in `NEW`, whatever the view's query proves of it, so each
 * takes the column's own type and NULL.
 */
export function writeFacts(p: PrintedRelation, mode: 'insert' | 'update'): WriteFact[] {
  const facts: WriteFact[] = []
  const columns = [...p.relation.columns].sort((a, b) => a.attnum - b.attnum)
  const trigger = p.placement === 'Views' && p.relation.insteadTriggers[mode]
  for (const c of columns) {
    if (c.generated !== null || c.identity === 'always' || !(c.updatable || trigger)) continue
    const own = { schema: p.relation.schema, relation: p.relation.name, column: c.name }
    const k = trigger ? { column: own, nullable: true } : columnOf(p, c.name)
    facts.push({
      name: c.name,
      pgType: c.type,
      own,
      base: k.column,
      nullable: k.nullable ?? !c.notNull,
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
 * catalog and either.
 */
export function derivedColumnType(
  column: ColumnRef,
  pgType: string | null,
  ctx: TypeContext,
  jsonSchemas: ReadonlyMap<string, string>
): string {
  return jsonSchemas.get(columnKey(column)) ?? (pgType === null ? 'unknown' : tsTypeOf(pgType, ctx))
}
