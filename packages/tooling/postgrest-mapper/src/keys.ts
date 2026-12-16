import type { OperandRequest, PlanTarget, SelectRequest } from './types'

/**
 * The key a `SupabaseSelects` entry is stored under, for one concrete schema: `${kind}|${schema}|${relation}|${select}`,
 * with the function name as `relation` for kind `f` (`Key` in postgrest-js `src/types/planner/lookup.ts`). The select is
 * the raw cooked string. An rpc entry's key doesn't carry the key set or the method: they live in the entry's `calls`.
 */
export function selectKey(target: PlanTarget, schema: string, select: string): string {
  const name = target.kind === 'f' ? target.function : target.relation
  return `${target.kind}|${schema}|${name}|${select}`
}

/** The key of a `SupabaseOperands` entry: the select key plus `|operand` (`OKey` in `lookup.ts`). */
export function operandKey(
  target: PlanTarget,
  schema: string,
  select: string,
  operand: string
): string {
  return `${selectKey(target, schema, select)}|${operand}`
}

/**
 * The key of a `SupabaseOperands` entry for an `.order()` column: `order|` before the select key
 * (`OrdKey` in `lookup.ts`). A select key starts with its kind (`r`, `w` or `f`), so no filter operand key can be one
 * of these, whatever the column is called. The column of an order through `{ referencedTable: table }` belongs to that
 * embed: its key is `order@${table}|` before the select key, so it can't be the key of a root order column (which
 * starts with `order|`) whatever the table or the column is called.
 */
export function orderKey(
  target: PlanTarget,
  schema: string,
  select: string,
  column: string,
  table?: string
): string {
  return `order${table === undefined ? '' : `@${table}`}|${operandKey(target, schema, select, column)}`
}

/** Every concrete key of a request, one per schema (`'exposed'` has none until it is expanded). */
export function requestKeys(request: SelectRequest | OperandRequest): string[] {
  const { target, select } = request
  if (target.schemas === 'exposed') return []
  return target.schemas.map((schema) =>
    'operand' in request
      ? request.via === 'order'
        ? orderKey(target, schema, select, request.operand, request.table)
        : operandKey(target, schema, select, request.operand)
      : selectKey(target, schema, select)
  )
}

/**
 * Joins the parts of an identity with dots, escaping a dot or a backslash inside a part with a backslash, so no choice
 * of names makes two identities one key: `public."a.b".c` is `public.a\.b.c`, `public.a."b.c"` is `public.a.b\.c`.
 * Every key of a relation or a column, and every spelling a declaration names one by, is written this way.
 */
export function joinKey(...parts: readonly string[]): string {
  return parts.map((part) => part.replace(/[\\.]/g, '\\$&')).join('.')
}

/**
 * The parts of a key `joinKey` wrote, or undefined for text that is not one (a backslash that escapes nothing, or ends
 * the key). A part may be empty: it is for the caller to say that is no name.
 */
export function splitKey(key: string): string[] | undefined {
  const parts: string[] = ['']
  for (let i = 0; i < key.length; i++) {
    const char = key[i]!
    if (char === '.') parts.push('')
    else if (char === '\\') {
      const next = key[++i]
      if (next !== '.' && next !== '\\') return undefined
      parts[parts.length - 1] += next
    } else parts[parts.length - 1] += char
  }
  return parts
}

/**
 * The key of a relation in the maps the generation shares between the planner step, the cache and the printers
 * (`plans`, `traces`): `schema.name` by `joinKey`. An ordinary name reads `public.users`. This is an internal identity,
 * not an emitted string: `SupabaseColumnType` keys and type names keep their own spelling.
 */
export function relationKey(schema: string, name: string): string {
  return joinKey(schema, name)
}

/** A stored column: its relation and its name. */
export interface ColumnRef {
  schema: string
  relation: string
  column: string
}

/**
 * The key of a column in the maps the generation shares between the planner step, the cache and the printers
 * (`jsonSchemas`): the three parts as a JSON array, so no choice of names makes two columns one key. An internal
 * identity, not an emitted string: `columnTypeKey` is what a `SupabaseColumnType` is keyed by.
 */
export function columnKey(column: ColumnRef): string {
  return JSON.stringify([column.schema, column.relation, column.column])
}

/**
 * What a declaration names a column by: `schema.relation.column` by `joinKey`, the spelling of the `columns` keys of the
 * overrides file. It is the identity of a column in the words of a declaration; `columnTypeKey` is not.
 */
export const declaredColumnKey = (column: ColumnRef): string =>
  joinKey(column.schema, column.relation, column.column)

/**
 * The key a `SupabaseColumnType<K, ...>` carries: `schema.relation.column`, the spelling `SupabaseColumnTypes`
 * augmentations are written against. It is a display spelling, so two columns can share it; never look anything up by it.
 */
export function columnTypeKey(column: ColumnRef): string {
  return `${column.schema}.${column.relation}.${column.column}`
}
