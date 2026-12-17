import { routineName, routineSignature } from './routines'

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
  /** The foreign key constraint, or for a computed relationship the signature of its function ({@link computedVia}) */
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
 * What a declaration calls a computed relationship: the signature of its function as a function claim writes it. The
 * function takes one argument, the row of the relation the relationship hangs from: PostgREST offers no computed
 * relationship of a function with other arguments, defaulted or not (a computed field may have defaulted ones).
 */
export const computedVia = (fn: RelationName, from: RelationName): string =>
  routineSignature({
    schema: fn.schema,
    name: fn.name,
    argTypes: [routineName(from.schema, from.name)],
  })

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

function nameOf(v: unknown): RelationName | undefined {
  if (!isRecord(v)) return undefined
  const schema = str(v['qiSchema'])
  const name = str(v['qiName'])
  return schema === undefined || name === undefined ? undefined : { schema, name }
}

/** Reads the foreign-key and the computed relationships of the schema cache dump, defensively: anything unexpected is skipped. */
export function readRelationships(text: string): DumpRelationship[] {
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
        relationships.push({
          origin,
          target,
          via: computedVia(fn, origin),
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
