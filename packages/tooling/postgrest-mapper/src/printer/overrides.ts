import { columnKey, type ColumnRef } from '../keys'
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

const claimId = (ref: ColumnRef, dimension: Dimension): string => `${columnKey(ref)}|${dimension}`

/** `import('./supabase.overrides.js').Overrides['columns']['public.t.c']['read']`: a declaration, as a type of the overrides file */
export const declarationOf = (specifier: string, key: string, dimension: Dimension): string =>
  `import(${quote(specifier)}).Overrides['columns'][${quote(key)}][${quote(dimension)}]`

/**
 * The declarations of the overrides file, as the printer applies them. Every column type of the generated module goes
 * through `type` and every key placement through `optional`, so what a declaration changes is decided here and
 * nowhere else: `Row`, `Insert`, `Update` and the rows of the planned selects print from the same answers.
 */
export class PrintedOverrides {
  private readonly claims = new Map<string, ColumnClaim>()
  private readonly applied = new Map<string, { claim: ColumnClaim; sites: Set<string> }>()
  private pending: ColumnClaim[] | undefined

  /** `specifier` is how the generated module names the overrides file: relative to it, NodeNext style (`./x.js`) */
  constructor(
    private readonly specifier: string,
    claims: readonly ColumnClaim[]
  ) {
    for (const claim of claims) this.claims.set(claimId(claim.ref, claim.dimension), claim)
  }

  /** Runs `print` for the member or entry named `site`; what it applied is recorded once it returns, not when it throws. */
  within<T>(site: string, print: () => T): T {
    const pending: ColumnClaim[] = []
    this.pending = pending
    try {
      const outcome = print()
      for (const claim of pending) {
        const id = claimId(claim.ref, claim.dimension)
        const entry = this.applied.get(id) ?? { claim, sites: new Set<string>() }
        this.applied.set(id, entry)
        entry.sites.add(site)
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
      this.pending?.push(claim)
    }
    const value = claim.value ? this.valueOf(claim) : base
    return `${value}${(declaredNullable ?? nullable) ? ' | null' : ''}`
  }

  /** Whether the key of an `Insert` or `Update` member is optional: the declared requirement in place of `optional`. */
  optional(ref: ColumnRef, dimension: Dimension, optional: boolean): boolean {
    const claim = this.claims.get(claimId(ref, dimension))
    if (claim?.required === undefined) return optional
    if (claim.required === optional) this.pending?.push(claim)
    return !claim.required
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
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
