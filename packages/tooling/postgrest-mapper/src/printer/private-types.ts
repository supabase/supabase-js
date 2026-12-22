import type { Supplementary } from '../schema'
import { memberName, quote } from './literal'

/**
 * `interface SupabasePrivateTypes { ... }`, indented for `declare global { ... }`: the enums that exposed relations and
 * functions refer to from schemas the database does not expose (`auth.action` as the element type of a public
 * function's argument), by schema and name. `SupabaseDatabase` has no member for those schemas, so nothing but the
 * members that name the type can reach it. Empty when there is none.
 */
export function printPrivateTypes(supplementary: Pick<Supplementary, 'referencedEnums'>): string {
  const bySchema = new Map<string, string[]>()
  for (const e of supplementary.referencedEnums) {
    const members = bySchema.get(e.schema) ?? []
    members.push(`      ${memberName(e.name)}: ${e.labels.map(quote).join(' | ') || 'never'}`)
    bySchema.set(e.schema, members)
  }
  if (bySchema.size === 0) return ''
  const schemas = [...bySchema].map(
    ([schema, members]) => `    ${memberName(schema)}: {\n${members.join('\n')}\n    }`
  )
  return `  interface SupabasePrivateTypes {\n${schemas.join('\n')}\n  }`
}
