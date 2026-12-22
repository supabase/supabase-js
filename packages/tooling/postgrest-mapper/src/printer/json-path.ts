import type { JsonPathStep } from '@supabase/postgrest-planner'
import { quote } from './literal'

/**
 * `[{ op: '->'; key: 'servers' }, { op: '->'; index: 0 }, { op: '->>'; key: 'region' }]`: the steps of a JSON path as the
 * helper types read them. A key and an index stay apart (`->'0'` is not `->0`), and so does the operator, which tells the
 * value from its text.
 */
export function printJsonPath(path: readonly JsonPathStep[]): string {
  const steps = path.map(
    (s) => `{ op: ${quote(s.op)}; ${'key' in s ? `key: ${quote(s.key)}` : `index: ${s.index}`} }`
  )
  return `[${steps.join(', ')}]`
}

/** Whether the path reads text (`->>`), which is the last step's say: that step is the one that converts. */
export const readsText = (path: readonly JsonPathStep[]): boolean =>
  path[path.length - 1]?.op === '->>'

/** `import('...').PgrstJson<column, path>`, or `PgrstJsonText` for a path that ends in `->>` */
export function jsonValueType(
  importFrom: string,
  columnType: string,
  path: readonly JsonPathStep[]
): string {
  const helper = readsText(path) ? 'PgrstJsonText' : 'PgrstJson'
  return `import(${quote(importFrom)}).${helper}<${columnType}, ${printJsonPath(path)}>`
}

/** `import('...').PgrstJsonNull<column, path>`: whether a JSON `null` can be the value a `->` path reads */
export function jsonNullType(
  importFrom: string,
  columnType: string,
  path: readonly JsonPathStep[]
): string {
  return `import(${quote(importFrom)}).PgrstJsonNull<${columnType}, ${printJsonPath(path)}>`
}

/**
 * The expression a fact on a JSON path is about: the column and every step, with their operators (`data->'a'->0->>'b'`).
 * Two paths are the same expression when this text is the same, so a fact reaches only a field that reads exactly what
 * the filter tested. It starts with a NUL, which a column name cannot hold, so it is never a column's own key.
 */
export const jsonExpr = (column: string, path: readonly JsonPathStep[]): string =>
  `\0${column}${path.map((s) => `${s.op}${'key' in s ? quote(s.key) : s.index}`).join('')}`
