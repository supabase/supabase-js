import { FAILING_COVERAGE, type CoverageKind } from '../types'
import type { OptionDiagnostic } from './protocol'

/** Codes of the diagnostics this package reports (option diagnostics 1xxx, index file diagnostics 2xxx). */
export const DiagnosticCode = {
  InvalidOptions: 1001,
  MissingOption: 1002,
  InvalidOption: 1003,
  UnknownOption: 1004,
  DuplicateIndexFile: 2001,
  /** The schema could not be acquired (no database, no stack, a broken snapshot) */
  SchemaUnavailable: 2002,
  /** The planner could not load the schema or could not run (missing wasm, a trap, a timeout) */
  PlannerUnavailable: 2003,
  /** Project files could not be listed or read */
  ScanFailed: 2004,
  /** The generator failed on something it did not expect; the module is empty */
  InternalError: 2005,
  /** The planner models another PostgREST line than the configured option or the server the schema came from */
  PlannerIncompatible: 2006,
  /** A call on a PostgREST builder whose select, relation, function or operand does not resolve to a finite set of names */
  UnresolvedCall: 2007,
  /** An expression statement drops a builder whose type the operation was meant to widen */
  DiscardedWidening: 2008,
  /** The overrides file cannot be read */
  OverridesUnreadable: 3001,
  /** The overrides file has a syntax error, no `Overrides` type, or a member that is not of the agreed form */
  OverridesInvalid: 3002,
  /** A schema, relation or column the database does not have, or the API does not expose */
  OverridesUnknownTarget: 3004,
  /** A declaration without a reason */
  OverridesMissingReason: 3005,
  /** A write declared on a column or a relation the database does not let the statement write */
  OverridesNotWritable: 3006,
  /** An insert requirement the database imposes, declared away */
  OverridesRemovesRequirement: 3007,
  /** A declaration twice, or one that contradicts what the database proves */
  OverridesConflict: 3008,
  /** A read value declared for a column of a database enum, which has no values but its labels */
  OverridesNarrowsEnum: 3009,
  /** A declaration that changes nothing the database does not already say (a warning) */
  OverridesRedundant: 3010,
  /** An embed claim over a relationship PostgREST does not offer between the origin and the target (or an FK that is not between them) */
  OverridesNotARelationship: 3011,
  /** An embed claim on a to-many relationship, or one that would change an embed's cardinality */
  OverridesToMany: 3012,
  /** An embed claim whose `requires` path names no embed the relationship's planned selects have */
  OverridesUnknownPath: 3013,
  /** An embed claim whose `queries` entry matches no planned select */
  OverridesUnmatchedQuery: 3014,
  /** A function declaration whose key names no function overload the API serves */
  OverridesUnknownRoutine: 3015,
  /** An argument or an output column the function does not have */
  OverridesUnknownMember: 3016,
  /** `returns` declared in a form the result does not have: `fields` on a scalar, `value` or `nullable` on a table or a composite */
  OverridesResultForm: 3017,
  /** An `args.variants` entry the function's arguments cannot take */
  OverridesInvalidVariant: 3018,
  /** A result declared for a function that returns `void` */
  OverridesVoidResult: 3019,
} as const

/** A diagnostic about the overrides file (3xxx): the declarations it holds are not applied */
export const isOverridesCode = (code: number): boolean => code >= 3000 && code < 4000

/** Where the upstream schema dump comes from (design v3 §4.2). */
export type SchemaSourceOptions =
  | { source: 'supabase-local'; pollIntervalMs?: number | false }
  | {
      source: 'postgrest'
      dbUrlEnv: string
      config?: Record<string, string>
      pollIntervalMs?: number | false
    }
  | { source: 'snapshot'; path: string }

/** How often a live schema source is asked whether the database changed, in ms (`pollIntervalMs` of the schema option). */
export const DEFAULT_POLL_INTERVAL_MS = 2000

/** The `options` object of the tsconfig `contentMappers` entry (design v5 §4.1). */
export interface PostgrestMapperOptions {
  /** Upstream PostgREST release the planner must model, for example `16.8`: another line is a failure, another patch a warning. */
  postgrest: string
  defaultSchema?: string
  schema: SchemaSourceOptions
  /** Globs of the files to scan. Defaults to the tsconfig's include/exclude. */
  scan?: string[]
  /** What an unindexed literal select does. Defaults to `loose`. */
  unplanned?: 'loose' | 'error'
  /** Module the generated declarations import the SDK types from. Defaults to `@supabase/postgrest-js`. */
  importFrom?: string
  /**
   * Calls the project accepts as they are: every finding of `kind` in `file` (relative to the tsconfig's directory,
   * `/`-separated, `../` for a file outside it) is reported as a warning instead of failing the run. `reason` says why it is safe.
   */
  unresolved?: UnresolvedDisposition[]
  /**
   * The overrides file, relative to the tsconfig's directory: what the project declares about columns the database
   * cannot prove. Absent, `supabase.overrides.ts` next to the tsconfig when it exists (no file there: no declarations,
   * no check file, no manifest); a named file that does not exist is an error.
   */
  overrides?: string
}

export interface UnresolvedDisposition {
  file: string
  kind: CoverageKind
  reason: string
}

export type OptionsValidation =
  | { ok: true; options: PostgrestMapperOptions; diagnostics: [] }
  | { ok: false; diagnostics: OptionDiagnostic[] }

type Path = (string | number)[]

const SOURCES = ['supabase-local', 'postgrest', 'snapshot'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Checks the shape of the mapper options. Every problem is reported; nothing throws. */
export function validateOptions(raw: unknown): OptionsValidation {
  const diagnostics: OptionDiagnostic[] = []
  const report = (path: Path, code: number, messageText: string) =>
    diagnostics.push({ path, messageText, code })

  const unknownKeys = (value: Record<string, unknown>, known: string[], path: Path) => {
    for (const key of Object.keys(value)) {
      if (!known.includes(key)) {
        report(
          [...path, key],
          DiagnosticCode.UnknownOption,
          `Unknown option '${key}'. Expected one of: ${known.join(', ')}.`
        )
      }
    }
  }

  const requireString = (value: Record<string, unknown>, key: string, path: Path): boolean => {
    const at = [...path, key]
    if (!(key in value)) {
      report(at, DiagnosticCode.MissingOption, `Option '${key}' is required.`)
      return false
    }
    if (typeof value[key] !== 'string' || value[key] === '') {
      report(at, DiagnosticCode.InvalidOption, `Option '${key}' must be a non-empty string.`)
      return false
    }
    return true
  }

  const validatePollInterval = (schema: Record<string, unknown>): void => {
    const value = schema.pollIntervalMs
    if (!('pollIntervalMs' in schema) || value === false) return
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      report(
        ['schema', 'pollIntervalMs'],
        DiagnosticCode.InvalidOption,
        "Option 'pollIntervalMs' must be a non-negative number of milliseconds, or false."
      )
    }
  }

  if (!isRecord(raw)) {
    report([], DiagnosticCode.InvalidOptions, 'The mapper options must be an object.')
    return { ok: false, diagnostics }
  }

  unknownKeys(
    raw,
    [
      'postgrest',
      'defaultSchema',
      'schema',
      'scan',
      'unplanned',
      'importFrom',
      'unresolved',
      'overrides',
    ],
    []
  )

  if (requireString(raw, 'postgrest', []) && !/^\d+\.\d+(\.\d+)?$/.test(raw.postgrest as string)) {
    report(
      ['postgrest'],
      DiagnosticCode.InvalidOption,
      "Option 'postgrest' must be an upstream release such as '16.8' or '16.8.1'."
    )
  }

  if (
    'defaultSchema' in raw &&
    (typeof raw.defaultSchema !== 'string' || raw.defaultSchema === '')
  ) {
    report(
      ['defaultSchema'],
      DiagnosticCode.InvalidOption,
      "Option 'defaultSchema' must be a non-empty string."
    )
  }

  if ('scan' in raw) {
    const scan = raw.scan
    if (!Array.isArray(scan)) {
      report(['scan'], DiagnosticCode.InvalidOption, "Option 'scan' must be an array of globs.")
    } else {
      scan.forEach((glob, index) => {
        if (typeof glob !== 'string' || glob === '') {
          report(
            ['scan', index],
            DiagnosticCode.InvalidOption,
            'A scan glob must be a non-empty string.'
          )
        }
      })
    }
  }

  if ('importFrom' in raw && (typeof raw.importFrom !== 'string' || raw.importFrom === '')) {
    report(
      ['importFrom'],
      DiagnosticCode.InvalidOption,
      "Option 'importFrom' must be a non-empty module specifier."
    )
  }

  if (
    'overrides' in raw &&
    (typeof raw.overrides !== 'string' || !/\.[mc]?ts$/.test(raw.overrides))
  ) {
    report(
      ['overrides'],
      DiagnosticCode.InvalidOption,
      "Option 'overrides' must be the path of a TypeScript file (.ts, .mts or .cts), relative to the tsconfig."
    )
  }

  if ('unresolved' in raw) {
    const entries = raw.unresolved
    if (!Array.isArray(entries)) {
      report(
        ['unresolved'],
        DiagnosticCode.InvalidOption,
        "Option 'unresolved' must be an array of { file, kind, reason }."
      )
    } else {
      entries.forEach((entry, index) => {
        const at: Path = ['unresolved', index]
        if (!isRecord(entry)) {
          report(at, DiagnosticCode.InvalidOption, 'An unresolved entry must be an object.')
          return
        }
        unknownKeys(entry, ['file', 'kind', 'reason'], at)
        requireString(entry, 'file', at)
        requireString(entry, 'reason', at)
        if (!('kind' in entry)) {
          report([...at, 'kind'], DiagnosticCode.MissingOption, "Option 'kind' is required.")
        } else if (!FAILING_COVERAGE.has(entry.kind as CoverageKind)) {
          report(
            [...at, 'kind'],
            DiagnosticCode.InvalidOption,
            `Option 'kind' must be one of: ${[...FAILING_COVERAGE].join(', ')}.`
          )
        }
      })
    }
  }

  if ('unplanned' in raw && raw.unplanned !== 'loose' && raw.unplanned !== 'error') {
    report(
      ['unplanned'],
      DiagnosticCode.InvalidOption,
      "Option 'unplanned' must be 'loose' or 'error'."
    )
  }

  if (!('schema' in raw)) {
    report(['schema'], DiagnosticCode.MissingOption, "Option 'schema' is required.")
  } else if (!isRecord(raw.schema)) {
    report(['schema'], DiagnosticCode.InvalidOption, "Option 'schema' must be an object.")
  } else {
    const schema = raw.schema
    const source = schema.source
    if (!('source' in schema)) {
      report(['schema', 'source'], DiagnosticCode.MissingOption, "Option 'source' is required.")
    } else if (!SOURCES.includes(source as (typeof SOURCES)[number])) {
      report(
        ['schema', 'source'],
        DiagnosticCode.InvalidOption,
        `Option 'source' must be one of: ${SOURCES.join(', ')}.`
      )
    } else if (source === 'supabase-local') {
      unknownKeys(schema, ['source', 'pollIntervalMs'], ['schema'])
      validatePollInterval(schema)
    } else if (source === 'snapshot') {
      unknownKeys(schema, ['source', 'path'], ['schema'])
      requireString(schema, 'path', ['schema'])
    } else {
      unknownKeys(schema, ['source', 'dbUrlEnv', 'config', 'pollIntervalMs'], ['schema'])
      requireString(schema, 'dbUrlEnv', ['schema'])
      validatePollInterval(schema)
      if ('config' in schema) {
        const config = schema.config
        if (!isRecord(config)) {
          report(
            ['schema', 'config'],
            DiagnosticCode.InvalidOption,
            "Option 'config' must be an object of PostgREST settings."
          )
        } else {
          for (const [key, value] of Object.entries(config)) {
            if (typeof value !== 'string') {
              report(
                ['schema', 'config', key],
                DiagnosticCode.InvalidOption,
                `PostgREST setting '${key}' must be a string.`
              )
            }
          }
        }
      }
    }
  }

  if (diagnostics.length > 0) return { ok: false, diagnostics }
  return { ok: true, options: raw as unknown as PostgrestMapperOptions, diagnostics: [] }
}
