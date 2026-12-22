import type { ResultShape, ShapeEmbed } from '@supabase/postgrest-planner'
import { DiagnosticCode } from '../content-mapper/options'
import { relationKey, splitKey } from '../keys'
import type { PrintedRelation } from '../printer/column-facts'
import { hopOf, type EmbedClaim, type EmbedRequirement } from '../printer/overrides'
import type { ComputedVia, DumpRelationship, RelationName } from '../schema/relationships'
import type { DeclaredEmbed, DeclaredRequirement, DeclaredString, OverrideFinding } from './read'

/** A planned select: the result shape the planner gave for the key. */
export interface PlannedSelect {
  key: string
  shape: ResultShape
}

/** What the database and the planner say, as far as an embed declaration is checked against it. */
export interface EmbedFacts {
  printed: ReadonlyMap<string, PrintedRelation>
  schemas: ReadonlySet<string>
  /** The foreign-key and computed relationships PostgREST offers, views included */
  relationships: readonly DumpRelationship[]
  /** What a declaration calls the computed relationship of a function */
  computedVia: ComputedVia
  selects: readonly PlannedSelect[]
  /**
   * The keys of the rpc selects with a range no planned key set reached: the planner never said what they answer, so
   * `selects` has no shape of theirs, and that they lack an embed or a path below it is not known
   */
  unverified: ReadonlySet<string>
}

/** An embed declaration that passed validation. */
export interface ValidEmbedClaim {
  claim: EmbedClaim
  /** As written: the manifest says what the project declared in its own words */
  declared: DeclaredEmbed
  reason: string
  /** A select it reaches has a range of unknown shape (`EmbedFacts.unverified`): it was not refused for what the planned shapes lack */
  unverified?: true
}

type Report = (
  code: number,
  message: string,
  at: number,
  severity?: OverrideFinding['severity']
) => void

/** How a message names an embed declaration, in the words of the file. */
export const embedLabel = (embed: DeclaredEmbed): string =>
  `embed '${embed.origin?.value}' to '${embed.target?.value}' via '${embed.via?.value}'`

const keyOf = (name: RelationName): string => relationKey(name.schema, name.name)
/** A relation spelled as a declaration writes it, as `keyOf` writes it; the text itself when it is not a spelling */
const canonicalRelation = (text: string): string => {
  const parts = splitKey(text)
  return parts?.length === 2 ? relationKey(parts[0]!, parts[1]!) : text
}
const idOf = (origin: string, via: string, target: string): string =>
  JSON.stringify([origin, via, target])

/** Every embed of the planned selects, with the relation it hangs from, empty ones (`rel!inner()`) included. */
function* embedsOf(
  shape: ResultShape
): Generator<{ origin: RelationName; embed: ShapeEmbed }, void, undefined> {
  for (const embed of shape.embeds) {
    yield { origin: shape.relation, embed }
    yield* embedsOf(embed.shape)
  }
}

/**
 * Checks every embed declaration against the relationships PostgREST offers and the selects the planner planned, and
 * keeps the ones that hold. A relationship is a foreign key by its constraint, or a computed relationship by the
 * signature of its function. A declaration names one and says its to-one embed is present, which only the
 * data can promise: it is refused for a relationship that is not one, for a to-many one (an array is never null), and
 * for a path or a query no planned select has.
 */
export function validateEmbeds(
  declared: readonly DeclaredEmbed[],
  facts: EmbedFacts,
  report: Report
): ValidEmbedClaim[] {
  const offered = new Map<string, DumpRelationship[]>()
  for (const r of facts.relationships) {
    const id = idOf(keyOf(r.origin), r.via, keyOf(r.target))
    offered.set(id, [...(offered.get(id) ?? []), r])
  }

  const resolve = (name: DeclaredString, what: string, where: string): RelationName | undefined => {
    const unknown = (message: string): undefined => {
      report(DiagnosticCode.OverridesUnknownTarget, `${where}: ${message}`, name.at)
      return undefined
    }
    const parts = splitKey(name.value)
    if (parts?.length !== 2 || parts.some((part) => part === '')) {
      return unknown(
        `'${what}' must be a relation as 'schema.relation', where a dot or a backslash inside a name is escaped with a backslash, not '${name.value}'`
      )
    }
    const [schema, relation] = parts as [string, string]
    const hit = facts.printed.get(relationKey(schema, relation))
    if (hit) return hit.relation
    return facts.schemas.has(schema)
      ? unknown(`'${schema}' has no table or view '${relation}' the API serves`)
      : unknown(`the API does not serve a schema named '${schema}'`)
  }

  const valid: ValidEmbedClaim[] = []
  const seen = new Set<string>()
  for (const embed of declared) {
    const { origin, via, target } = embed
    if (!origin || !via || !target) continue // the reader reported it
    const written = idOf(origin.value, via.value, target.value)
    if (seen.has(written)) continue // the reader reported the second one
    seen.add(written)
    const where = embedLabel(embed)
    const from = resolve(origin, 'origin', where)
    const to = resolve(target, 'target', where)
    if (!from || !to) continue
    const id = idOf(keyOf(from), via.value, keyOf(to))

    // ---- the relationship: one PostgREST offers, and a to-one one
    const matches = offered.get(id) ?? []
    if (matches.length === 0) {
      // the relations the key relates, as a pair whichever way the relationship runs: the tables' own, else the views'
      const named = facts.relationships.filter((r) => r.via === via.value)
      const relates = [
        ...new Set(
          (named.some((r) => !r.derived) ? named.filter((r) => !r.derived) : named).map((r) =>
            [keyOf(r.origin), keyOf(r.target)].sort().join(' and ')
          )
        ),
      ]
      report(
        relates.length === 0
          ? DiagnosticCode.OverridesUnknownTarget
          : DiagnosticCode.OverridesNotARelationship,
        relates.length === 0
          ? `${where}: no relation the API serves has a foreign key or a computed relationship named '${via.value}' (a key of a table the API does not serve is not one, nor is one a view does not select)`
          : `${where}: PostgREST offers no relationship between them through '${via.value}', which relates ${relates.join(', ')}`,
        embed.at
      )
      continue
    }
    const toOne = new Set(matches.filter((r) => r.toOne).map((r) => `${r.kind}${r.parent}`))
    if (toOne.size === 0) {
      report(
        DiagnosticCode.OverridesToMany,
        `${where}: the relationship is to-many, its embed is an array that is never null: there is nothing to declare`,
        embed.at
      )
      continue
    }
    if (toOne.size > 1) {
      report(
        DiagnosticCode.OverridesNotARelationship,
        `${where}: the relationship runs both ways between a relation and itself, and a declaration cannot say which one it means`,
        embed.at
      )
      continue
    }

    if (!embed.reasonRejected && (embed.reason === undefined || embed.reason.value.trim() === '')) {
      report(
        DiagnosticCode.OverridesMissingReason,
        `${where} needs a reason: say why the database cannot prove the embed is present`,
        embed.reason?.at ?? embed.at
      )
    }
    if (!embed.nullable) {
      if (!embed.rejected) {
        report(DiagnosticCode.OverridesRedundant, `${where} declares nothing`, embed.at, 'warning')
      }
      continue
    }

    // ---- what the planned selects have of it: the embeds over the relationship, and below them
    const occurrences = facts.selects.flatMap(({ key, shape }) =>
      [...embedsOf(shape)]
        .filter(
          (o) =>
            o.embed.cardinality === 'one' &&
            hopOf(o.origin, o.embed, facts.computedVia) === via.value &&
            keyOf(o.origin) === keyOf(from) &&
            keyOf(o.embed.target) === keyOf(to)
        )
        .map((o) => ({ key, embed: o.embed }))
    )
    // Precision loss, on purpose: a select with a range of unknown shape may have the embed, or the path below it, in
    // a shape nobody saw. A declaration is not refused for what the planned shapes lack, nor reported unused: it
    // applies to the shapes that are known only, so no narrowing is taken that the planner did not prove.
    const unverified =
      embed.queries.length === 0
        ? facts.unverified.size > 0
        : embed.queries.some((q) => facts.unverified.has(q.value))
    const requirementsOf = (
      parents: readonly ShapeEmbed[],
      requires: readonly DeclaredRequirement[]
    ): EmbedRequirement[] =>
      requires.flatMap((r) => {
        if (!r.via || !r.target) return [] // the reader reported it
        const kids = parents.flatMap((p) =>
          p.shape.embeds.filter(
            (k) =>
              k.join === 'inner' &&
              hopOf(p.shape.relation, k, facts.computedVia) === r.via!.value &&
              keyOf(k.target) === canonicalRelation(r.target!.value)
          )
        )
        const first = kids[0]
        if (!first) {
          if (unverified) return []
          report(
            DiagnosticCode.OverridesUnknownPath,
            `${where}: ${embed.queries.length > 0 ? 'none of the selects it is narrowed to has' : 'no planned select has'} an !inner embed of '${r.target.value}' through '${r.via.value}' below this embed`,
            r.at
          )
          return []
        }
        return [
          {
            via: r.via.value,
            target: keyOf(first.target),
            requires: requirementsOf(kids, r.requires),
          },
        ]
      })
    for (const query of embed.queries) {
      if (!occurrences.some((o) => o.key === query.value) && !facts.unverified.has(query.value)) {
        report(
          DiagnosticCode.OverridesUnmatchedQuery,
          `${where}: '${query.value}' is not a planned select with an embed over this relationship`,
          query.at
        )
      }
    }
    // the descendants are those of the embeds the declaration reaches: the selects it is narrowed to, when it is. A
    // narrowing that names no select has said so above: what is left to check them against is nothing.
    const reached = occurrences.filter(
      (o) => embed.queries.length === 0 || embed.queries.some((q) => q.value === o.key)
    )
    const requires =
      embed.queries.length > 0 && reached.length === 0
        ? []
        : requirementsOf(
            reached.map((o) => o.embed),
            embed.requires
          )

    valid.push({
      claim: {
        origin: keyOf(from),
        via: via.value,
        target: keyOf(to),
        requires,
        queries: embed.queries.map((q) => q.value),
      },
      declared: embed,
      reason: embed.reason?.value ?? '',
      ...(unverified ? { unverified: true as const } : {}),
    })
  }
  return valid
}
