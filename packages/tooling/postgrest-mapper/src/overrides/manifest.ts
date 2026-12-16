import { columnTypeKey } from '../keys'
import type { PrintedRelation } from '../printer/column-facts'
import type { ProofResult } from '../tracer'
import type { CoverageEntry, CoverageKind } from '../types'
import type { ClaimApplication, Dimension } from '../printer/column-overrides'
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

/** What the project declared and the database cannot prove, apart from the proofs. */
export interface ManifestClaim {
  column: string
  dimension: Dimension
  declares: DeclaredField[]
  reason: string
  /** Nothing the declaration says differs from what the database says */
  redundant: boolean
  /** Where it changed what was generated: the members of `SupabaseDatabase` and the planned selects, sorted */
  applied: string[]
}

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
        column: columnTypeKey({
          schema: p.relation.schema,
          relation: p.relation.name,
          column: field.name,
        }),
        basis: trace.source
          ? `view trace: passes through ${columnTypeKey(trace.source)}`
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

export interface ManifestInput {
  generator: number
  schemaInputFingerprint: string
  overrides: { file: string; fingerprint: string }
  printed: ReadonlyMap<string, PrintedRelation>
  claims: readonly ValidClaim[]
  applications: readonly ClaimApplication[]
  routineProofs: ReadonlyMap<string, ProofResult>
  coverage: readonly CoverageEntry[]
  speculativePairings: number
}

export function buildManifest(input: ManifestInput): Manifest {
  const applied = new Map(input.applications.map((a) => [`${a.key}|${a.dimension}`, a.sites]))
  const claims = input.claims
    .map(
      ({ claim, reason, declares, redundant }): ManifestClaim => ({
        column: claim.key,
        dimension: claim.dimension,
        declares,
        reason,
        redundant,
        applied: applied.get(`${claim.key}|${claim.dimension}`) ?? [],
      })
    )
    .sort((a, b) => compare(a.column, b.column) || compare(a.dimension, b.dimension))
  const proofs = proofsOf(input.printed)
  return {
    generator: input.generator,
    schemaInputFingerprint: input.schemaInputFingerprint,
    overrides: input.overrides,
    proofs: { columns: proofs, routines: routineProofsOf(input.routineProofs) },
    claims,
    coverage: {
      relations: input.printed.size,
      proofs: proofs.length,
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
