import { createHash } from 'node:crypto'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { LineIndex } from '../scanner'
import {
  PrintedOverrides,
  type EmbedApplication,
  type FunctionApplication,
} from '../printer/overrides'
import type { PrintedRelation } from '../printer/column-facts'
import { printCheckFile, printChecks } from './check'
import { buildManifest, printManifest, type ManifestInput } from './manifest'
import { readOverrides, type OverrideFinding } from './read'
import { embedLabel, type ValidEmbedClaim } from './embeds'
import type { ValidFunctionClaim } from './functions'
import { validateOverrides, type OverrideFacts, type ValidClaim } from './validate'

export type { PlannedSelect } from './embeds'
export type { OverrideFacts, ValidClaim } from './validate'

/** The overrides file as it was read. */
export interface OverridesSource {
  /** Absolute path */
  file: string
  /** How messages name it: relative to the project */
  label: string
  text: string
  /** sha256 of `text` */
  fingerprint: string
}

/** Where the overrides file is looked for when the `overrides` option does not name one: next to the tsconfig. */
export const DEFAULT_OVERRIDES_FILE = 'supabase.overrides.ts'

export const fingerprintOf = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

/** How a module at `from` imports the overrides file, NodeNext style: relative to the module, `.ts` spelled `.js`. */
export function specifierOf(from: string | undefined, file: string): string {
  const spelled = file.replace(/\.([mc]?)ts$/, '.$1js')
  if (from === undefined) return spelled.split(sep).join('/')
  const path = relative(dirname(from), spelled).split(sep).join('/')
  return path.startsWith('.') || isAbsolute(path) ? path : `./${path}`
}

/** `supabase.overrides.ts` -> `supabase.overrides.check.ts` */
export const checkFileOf = (file: string): string => file.replace(/\.([mc]?ts)$/, '.check.$1')

/** `supabase.overrides.ts` -> `supabase.overrides.manifest.json` */
export const manifestFileOf = (file: string): string =>
  `${file.replace(/\.[mc]?ts$/, '')}.manifest.json`

/** `<file>:<line>:<column> <message>`: where a message about the overrides file points. */
function locator(source: OverridesSource): (at: number, message: string) => string {
  const lines = new LineIndex(source.text)
  return (at, message) => {
    const { line, column } = lines.at(at)
    return `${source.label}:${line}:${column} ${message}`
  }
}

export interface PreparedOverrides {
  /** What the printer applies */
  overrides: PrintedOverrides
  claims: ValidClaim[]
  embeds: ValidEmbedClaim[]
  functions: ValidFunctionClaim[]
  /** `<file>:<line>:<column> <message>`: a declaration that does not hold; the output is not to be written */
  errors: { code: number; message: string }[]
  /** The same, for what is only worth saying (a declaration that says nothing new) */
  warnings: string[]
}

/**
 * Reads the declarations of the overrides file and checks each one against what the database says. The printer is
 * given the ones that hold, so a declaration that does not never reaches the generated types.
 */
export function prepareOverrides(
  source: OverridesSource,
  facts: OverrideFacts,
  moduleFile: string | undefined
): PreparedOverrides {
  const { declared, findings } = readOverrides(source.file, source.text)
  const validated = validateOverrides(declared, facts)
  const locate = locator(source)
  const located = (finding: OverrideFinding): string => locate(finding.at, finding.message)
  const all = [...findings, ...validated.findings]
  return {
    overrides: new PrintedOverrides(
      specifierOf(moduleFile, source.file),
      validated.claims.map((c) => c.claim),
      validated.embeds.map((e) => e.claim),
      validated.functions.map((f) => f.claim),
      facts.computedVia
    ),
    claims: validated.claims,
    embeds: validated.embeds,
    functions: validated.functions,
    errors: all
      .filter((f) => f.severity === 'error')
      .map((f) => ({ code: f.code, message: located(f) })),
    warnings: all.filter((f) => f.severity === 'warning').map(located),
  }
}

/** What a generation writes besides the declarations, or serves next to them. */
export interface OverridesOutput {
  /** Absolute path of the overrides file */
  file: string
  /**
   * The assertions for a module that is type-checked itself (the content mapper's), importing the overrides file by
   * its absolute path. Empty when no declaration has a `value`
   */
  inline: string
  /** `supabase.overrides.check.ts`: the same assertions as a file of the project */
  checkFile: { path: string; text: string }
  /** `supabase.overrides.manifest.json` */
  manifest: { path: string; text: string }
  /** What only the printer can tell of a declaration: that a claim changed nothing */
  warnings: string[]
}

export interface EmitOverridesInput {
  source: OverridesSource
  prepared: PreparedOverrides
  printed: ReadonlyMap<string, PrintedRelation>
  importFrom: string
  generator: number
  schemaInputFingerprint: string
  routineProofs: ManifestInput['routineProofs']
  coverage: ManifestInput['coverage']
  speculativePairings: number
}

/** The sidecars of a generation. Call it once the printer has run: the manifest lists where each declaration applied. */
export function emitOverrides(input: EmitOverridesInput): OverridesOutput {
  const { source, prepared } = input
  const checkPath = checkFileOf(source.file)
  const manifestPath = manifestFileOf(source.file)
  const name = source.file.split(sep).pop() ?? source.file
  const embedApplications = prepared.overrides.embedApplications()
  const functionApplications = prepared.overrides.functionApplications()
  const manifest = buildManifest({
    generator: input.generator,
    schemaInputFingerprint: input.schemaInputFingerprint,
    overrides: {
      file: relative(dirname(manifestPath), source.file).split(sep).join('/'),
      fingerprint: source.fingerprint,
    },
    printed: input.printed,
    claims: prepared.claims,
    applications: prepared.overrides.applications(),
    embeds: prepared.embeds,
    embedApplications,
    embedProofs: prepared.overrides.embedProofs(),
    functions: prepared.functions,
    functionApplications,
    routineProofs: input.routineProofs,
    coverage: input.coverage,
    speculativePairings: input.speculativePairings,
  })
  return {
    file: source.file,
    inline: printChecks(prepared.claims, prepared.functions, specifierOf(undefined, source.file)),
    checkFile: {
      path: checkPath,
      text: printCheckFile(
        printChecks(prepared.claims, prepared.functions, specifierOf(checkPath, source.file)),
        input.importFrom,
        name
      ),
    },
    manifest: { path: manifestPath, text: printManifest(manifest) },
    warnings: [
      ...embedWarnings(source, prepared.embeds, embedApplications),
      ...functionWarnings(
        source,
        prepared.functions,
        functionApplications,
        prepared.overrides.keptFieldNulls()
      ),
    ],
  }
}

/** The embed declarations that changed nothing: no select uses them, the planner proves every embed they reach, or each one stays null. */
function embedWarnings(
  source: OverridesSource,
  embeds: readonly ValidEmbedClaim[],
  applications: readonly EmbedApplication[]
): string[] {
  const locate = locator(source)
  return embeds.flatMap(({ claim, declared, unverified }) => {
    const application = applications.find((a) => a.claim === claim)
    // a select of unknown shape may use it (`ValidEmbedClaim.unverified`): that none does is not known
    const message = !application
      ? unverified
        ? undefined
        : 'is not used: no planned select has an embed over this relationship'
      : application.redundant
        ? 'says what the planner already proves: every embed it reaches is present'
        : application.inert
          ? "changes no embed: each one it reaches stays null for a reason a declaration does not remove (a mutation, a spread, the rows of a function) or has an !inner descendant it does not list under 'requires'"
          : undefined
    return message === undefined ? [] : [locate(declared.at, `${embedLabel(declared)} ${message}`)]
  })
}

/**
 * The function declarations that changed nothing in what was printed, and the `nullable: false` of a column that
 * changed nothing in it: the query of the function can make the column null besides the stored column's own NULL
 * (`kept`), which a declaration does not remove, so the column stays nullable wherever the declaration is read.
 */
function functionWarnings(
  source: OverridesSource,
  functions: readonly ValidFunctionClaim[],
  applications: readonly FunctionApplication[],
  kept: readonly { key: string; column: string }[]
): string[] {
  const locate = locator(source)
  return functions.flatMap(({ claim, declared, declares, effective }) => [
    ...(['args', 'returns'] as const)
      // a part that repeats the database was already said, at the declaration
      .filter(
        (dimension) =>
          declares[dimension].length > 0 &&
          effective.has(dimension) &&
          !applications.some((a) => a.key === claim.key && a.dimension === dimension) &&
          // a column the query of the function keeps null says why, and it is all the declaration says
          !declares[dimension].every((part) =>
            kept.some((k) => k.key === claim.key && part === `fields.${k.column}.nullable`)
          )
      )
      .map((dimension) =>
        locate(
          declared.at,
          `'${claim.key}' (${dimension}) changes nothing: no generated type or call is affected by it`
        )
      ),
    ...kept
      .filter((k) => k.key === claim.key)
      .map(({ column }) =>
        locate(
          declared.returns?.fields.find((f) => f.name === column)?.nullable?.at ?? declared.at,
          `nullable: false for '${column}' is not kept: the query of the function can make it null besides the stored column's own NULL (an expression, an aggregate), which a declaration does not remove`
        )
      ),
  ])
}
