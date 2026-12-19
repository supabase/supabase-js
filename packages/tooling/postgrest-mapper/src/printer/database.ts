import type { Supplementary } from '../schema'
import { presentedFields, wireFieldsOf, type WireField } from '../schema/routines'
import { readRelationships } from '../schema/relationships'
import { relationKey, type ColumnRef } from '../keys'
import {
  derivedColumnType,
  printedRelations,
  readFact,
  intercepted,
  STATEMENTS,
  writableOf,
  writeFacts,
  type Placement,
  type PrintedRelation,
} from './column-facts'
import { PrintedOverrides, type Dimension } from './overrides'
import { declarableBy, routineRowsOf, rowNulls } from './function-rows'
import { memberName as key, quote } from './literal'
import { classifyType, isJsonType, tsTypeOf, type TypeContext } from './pg-types'
import { requiresNullDefaults, resultRowType, type RoutineDescriptor } from './routines'
import { derivedType } from './selects'
import { createSelectsContext } from './selects-context'
import type { PrintDatabaseInput } from './types'

const EMPTY_OBJECT = '{ [_ in never]: never }'
/** A printed argument type that takes NULL already: a union with `null`, and `JsonIn`, which holds it */
const NULLABLE_TYPE = /(^| \| )(null|JsonIn)( \| |$)/
/** A printed argument type that holds NULL without saying so: the above, and `unknown` (`inet`, `xml`) */
const HOLDS_NULL = /(^| \| )(null|JsonIn|unknown)( \| |$)/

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

/** The forward foreign keys of the schema cache dump: what a table points to, not what points to it. */
function readDump(text: string): DumpFacts {
  const facts: DumpFacts = { relationships: new Map() }
  for (const rel of readRelationships(text)) {
    if (rel.kind === 'computed' || rel.kind === 'O2M' || (rel.kind === 'O2O' && rel.parent))
      continue
    const owner = relationKey(rel.origin.schema, rel.origin.name)
    const list = facts.relationships.get(owner) ?? []
    list.push({
      foreignKeyName: rel.via,
      columns: rel.columns.map((c) => c.from),
      isOneToOne: rel.kind === 'O2O',
      referencedRelation: rel.target.name,
      referencedColumns: rel.columns.map((c) => c.to),
    })
    facts.relationships.set(owner, list)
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

/** The members of `interface SupabaseDatabase { ... }`, indented for `declare global { ... }` (4 spaces). */
export function printDatabase(input: PrintDatabaseInput): string {
  const supplementary: Supplementary = input.supplementary
  const dump = readDump(input.dump)

  // The relations that are printed: exposed, and in the schema cache (they have a plan)
  const printed = printedRelations(input)
  const overrides = input.overrides ?? new PrintedOverrides('', [])

  // Its own instance: the domains that select entries learn while they print stay out of `SupabaseDatabase`
  const selects = createSelectsContext(input)
  const { types: ctx, routines, unenforcedViews, triggerViews } = selects
  const argCtx: TypeContext = { ...ctx, jsonType: 'JsonIn' }

  const schemaNames = new Set<string>(input.schemas ?? [])
  for (const r of printed.values()) schemaNames.add(r.relation.schema)
  for (const f of supplementary.functions) schemaNames.add(f.schema)
  for (const e of supplementary.enums) schemaNames.add(e.schema)
  for (const c of supplementary.composites) schemaNames.add(c.schema)

  // ---- column values
  /**
   * The catalog type of the column with its own nullability, or what the overrides file declares for `own` in this
   * `dimension`. `triggered`: the column of the response of an interception, which a JSON Schema CHECK of the stored
   * column does not constrain
   */
  const value = (
    own: ColumnRef,
    dimension: Dimension,
    column: ColumnRef,
    pgType: string | null,
    nullable: boolean,
    triggered = false
  ): string =>
    overrides.type(
      own,
      dimension,
      derivedColumnType(column, pgType, ctx, input.jsonSchemas, triggered),
      nullable
    )

  /** `triggered`: the row an INSTEAD OF trigger returns, whose columns the view's query proves nothing of */
  const rowMembers = (p: PrintedRelation, triggered = false): Member[] =>
    p.fields.map((f) => {
      const fact = readFact(p, f, triggered)
      if (!fact) {
        // `select=*` yields plain columns only; anything else carries no source to override
        const derived = f.pgType === null ? 'unknown' : tsTypeOf(f.pgType, ctx)
        return { name: f.name, type: `${derived}${f.nullable ? ' | null' : ''}` }
      }
      return {
        name: f.name,
        type: value(fact.own, 'read', fact.base, fact.pgType, fact.nullable, triggered),
      }
    })

  /** Insert / Update members from the catalog's columns */
  const writeMembers = (p: PrintedRelation, mode: 'insert' | 'update'): Member[] =>
    writeFacts(p, mode).map((fact) => ({
      name: fact.name,
      optional: overrides.optional(fact.own, mode, !fact.required),
      type: value(fact.own, mode, fact.base, fact.pgType, fact.nullable),
    }))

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
    const name = `${p.relation.schema}.${p.relation.name}`
    const member = (
      section: 'Row' | 'Insert' | 'Update',
      members: () => Member[],
      empty?: string
    ) => object(overrides.within(`database ${name} ${section}`, members), inner, empty)
    const row = member('Row', () => rowMembers(p))
    const lines = [`${inner}Row: ${row}`]
    // a write to a view that does not enforce its query answers with a row the query rejects: the row of a read, minus
    // what the file declares of what the view reads, when there is any
    const key = relationKey(p.relation.schema, p.relation.name)
    if (unenforcedViews.has(key)) {
      const written = object(
        overrides.within(`database ${name} WriteRow`, () =>
          overrides.withoutReadClaims(key, () => rowMembers({ ...p, traces: p.writeTraces }))
        ),
        inner
      )
      if (written !== row) lines.push(`${inner}WriteRow: ${written}`)
    }
    // a statement an INSTEAD OF trigger or an INSTEAD rule takes answers with the row the trigger or the rule returns
    // instead: the columns' own types, each NULL, but for what the view itself enforces over a trigger below it.
    // `InsteadOf` lists the statements that does, the others answer with `WriteRow`
    if (triggerViews.has(key)) {
      const taken = STATEMENTS.filter((statement) => intercepted(p.relation, statement))
      lines.push(
        `${inner}TriggerRow: ${object(
          overrides.within(`database ${name} TriggerRow`, () =>
            overrides.withoutReadClaims(key, () => rowMembers(p, true))
          ),
          inner
        )}`,
        `${inner}InsteadOf: ${taken.map(quote).join(' | ')}`
      )
    }
    const writable = writableOf(p)
    if (writable.insert) {
      lines.push(
        `${inner}Insert: ${member('Insert', () => writeMembers(p, 'insert'), 'Record<string, never>')}`
      )
    }
    if (writable.update) {
      lines.push(
        `${inner}Update: ${member('Update', () => writeMembers(p, 'update'), 'Record<string, never>')}`
      )
    }
    lines.push(`${inner}FactColumns: ${factColumns(p)}`)
    lines.push(`${inner}Relationships: ${relationships(p, inner)}`)
    return `{\n${lines.join('\n')}\n${indent}}`
  }

  // ---- functions
  /**
   * `Returns` of an overload. What the overrides file declares of the result is applied here, once, as it is for the
   * planned rpc selects: its value (a scalar, an array, an anonymous record, an element of a set), that it is never
   * NULL, and the columns of the rows of a table, a set of composites or OUT parameters. A column the trace of the
   * body found is a stored column unchanged takes the type the JSON Schema CHECK of its table gives it and what the
   * file declares of that one, with the same NULL floor a planned select has, so the two agree.
   */
  const returnsOf = (r: RoutineDescriptor, indent: string): string => {
    const { result } = r
    const routine = r.signature.id
    const rows = routineRowsOf(selects, r)
    const classified =
      result.kind === 'named-composite' ? classifyType(result.type, ctx) : undefined
    const column = ({ name, type }: WireField): Member & { declared: boolean } => {
      const traced = rows?.traced ? (rows.columns.get(name) ?? { nullable: true }) : undefined
      // the planned rows' own derivation: a stored JSON column the trace found unchanged has the type its table's
      // JSON Schema CHECK gives it, any other column the type of its Postgres type
      const plain = tsTypeOf(type, ctx)
      const ts = traced?.source
        ? derivedType(selects, traced.source, type, !isJsonType(type, ctx))
        : plain
      const exposed: ColumnRef | undefined =
        classified?.kind === 'relation'
          ? { schema: classified.schema!, relation: classified.name, column: name }
          : undefined
      const refs = traced ? declarableBy(exposed, traced) : []
      const { nullable, floor } = rowNulls(overrides, refs, traced, rows)
      const declared = overrides.declaredRow(refs, ts, nullable, floor, { routine, column: name })
      // `declared`: not what the catalog says of the type, so the columns print one by one
      return {
        name,
        type: declared ?? `${ts}${nullable ? ' | null' : ''}`,
        declared: declared !== undefined || ts !== plain || !nullable,
      }
    }
    let row: string
    let nullable = result.nullable
    // the columns of the descriptor, whatever its form: OUT columns, or the attributes of a row type the planner expands. A
    // name two columns share is one member, as the response has it, and no proof or declaration reaches it
    const wire = wireFieldsOf(r.output)
    const columns = wire && presentedFields(wire).map(column)
    const attributes = result.kind === 'named-composite' ? columns : undefined
    if (result.kind === 'table') {
      row = object(columns ?? [], indent)
    } else if (attributes && (overrides.hasFields(routine) || attributes.some((a) => a.declared))) {
      row = object(attributes, indent)
    } else {
      const base = resultRowType(result, ctx)
      const declared = overrides.returned(routine, base, nullable)
      row = declared?.value ?? base
      nullable = declared?.nullable ?? nullable
    }
    if (!nullable) return result.setof ? `${row}[]` : row
    return result.setof ? `(${row} | null)[]` : `${row} | null`
  }

  const setofOptionsOf = (r: RoutineDescriptor, indent: string): string | undefined => {
    if (r.setof === null) return undefined
    const { isSetofReturn, elementType } = r.setof
    const c = isSetofReturn && elementType !== null ? classifyType(elementType, ctx) : undefined
    // An array of rows of a table (`SETOF users[]`) is a set of arrays, which are scalars: it names no relation.
    const relation = c?.kind === 'relation' && c.dims === 0 ? c.name : ''
    return object(
      [
        { name: 'from', type: quote('*') },
        { name: 'to', type: quote(relation) },
        { name: 'isOneToOne', type: 'false' },
        { name: 'isSetofReturn', type: String(isSetofReturn) },
        // What the result is, said by the descriptor (the form the planner reads too, `scalar: true` of a planned call)
        // and not left to the consumer to guess from the type of `Returns`, which a declaration of the result can change:
        // a `jsonb` set declared `{ a: number }` still answers `{"pgrst_scalar":{"a":1}}` for `single()`, and a `jsonb`
        // function declared `number[]` answers one value, `[1]`. True for a set of scalars and for one scalar (an array
        // is its value, not rows), false for a set of rows (a table, a composite, `RETURNS TABLE`).
        {
          name: 'isScalar',
          type: String(r.result.form === 'setof-scalar' || r.result.form === 'single-scalar'),
        },
      ],
      indent
    )
  }

  /**
   * `Args` of an overload. With a `variant` (the keys a call carries of the arguments the overrides file's variants
   * are about, `affected`) those are required and the other affected ones are `never`, so a call that carries some
   * other combination fits no member. The arguments no variant names keep what the catalog says.
   */
  const argsOf = (
    r: RoutineDescriptor,
    indent: string,
    variant?: readonly string[],
    affected: ReadonlySet<string> = new Set()
  ): string => {
    if (r.args.length === 0) return 'Record<string, never>'
    const seen = new Set<string>()
    const members: Member[] = []
    // An argument a call sends takes NULL (omitting it selects the default, an explicit NULL is a value), unless its
    // type excludes it (a NOT NULL domain), or the file declares the result of a STRICT function never NULL, which holds
    // only of a call that sends none: a call that leaves out an argument that defaults to NULL sends one, so that
    // argument is required. The body of the request is neither: it is whatever the request holds. A type that holds NULL
    // itself (`unknown`, `JsonIn`) has it taken out of the top level, not of a JSON document's members.
    const strictNeverNull = requiresNullDefaults(r) && overrides.declaresNeverNull(r.signature.id)
    for (const arg of r.args) {
      if (seen.has(arg.name)) continue
      seen.add(arg.name)
      const listed = variant?.includes(arg.name) ?? false
      const absent = variant !== undefined && !listed && affected.has(arg.name)
      const isNamed = r.transport.body === null
      const refusesNull = isNamed && (strictNeverNull || r.nonNullArgs.includes(arg.name))
      const sent = strictNeverNull && arg.nullDefault
      let type = 'never'
      if (!absent) {
        const base = tsTypeOf(arg.type, argCtx)
        const declared = overrides.argType(r.signature.id, arg.name, base)
        if (isNamed && !refusesNull && (declared !== base || !NULLABLE_TYPE.test(base)))
          type = `${declared} | null`
        else if (refusesNull && (declared !== base || HOLDS_NULL.test(base)))
          type = `NonNullable<${declared}>`
        else type = declared
      }
      members.push({
        name: arg.name,
        optional: absent || (!listed && !sent && !r.requiredKeys.includes(arg.name)),
        type,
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
      // one member per overload, and per variant of the key sets the overrides file allows a call of it
      const expanded = overloads.flatMap((r) => {
        const variants = overrides.within(`database ${r.signature.id} Args`, () =>
          overrides.variantsOf(r.signature.id)
        )
        const affected = new Set(variants.flat())
        return (variants.length === 0 ? [undefined] : variants).map((variant) => ({
          r,
          variant,
          affected,
        }))
      })
      const memberIndent = expanded.length === 1 ? inner : inner + '  '
      const returned = new Map(
        overloads.map((r) => [
          r,
          overrides.within(`database ${r.signature.id} Returns`, () =>
            returnsOf(r, memberIndent + '  ')
          ),
        ])
      )
      const members = expanded.map(({ r, variant, affected }) => {
        const setofOptions = setofOptionsOf(r, memberIndent + '  ')
        const args = overrides.within(`database ${r.signature.id} Args`, () =>
          argsOf(r, memberIndent + '  ', variant, affected)
        )
        const body =
          `${memberIndent}  Args: ${args}\n${memberIndent}  Returns: ${returned.get(r)}` +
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
