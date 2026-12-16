import type { ShapeField } from '@supabase/postgrest-planner'
import type { Supplementary, SupplementaryRelation } from '../schema'
import type { TracedColumn } from '../tracer'
import { columnKey, columnTypeKey, relationKey, type ColumnRef } from '../keys'
import { memberName as key, quote } from './literal'
import { classifyType, tsTypeOf, type TypeContext } from './pg-types'
import { resultRowType, type RoutineDescriptor } from './routines'
import { createSelectsContext } from './selects-context'
import type { PrintDatabaseInput } from './types'

const EMPTY_OBJECT = '{ [_ in never]: never }'

interface Member {
  name: string
  optional?: boolean
  type: string
}

/** A multi-line object type; `indent` is the indentation of the line holding the opening brace. */
function object(members: Member[], indent: string, empty = EMPTY_OBJECT): string {
  if (members.length === 0) return empty
  const inner = indent + '  '
  const lines = members.map((m) => `${inner}${key(m.name)}${m.optional ? '?' : ''}: ${m.type}`)
  return `{\n${lines.join('\n')}\n${indent}}`
}

/** `{ a: T }` fields of an inline object (used for the members of a union that is printed on several lines). */
function union(items: string[], indent: string): string {
  if (items.length === 1) return items[0]!
  return items.map((i) => `\n${indent}  | ${i}`).join('')
}

const byName = <T extends { name: string }>(a: T, b: T): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// ---------------------------------------------------------------------------------------------------------------
// The schema dump: relationships
// ---------------------------------------------------------------------------------------------------------------

interface Relationship {
  foreignKeyName: string
  columns: string[]
  isOneToOne: boolean
  referencedRelation: string
  referencedColumns: string[]
}

interface DumpFacts {
  /** `schema.relation` to its forward foreign keys, sorted */
  relationships: Map<string, Relationship[]>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** Reads the part of the PostgREST schema cache dump the printer needs, defensively: anything unexpected is skipped. */
function readDump(text: string): DumpFacts {
  const facts: DumpFacts = { relationships: new Map() }
  let dump: unknown
  try {
    dump = JSON.parse(text)
  } catch {
    return facts
  }
  if (!isRecord(dump)) return facts

  const groups = Array.isArray(dump['dbRelationships']) ? dump['dbRelationships'] : []
  for (const group of groups) {
    const rels = Array.isArray(group) ? group[1] : undefined
    if (!Array.isArray(rels)) continue
    for (const rel of rels) {
      if (!isRecord(rel) || rel['tag'] !== 'Relationship') continue
      const card = rel['relCardinality']
      const table = rel['relTable']
      const foreign = rel['relForeignTable']
      if (!isRecord(card) || !isRecord(table) || !isRecord(foreign)) continue
      const tag = card['tag']
      if (tag !== 'M2O' && tag !== 'O2O') continue
      if (tag === 'O2O' && card['isParent'] === true) continue
      const cols = Array.isArray(card['relColumns']) ? card['relColumns'] : []
      const columns: string[] = []
      const referencedColumns: string[] = []
      for (const pair of cols) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
          columns.push(pair[0])
          referencedColumns.push(pair[1])
        }
      }
      const owner = relationKey(str(table['qiSchema']) ?? '', str(table['qiName']) ?? '')
      const name = str(card['relCons'])
      const referenced = str(foreign['qiName'])
      if (name === undefined || referenced === undefined) continue
      const list = facts.relationships.get(owner) ?? []
      list.push({
        foreignKeyName: name,
        columns,
        isOneToOne: tag === 'O2O',
        referencedRelation: referenced,
        referencedColumns,
      })
      facts.relationships.set(owner, list)
    }
  }
  for (const list of facts.relationships.values()) {
    list.sort(
      (a, b) =>
        compare(a.foreignKeyName, b.foreignKeyName) ||
        compare(a.referencedRelation, b.referencedRelation) ||
        compare(a.columns.join(','), b.columns.join(','))
    )
  }

  return facts
}

// ---------------------------------------------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------------------------------------------

type Placement = 'Tables' | 'Views'

const placementOf = (r: SupplementaryRelation): Placement =>
  r.kind === 'r' || r.kind === 'p' ? 'Tables' : 'Views'
/** Tables and foreign tables carry their own NOT NULL, a view's nullability is traced */
const isTraced = (r: SupplementaryRelation): boolean => r.kind === 'v' || r.kind === 'm'

/** What `printDatabase` knows about one printed relation. */
interface PrintedRelation {
  relation: SupplementaryRelation
  placement: Placement
  fields: readonly ShapeField[]
  traces: ReadonlyMap<string, TracedColumn> | undefined
}

/** The members of `interface SupabaseDatabase { ... }`, indented for `declare global { ... }` (4 spaces). */
export function printDatabase(input: PrintDatabaseInput): string {
  const supplementary: Supplementary = input.supplementary
  const dump = readDump(input.dump)

  // The relations that are printed: exposed, and in the schema cache (they have a plan)
  const printed = new Map<string, PrintedRelation>()
  for (const relation of supplementary.relations) {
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

  // Its own instance: the domains that select entries learn while they print stay out of `SupabaseDatabase`
  const { types: ctx, routines } = createSelectsContext(input)
  const argCtx: TypeContext = { ...ctx, jsonType: 'JsonIn' }

  const schemaNames = new Set<string>(input.schemas ?? [])
  for (const r of printed.values()) schemaNames.add(r.relation.schema)
  for (const f of supplementary.functions) schemaNames.add(f.schema)
  for (const e of supplementary.enums) schemaNames.add(e.schema)
  for (const c of supplementary.composites) schemaNames.add(c.schema)

  // ---- column values
  /** `SupabaseColumnType<'s.r.c', Derived>` with the column's own nullability outside the wrapper */
  const value = (column: ColumnRef, pgType: string | null, nullable: boolean): string => {
    const derived =
      input.jsonSchemas.get(columnKey(column)) ??
      (pgType === null ? 'unknown' : tsTypeOf(pgType, ctx))
    return `SupabaseColumnType<${quote(columnTypeKey(column))}, ${derived}>${nullable ? ' | null' : ''}`
  }

  /** The column a column goes by: the base column a view column passes through from, else its own */
  const columnOf = (
    p: PrintedRelation,
    column: string
  ): { column: ColumnRef; nullable?: boolean } => {
    const own = { schema: p.relation.schema, relation: p.relation.name, column }
    const traced = p.traces?.get(column)
    return traced ? { column: traced.source ?? own, nullable: traced.nullable } : { column: own }
  }

  const rowMembers = (p: PrintedRelation): Member[] =>
    p.fields.map((f) => {
      const prov = f.provenance
      if (prov.kind !== 'plain') {
        // `select=*` yields plain columns only; anything else carries no source to override
        const derived = f.pgType === null ? 'unknown' : tsTypeOf(f.pgType, ctx)
        return { name: f.name, type: `${derived}${f.nullable ? ' | null' : ''}` }
      }
      const k = columnOf(p, f.name)
      return { name: f.name, type: value(k.column, f.pgType, k.nullable ?? f.nullable) }
    })

  /** Insert / Update members from the catalog's columns */
  const writeMembers = (p: PrintedRelation, mode: 'insert' | 'update'): Member[] => {
    const members: Member[] = []
    const columns = [...p.relation.columns].sort((a, b) => a.attnum - b.attnum)
    for (const c of columns) {
      if (c.generated !== null || c.identity === 'always') continue
      const k = columnOf(p, c.name)
      const nullable = k.nullable ?? !c.notNull
      const required =
        mode === 'insert' &&
        !isTraced(p.relation) &&
        c.notNull &&
        !c.hasDefault &&
        c.identity === null
      members.push({
        name: c.name,
        optional: !required,
        type: value(k.column, c.type, nullable),
      })
    }
    return members
  }

  /** Columns whose returned value is the stored value (design v5 §6.3) */
  const factColumns = (p: PrintedRelation): string => {
    const names: string[] = []
    for (const f of p.fields) {
      if (f.provenance.kind !== 'plain' || f.pgType === null) continue
      const c = classifyType(f.pgType, ctx)
      if (c.kind === 'composite' || c.kind === 'relation') continue
      if (c.kind === 'builtin' && (c.name === 'json' || c.name === 'jsonb')) continue
      names.push(f.name)
    }
    names.sort(compare)
    return names.length === 0 ? 'never' : names.map(quote).join(' | ')
  }

  const relationships = (p: PrintedRelation, indent: string): string => {
    const list = dump.relationships.get(relationKey(p.relation.schema, p.relation.name)) ?? []
    if (list.length === 0) return '[]'
    const inner = indent + '  '
    const tuple = (items: string[]) => `[${items.map(quote).join(', ')}]`
    const rows = list.map(
      (r) =>
        `${inner}{\n${inner}  foreignKeyName: ${quote(r.foreignKeyName)}\n${inner}  columns: ${tuple(r.columns)}\n${inner}  isOneToOne: ${r.isOneToOne}\n${inner}  referencedRelation: ${quote(r.referencedRelation)}\n${inner}  referencedColumns: ${tuple(r.referencedColumns)}\n${inner}}`
    )
    return `[\n${rows.join(',\n')}\n${indent}]`
  }

  const printRelation = (p: PrintedRelation, indent: string): string => {
    const inner = indent + '  '
    const lines = [`${inner}Row: ${object(rowMembers(p), inner)}`]
    const updatable =
      p.placement === 'Views' ? p.relation.updatable : { insert: true, update: true, delete: true }
    if (updatable.insert) {
      lines.push(
        `${inner}Insert: ${object(writeMembers(p, 'insert'), inner, 'Record<string, never>')}`
      )
    }
    if (updatable.update) {
      lines.push(
        `${inner}Update: ${object(writeMembers(p, 'update'), inner, 'Record<string, never>')}`
      )
    }
    lines.push(`${inner}FactColumns: ${factColumns(p)}`)
    lines.push(`${inner}Relationships: ${relationships(p, inner)}`)
    return `{\n${lines.join('\n')}\n${indent}}`
  }

  // ---- functions
  const returnsOf = (r: RoutineDescriptor, indent: string): string => {
    const { result } = r
    const row =
      result.kind === 'table'
        ? object(
            result.columns.map((c) => ({ name: c.name, type: `${tsTypeOf(c.type, ctx)} | null` })),
            indent
          )
        : resultRowType(result, ctx)
    if (!result.nullable) return result.setof ? `${row}[]` : row
    return result.setof ? `(${row} | null)[]` : `${row} | null`
  }

  const setofOptionsOf = (r: RoutineDescriptor, indent: string): string | undefined => {
    if (r.setof === null) return undefined
    const { isSetofReturn, elementType } = r.setof
    const c = isSetofReturn && elementType !== null ? classifyType(elementType, ctx) : undefined
    return object(
      [
        { name: 'from', type: quote('*') },
        { name: 'to', type: quote(c?.kind === 'relation' ? c.name : '') },
        { name: 'isOneToOne', type: 'false' },
        { name: 'isSetofReturn', type: String(isSetofReturn) },
      ],
      indent
    )
  }

  const argsOf = (r: RoutineDescriptor, indent: string): string => {
    if (r.args.length === 0) return 'Record<string, never>'
    const seen = new Set<string>()
    const members: Member[] = []
    for (const arg of r.args) {
      if (seen.has(arg.name)) continue
      seen.add(arg.name)
      members.push({
        name: arg.name,
        optional: !r.requiredKeys.includes(arg.name),
        type: tsTypeOf(arg.type, argCtx),
      })
    }
    return object(members, indent)
  }

  const printFunctions = (schema: string, indent: string): string => {
    const byFunction = new Map<string, RoutineDescriptor[]>()
    for (const overloads of routines.values()) {
      for (const r of overloads) {
        if (r.signature.schema !== schema || !r.exposed) continue
        const list = byFunction.get(r.signature.name) ?? []
        list.push(r)
        byFunction.set(r.signature.name, list)
      }
    }
    const inner = indent + '  '
    const entries = [...byFunction.entries()].sort(([a], [b]) => compare(a, b))
    if (entries.length === 0) return EMPTY_OBJECT
    const lines = entries.map(([name, overloads]) => {
      overloads.sort((a, b) =>
        compare(a.signature.argTypes.join(','), b.signature.argTypes.join(','))
      )
      const members = overloads.map((r) => {
        const memberIndent = overloads.length === 1 ? inner : inner + '  '
        const setofOptions = setofOptionsOf(r, memberIndent + '  ')
        const body =
          `${memberIndent}  Args: ${argsOf(r, memberIndent + '  ')}\n${memberIndent}  Returns: ${returnsOf(r, memberIndent + '  ')}` +
          (setofOptions === undefined ? '' : `\n${memberIndent}  SetofOptions: ${setofOptions}`)
        return `{\n${body}\n${memberIndent}}`
      })
      return `${inner}${key(name)}: ${union(members, inner)}`
    })
    return `{\n${lines.join('\n')}\n${indent}}`
  }

  // ---- schemas
  const enumsOf = (schema: string, indent: string): string =>
    object(
      supplementary.enums
        .filter((e) => e.schema === schema)
        .sort(byName)
        .map((e) => ({ name: e.name, type: e.labels.map(quote).join(' | ') || 'never' })),
      indent
    )

  const compositesOf = (schema: string, indent: string): string =>
    object(
      supplementary.composites
        .filter((c) => c.schema === schema)
        .sort(byName)
        .map((c) => ({
          name: c.name,
          type: object(
            [...c.attributes]
              .sort((a, b) => a.attnum - b.attnum)
              .map((a) => ({ name: a.name, type: `${tsTypeOf(a.type, ctx)} | null` })),
            indent + '  '
          ),
        })),
      indent
    )

  const out: string[] = []
  for (const schema of [...schemaNames].sort(compare)) {
    const i2 = '      '
    const i3 = '        '
    const section = (placement: Placement): string => {
      const rels = [...printed.values()]
        .filter((p) => p.relation.schema === schema && p.placement === placement)
        .sort((a, b) => compare(a.relation.name, b.relation.name))
      return object(
        rels.map((p) => ({ name: p.relation.name, type: printRelation(p, i3) })),
        i2
      )
    }
    out.push(
      `    ${key(schema)}: {\n` +
        `${i2}Tables: ${section('Tables')}\n` +
        `${i2}Views: ${section('Views')}\n` +
        `${i2}Functions: ${printFunctions(schema, i2)}\n` +
        `${i2}Enums: ${enumsOf(schema, i2)}\n` +
        `${i2}CompositeTypes: ${compositesOf(schema, i2)}\n` +
        `    }`
    )
  }
  return out.join('\n')
}
