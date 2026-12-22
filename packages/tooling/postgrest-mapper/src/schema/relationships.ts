import { relationKey } from '../keys'
import type { Supplementary } from './types'

/** A relation by schema and name. */
export interface RelationName {
  schema: string
  name: string
}

/**
 * One relationship of the PostgREST schema cache between two relations: the embeds PostgREST offers. A view carries
 * the relationships of the tables it selects from, under the foreign key's own name.
 */
export interface DumpRelationship {
  origin: RelationName
  target: RelationName
  /** The foreign key constraint, or for a computed relationship the signature of its function ({@link ComputedVia}) */
  via: string
  /** To-one (`M2O`, `O2O`) or to-many (`O2M`) through a foreign key, `computed` through a function; many-to-many has no key of its own */
  kind: 'M2O' | 'O2M' | 'O2O' | 'computed'
  /** The embed is an object: not to-many, and for a computed relationship a function that returns one row */
  toOne: boolean
  /** `O2O`: the origin is the side the key points to */
  parent: boolean
  /** The key columns: `from` on the origin, `to` on the target */
  columns: { from: string; to: string }[]
  /** Either side is a view: the relationship is one PostgREST derived from the tables it selects from */
  derived: boolean
}

/**
 * What a declaration calls the computed relationship of the function `fn` from the relation `from`:
 * the signature of the function as the server writes it, which the catalog says. undefined when the catalog has no such
 * function: it takes one argument, the row of the relation the relationship hangs from (PostgREST offers no computed
 * relationship of a function with other arguments, defaulted or not; a computed field may have defaulted ones).
 */
export type ComputedVia = (fn: RelationName, from: RelationName) => string | undefined

/** The names of the computed relationships of `supplementary`, as the server spells them */
export function computedVias(
  supplementary: Pick<Supplementary, 'functions' | 'relations' | 'referencedRelations'>
): ComputedVia {
  const rowTypes = new Map<string, string>()
  for (const r of [...supplementary.relations, ...supplementary.referencedRelations]) {
    rowTypes.set(JSON.stringify([r.schema, r.name]), r.rowType)
  }
  const signatures = new Map<string, string>()
  for (const f of supplementary.functions) {
    if (f.argTypes.length === 1) {
      signatures.set(JSON.stringify([f.schema, f.name, f.argTypes[0]]), f.signature)
    }
  }
  return (fn, from) => {
    const rowType = rowTypes.get(JSON.stringify([from.schema, from.name]))
    return rowType === undefined
      ? undefined
      : signatures.get(JSON.stringify([fn.schema, fn.name, rowType]))
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

function nameOf(v: unknown): RelationName | undefined {
  if (!isRecord(v)) return undefined
  const schema = str(v['qiSchema'])
  const name = str(v['qiName'])
  return schema === undefined || name === undefined ? undefined : { schema, name }
}

/**
 * The relations the schema cache dump holds: the tables, views and foreign tables PostgREST (and so the planner) expands a
 * call into, as `relationKey`s. A partition of a partitioned table is none of them (PostgREST's table query leaves out
 * `relispartition`), whatever schema it is in. Read defensively like `readRelationships`.
 */
export function readTables(text: string): Set<string> {
  const tables = new Set<string>()
  let dump: unknown
  try {
    dump = JSON.parse(text)
  } catch {
    return tables
  }
  const entries = isRecord(dump) && Array.isArray(dump['dbTables']) ? dump['dbTables'] : []
  for (const entry of entries) {
    const name = Array.isArray(entry) ? nameOf(entry[0]) : undefined
    if (name) tables.add(relationKey(name.schema, name.name))
  }
  return tables
}

/** Reads the foreign-key and the computed relationships of the schema cache dump, defensively: anything unexpected is skipped. */
export function readRelationships(text: string, computedVia?: ComputedVia): DumpRelationship[] {
  // without `computedVia` a computed relationship has no name to give, and is left out
  let dump: unknown
  try {
    dump = JSON.parse(text)
  } catch {
    return []
  }
  if (!isRecord(dump)) return []
  const relationships: DumpRelationship[] = []
  const groups = Array.isArray(dump['dbRelationships']) ? dump['dbRelationships'] : []
  for (const group of groups) {
    const rels = Array.isArray(group) ? group[1] : undefined
    if (!Array.isArray(rels)) continue
    for (const rel of rels) {
      if (!isRecord(rel)) continue
      const origin = nameOf(rel['relTable'])
      const target = nameOf(rel['relForeignTable'])
      if (!origin || !target) continue
      const fn = nameOf(rel['relFunction'])
      if (rel['tag'] === 'ComputedRelationship' && fn) {
        const via = computedVia?.(fn, origin)
        if (via === undefined) continue
        relationships.push({
          origin,
          target,
          via,
          kind: 'computed',
          toOne: rel['relToOne'] === true,
          parent: false,
          columns: [],
          derived: false,
        })
        continue
      }
      const card = rel['relCardinality']
      if (rel['tag'] !== 'Relationship' || !isRecord(card)) continue
      const kind = card['tag']
      const via = str(card['relCons'])
      if ((kind !== 'M2O' && kind !== 'O2M' && kind !== 'O2O') || via === undefined) continue
      const columns: DumpRelationship['columns'] = []
      for (const pair of Array.isArray(card['relColumns']) ? card['relColumns'] : []) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
          columns.push({ from: pair[0], to: pair[1] })
        }
      }
      relationships.push({
        origin,
        target,
        via,
        kind,
        toOne: kind !== 'O2M',
        parent: card['isParent'] === true,
        columns,
        derived: rel['relTableIsView'] === true || rel['relFTableIsView'] === true,
      })
    }
  }
  return relationships
}
