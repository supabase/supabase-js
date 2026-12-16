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
  /** The foreign key constraint */
  via: string
  /** To-one (`M2O`, `O2O`) or to-many (`O2M`); many-to-many and computed relationships have no key of their own */
  kind: 'M2O' | 'O2M' | 'O2O'
  /** `O2O`: the origin is the side the key points to */
  parent: boolean
  /** The key columns: `from` on the origin, `to` on the target */
  columns: { from: string; to: string }[]
  /** Either side is a view: the relationship is one PostgREST derived from the tables it selects from */
  derived: boolean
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

/** Reads the foreign-key relationships of the schema cache dump, defensively: anything unexpected is skipped. */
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
      if (!isRecord(rel) || rel['tag'] !== 'Relationship') continue
      const card = rel['relCardinality']
      const origin = nameOf(rel['relTable'])
      const target = nameOf(rel['relForeignTable'])
      if (!isRecord(card) || !origin || !target) continue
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
        parent: card['isParent'] === true,
        columns,
        derived: rel['relTableIsView'] === true || rel['relFTableIsView'] === true,
      })
    }
  }
  return relationships
}
