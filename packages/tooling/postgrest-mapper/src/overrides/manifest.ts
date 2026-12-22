import { declaredColumnKey } from '../keys'
import type { PrintedRelation } from '../printer/column-facts'
import type { ProofResult } from '../tracer'
import type { CoverageEntry, CoverageKind } from '../types'
import type {
  ClaimApplication,
  Dimension,
  EmbedApplication,
  EmbedProof,
  FunctionApplication,
  FunctionDimension,
} from '../printer/overrides'
import type { DeclaredRequirement } from './read'
import type { ValidEmbedClaim } from './embeds'
import type { ValidFunctionClaim } from './functions'
import type { DeclaredField, ValidClaim } from './validate'

/** What the generation proved: the nullability of a view column no constraint says anything about. */
export interface ManifestColumnProof {
  column: string
  basis: string
}

/** What the generation proved about the scalar result of a routine: that a call that returns never returns NULL. */
export interface ManifestRoutineProof {
  routine: string
  basis: string
}

/** What the generation proved about a to-one embed: that it is present, and by which rule. */
export type ManifestEmbedProof = EmbedProof

/** What the project declared and the database cannot prove, apart from the proofs: a column's dimension. */
export interface ManifestColumnClaim {
  kind: 'column'
  column: string
  dimension: Dimension
  declares: DeclaredField[]
  reason: string
  /** Nothing the declaration says differs from what the database says */
  redundant: boolean
  /** Where it changed what was generated: the members of `SupabaseDatabase` and the planned selects, sorted */
  applied: string[]
}

/** An `!inner` descendant an embed declaration vouches for, as written. */
export interface ManifestRequirement {
  via: string
  target: string
  requires?: ManifestRequirement[]
}

/** What the project declared of a to-one embed: that it is present. */
export interface ManifestEmbedClaim {
  kind: 'embed'
  origin: string
  via: string
  target: string
  requires?: ManifestRequirement[]
  queries?: string[]
  reason: string
  /** Every embed over the relationship the declaration reaches was present already */
  redundant: boolean
  /** The embeds it made present: a select and the path of the embed in it, sorted */
  applied: string[]
}

/** What the project declared of an overload of a function: the type of its arguments and the key sets, or of its result. */
export interface ManifestFunctionClaim {
  kind: 'function'
  /** The overload by signature: `public.f(bigint)` */
  routine: string
  dimension: FunctionDimension
  /** The parts of the declaration that were kept: `value`, `nullable`, `fields.<name>.value`, `variants` */
  declares: string[]
  reason: string
  /** Nothing the declaration says differs from what the database says */
  redundant: boolean
  /** Where it changed what was generated: the members of `SupabaseDatabase` and the planned selects, sorted */
  applied: string[]
}

export type ManifestClaim = ManifestColumnClaim | ManifestEmbedClaim | ManifestFunctionClaim

export interface Manifest {
  /** `GENERATOR_REVISION` */
  generator: number
  /** `schemaInputFingerprint` of the acquired schema */
  schemaInputFingerprint: string
  overrides: {
    /** Relative to the manifest */
    file: string
    /** sha256 of the text of the overrides file */
    fingerprint: string
  }
  proofs: {
    columns: ManifestColumnProof[]
    /** The to-one embeds proven present, by relationship */
    embeds: ManifestEmbedProof[]
    /** The overloads whose scalar result is proven non-null, by signature */
    routines: ManifestRoutineProof[]
  }
  claims: ManifestClaim[]
  coverage: {
    relations: number
    proofs: number
    claims: number
    redundant: number
    applications: number
    /** The calls of the project the scanner classified, by kind: only the kinds that occur */
    calls: Partial<Record<CoverageKind, number>>
    /** The pairs of an unconnected select and a relation or function that were planned speculatively */
    speculativePairings: number
  }
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The view columns the tracer proved non-null, with how: that is the part of the output a declaration must not weaken. */
export function proofsOf(printed: ReadonlyMap<string, PrintedRelation>): ManifestColumnProof[] {
  const proofs: ManifestColumnProof[] = []
  for (const p of printed.values()) {
    if (!p.traces) continue
    for (const field of p.fields) {
      const trace = p.traces.get(field.name)
      if (field.provenance.kind !== 'plain' || !trace || trace.nullable) continue
      proofs.push({
        column: declaredColumnKey({
          schema: p.relation.schema,
          relation: p.relation.name,
          column: field.name,
        }),
        basis: trace.source
          ? `view trace: passes through ${declaredColumnKey(trace.source)}`
          : 'view trace: an expression that is never null',
      })
    }
  }
  return proofs.sort((a, b) => compare(a.column, b.column))
}

/** The routines the tracer proved to return no NULL, with the rule it proved it by. */
export function routineProofsOf(proofs: ReadonlyMap<string, ProofResult>): ManifestRoutineProof[] {
  return [...proofs]
    .filter(([, proof]) => proof.nonNull)
    .map(([routine, proof]) => ({ routine, basis: proof.basis }))
    .sort((a, b) => compare(a.routine, b.routine))
}

function callsOf(coverage: readonly CoverageEntry[]): Partial<Record<CoverageKind, number>> {
  const counts = new Map<CoverageKind, number>()
  for (const { kind } of coverage) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  return Object.fromEntries([...counts].sort(([a], [b]) => compare(a, b)))
}

const requirementsOf = (requires: readonly DeclaredRequirement[]): ManifestRequirement[] =>
  requires.map((r) => ({
    via: r.via?.value ?? '',
    target: r.target?.value ?? '',
    ...(r.requires.length > 0 ? { requires: requirementsOf(r.requires) } : {}),
  }))

export interface ManifestInput {
  generator: number
  schemaInputFingerprint: string
  overrides: { file: string; fingerprint: string }
  printed: ReadonlyMap<string, PrintedRelation>
  claims: readonly ValidClaim[]
  applications: readonly ClaimApplication[]
  embeds: readonly ValidEmbedClaim[]
  embedApplications: readonly EmbedApplication[]
  embedProofs: EmbedProof[]
  functions: readonly ValidFunctionClaim[]
  functionApplications: readonly FunctionApplication[]
  routineProofs: ReadonlyMap<string, ProofResult>
  coverage: readonly CoverageEntry[]
  speculativePairings: number
}

export function buildManifest(input: ManifestInput): Manifest {
  const applied = new Map(input.applications.map((a) => [`${a.key}|${a.dimension}`, a.sites]))
  const columns = input.claims
    .map(
      ({ claim, reason, declares, redundant }): ManifestColumnClaim => ({
        kind: 'column',
        column: claim.key,
        dimension: claim.dimension,
        declares,
        reason,
        redundant,
        applied: applied.get(`${claim.key}|${claim.dimension}`) ?? [],
      })
    )
    .sort((a, b) => compare(a.column, b.column) || compare(a.dimension, b.dimension))
  const applicationOf = new Map(input.embedApplications.map((a) => [a.claim, a]))
  const embeds = input.embeds
    .map(({ claim, declared, reason }): ManifestEmbedClaim => {
      const application = applicationOf.get(claim)
      return {
        kind: 'embed',
        origin: declared.origin?.value ?? '',
        via: claim.via,
        target: declared.target?.value ?? '',
        ...(declared.requires.length > 0 ? { requires: requirementsOf(declared.requires) } : {}),
        ...(claim.queries.length > 0 ? { queries: claim.queries } : {}),
        reason,
        redundant: application?.redundant ?? false,
        applied: application?.sites ?? [],
      }
    })
    .sort(
      (a, b) => compare(a.origin, b.origin) || compare(a.via, b.via) || compare(a.target, b.target)
    )
  const functionApplied = new Map(
    input.functionApplications.map((a) => [`${a.key}|${a.dimension}`, a.sites])
  )
  const functions = input.functions
    .flatMap(({ claim, reason, declares, effective }) =>
      (['args', 'returns'] as const)
        .filter((dimension) => declares[dimension].length > 0)
        .map(
          (dimension): ManifestFunctionClaim => ({
            kind: 'function',
            routine: claim.key,
            dimension,
            declares: declares[dimension],
            reason,
            redundant: !effective.has(dimension),
            applied: functionApplied.get(`${claim.key}|${dimension}`) ?? [],
          })
        )
    )
    .sort((a, b) => compare(a.routine, b.routine) || compare(a.dimension, b.dimension))
  const claims = [...columns, ...embeds, ...functions]
  const proofs = proofsOf(input.printed)
  const routines = routineProofsOf(input.routineProofs)
  return {
    generator: input.generator,
    schemaInputFingerprint: input.schemaInputFingerprint,
    overrides: input.overrides,
    proofs: {
      columns: proofs,
      embeds: input.embedProofs,
      routines,
    },
    claims,
    coverage: {
      relations: input.printed.size,
      proofs: proofs.length + input.embedProofs.length + routines.length,
      claims: claims.length,
      redundant: claims.filter((c) => c.redundant).length,
      applications: claims.reduce((n, c) => n + c.applied.length, 0),
      calls: callsOf(input.coverage),
      speculativePairings: input.speculativePairings,
    },
  }
}

export const printManifest = (manifest: Manifest): string =>
  `${JSON.stringify(manifest, null, 2)}\n`
