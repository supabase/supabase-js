import { domainChain, normalizeType, type NormalizedType } from '../printer/pg-types'
import { BUILTIN_TYPES } from './builtin-types'
import type { AggregateOverloads } from './types'

/** Whether two type spellings name the same type: the planner's `sameTypeRef`, on the normalised spellings. */
function sameType(a: NormalizedType, b: NormalizedType): boolean {
  return a.schema === b.schema && a.name === b.name && a.dims === b.dims
}

/**
 * A type and the base types of the domains it is a domain over, nearest first, however long the chain (the planner's
 * `baseChain`). `undefined` for a chain that cannot be followed to its end: every link must be a domain the catalog
 * describes with a base, a user type it describes that is none, or a `pg_catalog` type the tracer knows by name
 * (`BUILTIN_TYPES`, after `normalizeType`). Anything else leaves it open, and every candidate then applies: a user type
 * the catalog does not describe, which may be a domain over a base nothing says, and a spelling that is not a type name
 * (the empty one, an unread modifier, fields `normalizeType` does not know).
 */
function baseChain(overloads: AggregateOverloads, type: string): NormalizedType[] | undefined {
  let unresolved = false
  // a spelling the printer cannot read is no type to follow: nothing says which candidates it excludes
  const read = (text: string): NormalizedType => {
    const normalized = normalizeType(text)
    if (normalized.unreadable) unresolved = true
    return normalized
  }
  const chain = domainChain(
    read(type),
    (t) => JSON.stringify([t.schema, t.name, t.dims]),
    (at) => {
      if (at.schema === undefined || at.schema === 'pg_catalog') {
        // no domain, but the end of the chain only where the name is one of a type of `pg_catalog`
        if (!BUILTIN_TYPES.has(at.name)) unresolved = true
        return undefined
      }
      if (at.dims > 0) return undefined
      const domain = overloads.domains.find((d) => d.schema === at.schema && d.name === at.name)
      if (
        domain === undefined &&
        overloads.described !== undefined &&
        !overloads.described.some((d) => d.schema === at.schema && d.name === at.name)
      )
        unresolved = true
      return domain && read(domain.base)
    }
  )
  return unresolved ? undefined : chain
}

/** `anyelement`, `anyarray`, `"any"`, `record`: an argument of a pseudo type takes whatever it is given. */
function polymorphic(type: string): boolean {
  const bare = type.replace(/"/g, '')
  return !bare.includes('.') && (bare.startsWith('any') || bare === 'record')
}

/**
 * Whether a function or aggregate named like the builtin aggregate may be called instead of it, for an operand of
 * type `operand` (`undefined` when it is not known, which every candidate then applies to). This is the planner's
 * `aggregateOverloaded` (`Planner/Supplementary.hs`): PostgreSQL prefers a candidate whose argument fits the operand
 * better than the builtin `count("any")`, so the builtin's type cannot be claimed. A candidate applies when its
 * argument is the operand's type or a domain base of it, a polymorphic or pseudo type, or a type the operand converts
 * to implicitly; an array argument may also be `VARIADIC`, which the catalog does not say, so its element counts too.
 * A schema of the path the catalog does not list may hold one as well.
 */
export function aggregateOverloaded(
  overloads: AggregateOverloads,
  operand: string | undefined
): boolean {
  if (overloads.unknownSchema) return true
  const operands = operand === undefined ? undefined : baseChain(overloads, operand)
  const implicit = (source: NormalizedType, target: NormalizedType): boolean =>
    overloads.implicitCasts.some(
      (c) => sameType(normalizeType(c.source), source) && sameType(normalizeType(c.target), target)
    )
  const accepts = (ops: readonly NormalizedType[], argument: string): boolean => {
    if (polymorphic(argument)) return true
    const chain = baseChain(overloads, argument)
    return (
      chain === undefined || ops.some((o) => chain.some((t) => sameType(o, t) || implicit(o, t)))
    )
  }
  return overloads.candidates.some((argument) => {
    if (operands === undefined) return true
    return (
      accepts(operands, argument) ||
      (argument.endsWith('[]') && accepts(operands, argument.slice(0, -2)))
    )
  })
}
