import type { QualifiedName, ShapeEmbed, ShapeEmbedReason } from '@supabase/postgrest-planner'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import type { ComputedVia } from '../schema/relationships'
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

/** What a declaration says of a column of the rows of a function, or of its one value: `nonNull` is `nullable: false`. */
export interface FieldClaim {
  value: boolean
  nonNull: boolean
}

export type FunctionDimension = 'args' | 'returns'

/** One validated declaration about one overload of a function. */
export interface FunctionClaim {
  /** `schema.name(argument types)`: the key as written in the file and `RoutineDescriptor.signature.id` */
  key: string
  returns?: {
    /** The result (a scalar, an array, an anonymous record) is typed by the declared value */
    value: boolean
    /** `nullable: false` for the result as a whole */
    nonNull: boolean
    /** The columns of the rows, by name */
    fields: ReadonlyMap<string, FieldClaim>
  }
  args?: {
    /** The arguments typed by a declared value */
    values: ReadonlySet<string>
    /** The key sets of the arguments the variants name a call may carry, one tuple of keys each */
    variants: readonly (readonly string[])[]
  }
}

/** Where a function claim changed what was printed: `sites` are the database members and the select entries, sorted. */
export interface FunctionApplication {
  key: string
  dimension: FunctionDimension
  sites: string[]
}

/** The column of the rows of a function a type is printed for: the overload by its signature, and the column's name. */
export interface RoutineColumn {
  routine: string
  column: string
}

/**
 * What a declaration that a column of the rows of a function is never NULL cannot remove, when the column can be null:
 * `column` for one about a stored column the trace found the column is unchanged, `field` for one about the function's
 * field itself.
 */
export interface NullFloor {
  column: boolean
  field: boolean
}

/** No NULL the query is known to add: a declaration removes the column's NULL */
export const NO_FLOOR: NullFloor = { column: false, field: false }

/** An `!inner` descendant of an embed a declaration vouches for, reached by the relationship `via` to `target`. */
export interface EmbedRequirement {
  /** The foreign key constraint, or the signature of the function of a computed relationship */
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
  /** The foreign key constraint of the relationship, or the signature of the function of a computed one */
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

/**
 * One thing a declaration changed in what a print produced. `path` is where it sits in the output (the keys of the
 * members it is under, from the row of the entry or call), `scope` the call of an RPC entry it is in.
 */
export type Application = {
  /** What tells the same recording apart where a member is listed once per output it reaches (a spread) */
  readonly id: number
  readonly path: readonly string[]
  readonly scope?: string
} & Change

type Change =
  | { kind: 'column'; claim: ColumnClaim }
  | { kind: 'function'; claim: FunctionClaim; dimension: FunctionDimension }
  | {
      /** `nullable: false` of a column of the rows of a function, where the column can be null: removed, or kept by the query */
      kind: 'fieldNull'
      claim: FunctionClaim
      column: string
      outcome: 'removed' | 'kept'
    }
  | {
      kind: 'embed'
      claim: EmbedClaim
      /** The relations the embed is reached through (`embed.path`) */
      embedPath: string
      outcome: 'changed' | 'proven' | 'kept'
    }

/** `apps`, each `names` deeper in the output. */
export const under = (names: readonly string[], apps: readonly Application[]): Application[] =>
  apps.map((app) => ({ ...app, path: [...names, ...app.path] }))

/** A to-one embed the generation proved present: the relationship (relations as `schema.relation`) and how. */
export interface EmbedProof {
  origin: string
  via: string
  target: string
  basis: string
}

/**
 * Why a to-one embed is nullable that a declaration may say is present: what only the data can tell (a view or a
 * nullable key, a row the key does not prove or a function does not return, the descendants an `!inner` join needs). The other nulls are not the
 * declaration's to remove: a mutation's embed, a filter, the rows of a function, a nullable parent it is spread into.
 */
const CLAIMABLE: ReadonlySet<ShapeEmbedReason> = new Set<ShapeEmbedReason>([
  'nested-inner',
  'computed',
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
const functionId = (key: string, dimension: FunctionDimension): string => `${key}|${dimension}`
const embedId = (origin: string, via: string, target: string): string =>
  JSON.stringify([origin, via, target])

/**
 * What a declaration calls the relationship `embed` follows from the relation `origin`: its foreign key constraint, or
 * the signature of the function of a computed relationship. `undefined` for a many-to-many one, which has neither.
 */
export function hopOf(
  origin: QualifiedName,
  embed: ShapeEmbed,
  computedVia: ComputedVia
): string | undefined {
  const relationship = embed.relationship
  if (relationship?.constraint) return relationship.constraint
  return relationship?.function ? computedVia(relationship.function, origin) : undefined
}

/** Whether every `!inner` descendant of `embed`, however deep a chain of them goes, is one `requires` lists. */
function covered(
  embed: ShapeEmbed,
  requires: readonly EmbedRequirement[],
  computedVia: ComputedVia
): boolean {
  return embed.shape.embeds.every((kid) => {
    if (kid.join !== 'inner') return true
    const via = hopOf(embed.shape.relation, kid, computedVia)
    const target = relationKey(kid.target.schema, kid.target.name)
    const required = requires.find((r) => r.via === via && r.target === target)
    return required !== undefined && covered(kid, required.requires, computedVia)
  })
}

/** `import('./supabase.overrides.js').Overrides['columns']['public.t.c']['read']`: a declaration, as a type of the overrides file */
export const declarationOf = (specifier: string, key: string, dimension: Dimension): string =>
  `import(${quote(specifier)}).Overrides['columns'][${quote(key)}][${quote(dimension)}]`

/**
 * `import('./supabase.overrides.js').Overrides['functions']['public.f(bigint)']['returns']['value']`: a part of a
 * function declaration, as a type of the overrides file
 */
export const functionDeclarationOf = (
  specifier: string,
  key: string,
  path: readonly string[]
): string =>
  `import(${quote(specifier)}).Overrides['functions'][${quote(key)}]${path.map((part) => `[${quote(part)}]`).join('')}`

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
  private readonly functions = new Map<string, FunctionClaim>()
  private readonly functionsApplied = new Map<
    string,
    { claim: FunctionClaim; dimension: FunctionDimension; sites: Set<string> }
  >()
  private readonly fieldNulls = new Map<
    string,
    { claim: FunctionClaim; column: string; removed: number; kept: number }
  >()
  private pending: Pending | undefined
  private nextId = 0
  /** `relationKey` of the relation whose read claims are withheld while a member or entry prints (`withoutReadClaims`) */
  private unclaimed: string | undefined

  /** `specifier` is how the generated module names the overrides file: relative to it, NodeNext style (`./x.js`) */
  constructor(
    private readonly specifier: string,
    claims: readonly ColumnClaim[],
    embeds: readonly EmbedClaim[] = [],
    functions: readonly FunctionClaim[] = [],
    /** What a declaration calls the computed relationship of a function: the catalog's signature of it */
    private readonly computedVia: ComputedVia = () => undefined
  ) {
    for (const claim of claims) this.claims.set(claimId(claim.ref, claim.dimension), claim)
    for (const claim of embeds) {
      this.embedClaims.set(embedId(claim.origin, claim.via, claim.target), claim)
    }
    for (const claim of functions) this.functions.set(claim.key, claim)
  }

  /**
   * Runs `print` for the member or entry named `site`; what it applied is recorded once it returns, not when it throws.
   * `query` is the key of the select the entry prints, which an embed claim can be narrowed to.
   */
  within<T>(site: string, print: () => T, query?: string): T {
    const pending: Pending = { query, applications: [], proofs: [] }
    this.pending = pending
    try {
      const outcome = print()
      for (const app of pending.applications) {
        const where = (path: string): string =>
          [site, app.scope, path].filter((part) => part !== undefined && part !== '').join(' @ ')
        if (app.kind === 'column') {
          const id = claimId(app.claim.ref, app.claim.dimension)
          const entry = this.applied.get(id) ?? { claim: app.claim, sites: new Set<string>() }
          this.applied.set(id, entry)
          entry.sites.add(where(app.path.join('.')))
        } else if (app.kind === 'embed') {
          const { claim } = app
          const id = embedId(claim.origin, claim.via, claim.target)
          const entry = this.embedsApplied.get(id) ?? {
            claim,
            sites: new Set<string>(),
            proven: 0,
            kept: 0,
          }
          this.embedsApplied.set(id, entry)
          if (app.outcome === 'changed') entry.sites.add(where(app.embedPath))
          else entry[app.outcome] += 1
        } else if (app.kind === 'fieldNull') {
          const id = JSON.stringify([app.claim.key, app.column])
          const entry = this.fieldNulls.get(id) ?? {
            claim: app.claim,
            column: app.column,
            removed: 0,
            kept: 0,
          }
          this.fieldNulls.set(id, entry)
          entry[app.outcome] += 1
        } else {
          const id = functionId(app.claim.key, app.dimension)
          const entry = this.functionsApplied.get(id) ?? {
            claim: app.claim,
            dimension: app.dimension,
            sites: new Set<string>(),
          }
          this.functionsApplied.set(id, entry)
          entry.sites.add(where(app.path.join('.')))
        }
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
   * Runs `print` and returns what it applied instead of recording it: the caller says which of it reaches the output
   * (`record`), for a member a later one of the same name replaces is not in it.
   */
  capture<T>(print: () => T): { value: T; applied: Application[] } {
    const pending = this.pending
    if (!pending) return { value: print(), applied: [] }
    const outer = pending.applications
    const applied: Application[] = []
    pending.applications = applied
    try {
      return { value: print(), applied }
    } finally {
      pending.applications = outer
    }
  }

  /** Records what `capture` returned, for the part of the output it reached: `prefix` deeper in it, in the call `scope`. */
  record(applied: readonly Application[], prefix: readonly string[] = [], scope?: string): void {
    const pending = this.pending
    if (!pending) return
    const seen = new Set<number>()
    for (const app of applied) {
      if (seen.has(app.id)) continue
      seen.add(app.id)
      pending.applications.push({
        ...app,
        path: [...prefix, ...app.path],
        ...(app.scope === undefined && scope !== undefined ? { scope } : {}),
      })
    }
  }

  private add(change: Change): void {
    this.pending?.applications.push({ ...change, id: this.nextId++, path: [] })
  }

  /**
   * Runs `print` with the read declarations about the columns of `relation` (`relationKey`) withheld: what is declared
   * of what a view reads says nothing of the row a write to it answers with, when the view does not enforce its own
   * predicates. The declarations about other relations apply, so do the ones about the relation in the other
   * dimensions.
   */
  withoutReadClaims<T>(relation: string, print: () => T): T {
    const before = this.unclaimed
    this.unclaimed = relation
    try {
      return print()
    } finally {
      this.unclaimed = before
    }
  }

  /** The declaration of one dimension of a column, unless `withoutReadClaims` withholds it. */
  private claim(ref: ColumnRef, dimension: Dimension): ColumnClaim | undefined {
    if (dimension === 'read' && this.unclaimed === relationKey(ref.schema, ref.relation)) {
      return undefined
    }
    return this.claims.get(claimId(ref, dimension))
  }

  /** Whether the file declares the column for the reads of its rows (`withoutReadClaims` withholds it). */
  declares(ref: ColumnRef): boolean {
    return this.claim(ref, 'read') !== undefined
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
    const claim = this.claim(ref, dimension)
    if (!claim) return `${base}${nullable ? ' | null' : ''}`
    const declaredNullable = valueOnly ? undefined : claim.nullable
    if (claim.value || (declaredNullable !== undefined && declaredNullable !== nullable)) {
      this.add({ kind: 'column', claim })
    }
    const value = claim.value ? this.valueOf(claim) : base
    return `${value}${(declaredNullable ?? nullable) ? ' | null' : ''}`
  }

  /**
   * The type of a column of the rows of a function. `refs` are the columns the file may declare it by, the first that
   * has a declaration winning: the stored column the trace of the function's body found it is unchanged, and the column
   * of the relation the function returns when that one is the stored column unchanged too (a view over a table the API
   * does not serve). `routine` is the column of the function (what the file declares of it wins). `nullable` is what the
   * rows leave of its NULL, `floor` what is left of it once the NULL a declaration removes is gone: a declaration that
   * the column is never NULL lowers `nullable` to the floor of its kind, the column's or the function's field's, no
   * further. A column the trace has no verdict on has none the query is known to add: its floor is `NO_FLOOR`.
   */
  rowType(
    refs: readonly ColumnRef[],
    base: string,
    nullable: boolean,
    floor: NullFloor,
    routine?: RoutineColumn
  ): string {
    return (
      this.declaredRow(refs, base, nullable, floor, routine) ??
      `${base}${nullable ? ' | null' : ''}`
    )
  }

  /** `rowType` where a declaration is the only thing to apply: `undefined` when none reaches the column. */
  declaredRow(
    refs: readonly ColumnRef[],
    base: string,
    nullable: boolean,
    floor: NullFloor,
    routine?: RoutineColumn
  ): string | undefined {
    const column = refs.map((ref) => this.claim(ref, 'read')).find((c) => c)
    const fn = routine && this.functions.get(routine.routine)
    const declared = routine && fn?.returns?.fields.get(routine.column)
    if (!column && !declared) return undefined
    const byColumn = column?.nullable === false && nullable && !floor.column
    const byFunction = declared?.nonNull === true && nullable && !floor.field
    // a declaration never removes a null the query adds: the file is told when that is all it said of the column
    if (declared?.nonNull === true && nullable) {
      this.add({
        kind: 'fieldNull',
        claim: fn!,
        column: routine!.column,
        outcome: byFunction ? 'removed' : 'kept',
      })
    }
    if (declared?.value || byFunction)
      this.add({ kind: 'function', claim: fn!, dimension: 'returns' })
    if (column && ((column.value && !declared?.value) || (byColumn && !byFunction))) {
      this.add({ kind: 'column', claim: column })
    }
    const value = declared?.value
      ? functionDeclarationOf(this.specifier, fn!.key, [
          'returns',
          'fields',
          routine!.column,
          'value',
        ])
      : column?.value
        ? this.valueOf(column)
        : base
    return `${value}${nullable && !byColumn && !byFunction ? ' | null' : ''}`
  }

  /**
   * The type of the result of a function as one value (a scalar, an array, an anonymous record, or each element of a
   * set of them), or `undefined` when the file declares nothing that reaches it. `base` is the value without its null.
   * `sendsNull`: the call sends NULL to a STRICT function (`leavesOutNullDefault`), whose NULL is no row's to remove.
   */
  returned(
    key: string,
    base: string,
    nullable: boolean,
    sendsNull = false
  ): { value: string; nullable: boolean } | undefined {
    const fn = this.functions.get(key)
    const claim = fn?.returns
    if (!fn || !claim) return undefined
    const removed = claim.nonNull && nullable && !sendsNull
    if (!claim.value && !removed) return undefined
    this.add({ kind: 'function', claim: fn, dimension: 'returns' })
    return {
      value: claim.value ? functionDeclarationOf(this.specifier, key, ['returns', 'value']) : base,
      nullable: nullable && !removed,
    }
  }

  /**
   * Whether the file declares the result of a function never NULL. For a STRICT function that holds only of a call that
   * sends no NULL, so the arguments of such a call take none.
   */
  declaresNeverNull(key: string): boolean {
    const fn = this.functions.get(key)
    if (!fn?.returns?.nonNull) return false
    this.add({ kind: 'function', claim: fn, dimension: 'returns' })
    return true
  }

  /** Whether the file declares a column of the rows of a function: its rows are printed column by column then. */
  hasFields(key: string): boolean {
    return (this.functions.get(key)?.returns?.fields.size ?? 0) > 0
  }

  /** Whether the file declares the value of a column of the rows of a function, a type to read it as without knowing its own. */
  declaresRowValue(routine: RoutineColumn): boolean {
    return this.functions.get(routine.routine)?.returns?.fields.get(routine.column)?.value === true
  }

  /** The type of an argument as a member of `Args`: the declared value in place of `base`. */
  argType(key: string, name: string, base: string): string {
    const fn = this.functions.get(key)
    if (!fn?.args?.values.has(name)) return base
    this.add({ kind: 'function', claim: fn, dimension: 'args' })
    return functionDeclarationOf(this.specifier, key, ['args', 'fields', name, 'value'])
  }

  /** The key sets the declared variants of a function name, or none. */
  variantsOf(key: string): readonly (readonly string[])[] {
    const fn = this.functions.get(key)
    const variants = fn?.args?.variants ?? []
    if (fn && variants.length > 0) this.add({ kind: 'function', claim: fn, dimension: 'args' })
    return variants
  }

  /** Whether the key of an `Insert` or `Update` member is optional: the declared requirement in place of `optional`. */
  optional(ref: ColumnRef, dimension: Dimension, optional: boolean): boolean {
    const claim = this.claim(ref, dimension)
    if (claim?.required === undefined) return optional
    if (claim.required === optional) this.add({ kind: 'column', claim })
    return !claim.required
  }

  /**
   * Whether a to-one `embed` of `origin` can be null, given that the planner and the traces say `nullable`: a
   * declaration that it is present removes the null the data decides, never one a filter, a mutation, a spread or the
   * rows of a function make. An embed with an `!inner` descendant is present only when the declaration lists the
   * descendant too, for the join drops the parent row that has none. A declaration is about the stored rows, so none
   * restores the presence of an embed of the response of an interception (`intercepted`): the key it joins on is the
   * rule's or the trigger's, not the stored row's.
   */
  embedPresent(
    origin: QualifiedName,
    embed: ShapeEmbed,
    nullable: boolean,
    intercepted = false
  ): boolean {
    const via = hopOf(origin, embed, this.computedVia)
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
    const embedPath = embed.path.join('.')
    if (!nullable) {
      this.add({ kind: 'embed', claim, embedPath, outcome: 'proven' })
      return false
    }
    if (
      embed.spread ||
      intercepted ||
      !CLAIMABLE.has(embed.reason) ||
      !covered(embed, claim.requires, this.computedVia)
    ) {
      this.add({ kind: 'embed', claim, embedPath, outcome: 'kept' })
      return true
    }
    this.add({ kind: 'embed', claim, embedPath, outcome: 'changed' })
    return false
  }

  /** Records that a to-one embed is proven present, and how. */
  provedEmbed(origin: QualifiedName, embed: ShapeEmbed, basis: string): void {
    const via = embed.relationship?.constraint
    if (!via) return
    this.pending?.proofs.push({
      origin: relationKey(origin.schema, origin.name),
      via,
      target: relationKey(embed.target.schema, embed.target.name),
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

  /** What each function declaration changed, sorted by signature then dimension. */
  functionApplications(): FunctionApplication[] {
    return [...this.functionsApplied.values()]
      .map(({ claim, dimension, sites }) => ({
        key: claim.key,
        dimension,
        sites: [...sites].sort(),
      }))
      .sort((a, b) => compare(a.key, b.key) || compare(a.dimension, b.dimension))
  }

  /**
   * The columns of the rows of a function whose `nullable: false` the file declares and no output removed a null by:
   * every one it reached has a null the query adds (an outer join), which a declaration does not remove. Sorted.
   */
  keptFieldNulls(): { key: string; column: string }[] {
    return [...this.fieldNulls.values()]
      .filter((e) => e.kept > 0 && e.removed === 0)
      .map((e) => ({ key: e.claim.key, column: e.column }))
      .sort((a, b) => compare(a.key, b.key) || compare(a.column, b.column))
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
  applications: Application[]
  proofs: EmbedProof[]
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
