import type { QualifiedName, ShapeEmbed, ShapeEmbedReason } from '@supabase/postgrest-planner'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import { quote } from './literal'

/** The three independent views of a column: what a select returns, what an insert takes, what an update takes. */
export type Dimension = 'read' | 'insert' | 'update'

/** One validated declaration of one dimension of one column (`supabase.overrides.ts`). */
export interface ColumnClaim {
  /** The column of the relation the declaration names (a view column is keyed on the view) */
  ref: ColumnRef
  /** The key as written in the file: the property of `Overrides['columns']` the declaration is under */
  key: string
  dimension: Dimension
  /** A `value` type was declared: the printed type is a reference to it */
  value: boolean
  nullable?: boolean
  required?: boolean
}

/** Where a claim changed what was printed: `sites` are the database members and the select entries, sorted. */
export interface ClaimApplication {
  key: string
  dimension: Dimension
  sites: string[]
}

/** An `!inner` descendant of an embed a declaration vouches for, reached by the foreign key `via` to `target`. */
export interface EmbedRequirement {
  via: string
  /** `relationKey` of the relation */
  target: string
  requires: EmbedRequirement[]
}

/**
 * One validated declaration that a to-one embed is present: it names a relationship, not a query, and applies to every
 * planned embed over it (`queries` narrows that to some selects).
 */
export interface EmbedClaim {
  /** `relationKey` of the relation the embed hangs from */
  origin: string
  /** The foreign key constraint of the relationship */
  via: string
  /** `relationKey` of the relation the embed reads */
  target: string
  /** The `!inner` descendants it vouches for: an embed with one that is not listed here keeps its null */
  requires: EmbedRequirement[]
  /** The keys of the selects it is narrowed to; none for every one */
  queries: string[]
}

/** Where an embed claim changed what was printed (`sites`: a select and the path of the embed in it, sorted). */
export interface EmbedApplication {
  claim: EmbedClaim
  sites: string[]
  /** Every embed it reached was present already: it changed nothing */
  redundant: boolean
  /** It reached an embed that stays null (for a reason a declaration does not remove) and changed none */
  inert: boolean
}

/** A to-one embed the generation proved present: the relationship (relations as `schema.relation`) and how. */
export interface EmbedProof {
  origin: string
  via: string
  target: string
  basis: string
}

/**
 * Why a to-one embed is nullable that a declaration may say is present: what only the data can tell (a view or a
 * nullable key, a row the key does not prove, the descendants an `!inner` join needs). The other nulls are not the
 * declaration's to remove: a mutation's embed, a filter, the rows of a function, a nullable parent it is spread into.
 */
const CLAIMABLE: ReadonlySet<ShapeEmbedReason> = new Set<ShapeEmbedReason>([
  'nested-inner',
  'inverse-o2o',
  'view-origin',
  'view-origin-traceable',
  'view-target',
  'nullable-fk-column',
  'inherited-source',
  'fk-not-validated',
  'fk-unknown',
])

const claimId = (ref: ColumnRef, dimension: Dimension): string => `${columnKey(ref)}|${dimension}`
const embedId = (origin: string, via: string, target: string): string =>
  JSON.stringify([origin, via, target])

/** Whether every `!inner` descendant of `embed`, however deep a chain of them goes, is one `requires` lists. */
function covered(embed: ShapeEmbed, requires: readonly EmbedRequirement[]): boolean {
  return embed.shape.embeds.every((kid) => {
    if (kid.join !== 'inner') return true
    const constraint = kid.relationship?.constraint
    const target = relationKey(kid.target.schema, kid.target.name)
    const required = requires.find((r) => r.via === constraint && r.target === target)
    return required !== undefined && covered(kid, required.requires)
  })
}

/** `import('./supabase.overrides.js').Overrides['columns']['public.t.c']['read']`: a declaration, as a type of the overrides file */
export const declarationOf = (specifier: string, key: string, dimension: Dimension): string =>
  `import(${quote(specifier)}).Overrides['columns'][${quote(key)}][${quote(dimension)}]`

/**
 * The declarations of the overrides file, as the printer applies them. Every column type of the generated module goes
 * through `type` and every key placement through `optional`, so what a declaration changes is decided here and
 * nowhere else: `Row`, `Insert`, `Update` and the rows of the planned selects print from the same answers. The same
 * goes for the nullability of a to-one embed, which `embedPresent` answers.
 */
export class PrintedOverrides {
  private readonly claims = new Map<string, ColumnClaim>()
  private readonly embedClaims = new Map<string, EmbedClaim>()
  private readonly applied = new Map<string, { claim: ColumnClaim; sites: Set<string> }>()
  private readonly embedsApplied = new Map<
    string,
    { claim: EmbedClaim; sites: Set<string>; proven: number; kept: number }
  >()
  private readonly proofs = new Map<string, EmbedProof>()
  private pending: Pending | undefined

  /** `specifier` is how the generated module names the overrides file: relative to it, NodeNext style (`./x.js`) */
  constructor(
    private readonly specifier: string,
    claims: readonly ColumnClaim[],
    embeds: readonly EmbedClaim[] = []
  ) {
    for (const claim of claims) this.claims.set(claimId(claim.ref, claim.dimension), claim)
    for (const claim of embeds) {
      this.embedClaims.set(embedId(claim.origin, claim.via, claim.target), claim)
    }
  }

  /**
   * Runs `print` for the member or entry named `site`; what it applied is recorded once it returns, not when it throws.
   * `query` is the key of the select the entry prints, which an embed claim can be narrowed to.
   */
  within<T>(site: string, print: () => T, query?: string): T {
    const pending: Pending = { query, claims: [], embeds: [], proofs: [] }
    this.pending = pending
    try {
      const outcome = print()
      for (const claim of pending.claims) {
        const id = claimId(claim.ref, claim.dimension)
        const entry = this.applied.get(id) ?? { claim, sites: new Set<string>() }
        this.applied.set(id, entry)
        entry.sites.add(site)
      }
      for (const { claim, path, outcome } of pending.embeds) {
        const id = embedId(claim.origin, claim.via, claim.target)
        const entry = this.embedsApplied.get(id) ?? {
          claim,
          sites: new Set<string>(),
          proven: 0,
          kept: 0,
        }
        this.embedsApplied.set(id, entry)
        if (outcome === 'changed') entry.sites.add(`${site} @ ${path}`)
        else entry[outcome] += 1
      }
      for (const proof of pending.proofs) {
        this.proofs.set(JSON.stringify([proof.origin, proof.via, proof.target, proof.basis]), proof)
      }
      return outcome
    } finally {
      this.pending = undefined
    }
  }

  /**
   * The type of a column as a member: the declared value (a reference to it in the overrides file) in place of `base`,
   * and the declared nullability in place of `nullable`. With `valueOnly` the nullability stays the caller's: the
   * value of an aggregate is the column's, whether it is null is the planner's to say.
   */
  type(
    ref: ColumnRef,
    dimension: Dimension,
    base: string,
    nullable: boolean,
    valueOnly = false
  ): string {
    const claim = this.claims.get(claimId(ref, dimension))
    if (!claim) return `${base}${nullable ? ' | null' : ''}`
    const declaredNullable = valueOnly ? undefined : claim.nullable
    if (claim.value || (declaredNullable !== undefined && declaredNullable !== nullable)) {
      this.pending?.claims.push(claim)
    }
    const value = claim.value ? this.valueOf(claim) : base
    return `${value}${(declaredNullable ?? nullable) ? ' | null' : ''}`
  }

  /**
   * The type of a column of the rows of a function whose body's trace found it is the stored column `ref` unchanged: the
   * declared value in place of `base`. `nullable` is what the rows leave of its NULL, `floor` what is left once the
   * stored column's own NULL is gone: a declaration that the column is never NULL lowers `nullable` to `floor`, no further.
   */
  rowType(ref: ColumnRef, base: string, nullable: boolean, floor: boolean): string {
    const claim = this.claims.get(claimId(ref, 'read'))
    if (!claim) return `${base}${nullable ? ' | null' : ''}`
    const removed = claim.nullable === false && nullable && !floor
    if (claim.value || removed) this.pending?.claims.push(claim)
    const value = claim.value ? this.valueOf(claim) : base
    return `${value}${nullable && !removed ? ' | null' : ''}`
  }

  /** Whether the key of an `Insert` or `Update` member is optional: the declared requirement in place of `optional`. */
  optional(ref: ColumnRef, dimension: Dimension, optional: boolean): boolean {
    const claim = this.claims.get(claimId(ref, dimension))
    if (claim?.required === undefined) return optional
    if (claim.required === optional) this.pending?.claims.push(claim)
    return !claim.required
  }

  /**
   * Whether a to-one `embed` of `origin` can be null, given that the planner and the traces say `nullable`: a
   * declaration that it is present removes the null the data decides, never one a filter, a mutation, a spread or the
   * rows of a function make. An embed with an `!inner` descendant is present only when the declaration lists the
   * descendant too, for the join drops the parent row that has none.
   */
  embedPresent(origin: QualifiedName, embed: ShapeEmbed, nullable: boolean): boolean {
    const via = embed.relationship?.constraint
    if (!via || embed.cardinality !== 'one') return nullable
    const claim = this.embedClaims.get(
      embedId(
        relationKey(origin.schema, origin.name),
        via,
        relationKey(embed.target.schema, embed.target.name)
      )
    )
    const pending = this.pending
    if (!claim || !pending) return nullable
    if (claim.queries.length > 0 && !claim.queries.includes(pending.query ?? '')) return nullable
    const path = embed.path.join('.')
    if (!nullable) {
      pending.embeds.push({ claim, path, outcome: 'proven' })
      return false
    }
    if (embed.spread || !CLAIMABLE.has(embed.reason) || !covered(embed, claim.requires)) {
      pending.embeds.push({ claim, path, outcome: 'kept' })
      return true
    }
    pending.embeds.push({ claim, path, outcome: 'changed' })
    return false
  }

  /** Records that a to-one embed is proven present, and how. */
  provedEmbed(origin: QualifiedName, embed: ShapeEmbed, basis: string): void {
    const via = embed.relationship?.constraint
    if (!via) return
    this.pending?.proofs.push({
      origin: `${origin.schema}.${origin.name}`,
      via,
      target: `${embed.target.schema}.${embed.target.name}`,
      basis,
    })
  }

  /** `import('./supabase.overrides.js').Overrides['columns']['public.t.c']['read']['value']` */
  private valueOf(claim: ColumnClaim): string {
    return `${declarationOf(this.specifier, claim.key, claim.dimension)}['value']`
  }

  /** What each declaration changed, sorted by key then dimension. */
  applications(): ClaimApplication[] {
    return [...this.applied.values()]
      .map(({ claim, sites }) => ({
        key: claim.key,
        dimension: claim.dimension,
        sites: [...sites].sort(),
      }))
      .sort((a, b) => compare(a.key, b.key) || compare(a.dimension, b.dimension))
  }

  /** What each embed declaration changed, and which ones found nothing to change. */
  embedApplications(): EmbedApplication[] {
    return [...this.embedsApplied.values()].map(({ claim, sites, proven, kept }) => ({
      claim,
      sites: [...sites].sort(),
      redundant: sites.size === 0 && kept === 0 && proven > 0,
      inert: sites.size === 0 && kept > 0,
    }))
  }

  /** The to-one embeds proven present, sorted. */
  embedProofs(): EmbedProof[] {
    return [...this.proofs.values()].sort(
      (a, b) =>
        compare(a.origin, b.origin) ||
        compare(a.via, b.via) ||
        compare(a.target, b.target) ||
        compare(a.basis, b.basis)
    )
  }
}

/** What a print of one member or entry applied so far. */
interface Pending {
  query: string | undefined
  claims: ColumnClaim[]
  embeds: { claim: EmbedClaim; path: string; outcome: 'changed' | 'proven' | 'kept' }[]
  proofs: EmbedProof[]
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
