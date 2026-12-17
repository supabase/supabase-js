import { rm } from 'node:fs/promises'
import {
  nodeGeneratorFs,
  type CacheOutcome,
  type GeneratorDeps,
  type GeneratorFs,
} from '../generate'

/** The file system the operations read and write: the generator's, plus removal. */
export interface OperationFs extends GeneratorFs {
  /** Removes a file or directory; a missing path is not an error */
  rm(path: string): Promise<void>
}

export const nodeOperationFs: OperationFs = {
  ...nodeGeneratorFs,
  rm: (path) => rm(path, { recursive: true, force: true }),
}

/**
 * Everything an operation touches outside itself. Every field has a production default: `node:fs`, `process.env`,
 * `process.cwd()`, the real planner, schema sources, clock and watcher. The generator's own dependencies
 * (`wasmPath`, `createHost`, `schema` with its `timeoutMs`, ...) are passed through.
 */
export interface OperationDeps extends Omit<GeneratorDeps, 'fs'> {
  fs?: OperationFs
}

/** `OperationDeps` with the defaults every operation needs filled in. */
export interface ResolvedDeps extends OperationDeps {
  fs: OperationFs
  env: Record<string, string | undefined>
  cwd: string
}

export const resolveDeps = (deps: OperationDeps = {}): ResolvedDeps => ({
  ...deps,
  fs: deps.fs ?? nodeOperationFs,
  env: deps.env ?? process.env,
  cwd: deps.cwd ?? process.cwd(),
})

export type OperationErrorCode =
  | 'config-unreadable'
  | 'config-invalid'
  | 'no-mapper-entry'
  | 'edit-failed'
  | 'planner-unavailable'
  | 'invalid-input'

/** A problem with the project's configuration, for the caller to show. Everything else is a bug or an I/O failure. */
export class OperationError extends Error {
  constructor(
    readonly code: OperationErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** Replaces the `schema` option the tsconfig holds, for this run only. */
export interface SchemaOverrides {
  schemaSource?: 'supabase-local' | 'postgrest' | 'snapshot'
  /** Snapshot file, relative to `cwd` (implies `schemaSource: 'snapshot'`) */
  snapshot?: string
  /** Environment variable holding the database URL (postgrest source) */
  dbUrlEnv?: string
}

/** Which project an operation works on. */
export interface ProjectInput extends SchemaOverrides {
  /** The tsconfig, absolute or relative to `cwd`. Defaults to `tsconfig.json` */
  project?: string
}

/** `ProjectInput` for an operation that can say where the declarations go: the overrides file is imported relative to it. */
export interface GenerateInput extends ProjectInput {
  /** The declaration file the text is written to, absolute or relative to `cwd` */
  out?: string
}

/** A file the generation makes besides the declarations. */
export interface GeneratedFile {
  /** Absolute path */
  path: string
  text: string
}

/** A diagnostic placed in a file: option diagnostics at the value in the tsconfig, the others at 1:1. */
export interface LocatedDiagnostic {
  /** Absolute path */
  file: string
  /** 1-based */
  line: number
  /** 1-based */
  column: number
  code: number
  message: string
}

export interface GenerateResult {
  /** No diagnostic: the text is complete */
  ok: boolean
  /** Absolute path of the tsconfig */
  configFileName: string
  /** The declarations; an empty module when `ok` is false */
  text: string
  diagnostics: LocatedDiagnostic[]
  /**
   * Calls the scan found and did not plan (an unresolved select, relation, function or operand, a discarded widening),
   * at their own file, line and column. The text is complete without them and is written; a caller that wants every
   * call typed treats a non-empty list as a failure (the CLI exits non-zero)
   */
  coverage: LocatedDiagnostic[]
  /** Problems that do not stop the module (releases of another patch, selects left out, ...) */
  warnings: string[]
  /**
   * What the `overrides` option makes next to the overrides file: the check file and the manifest. Empty without the
   * option, and when the run has a diagnostic
   */
  sidecars: GeneratedFile[]
  /**
   * Absolute paths of the check files and manifests a removed overrides file left behind: the generator wrote them,
   * and the file they were made from no longer exists. Empty when the run has a diagnostic. `generate` removes them,
   * and `--check` fails on them
   */
  obsoleteSidecars: string[]
  /** Absolute paths the text depends on, the tsconfig included */
  watchedFiles: string[]
  /** Absolute paths of the directories the scan listed: what a new file or directory under them can change */
  scannedDirectories: string[]
  /** The directories and script files the scan met in them, left out ones included: what a later listing is compared with */
  scannedEntries: string[]
  /** The source files the scan read successfully: what vanished from a directory that could not be watched at once is told by their absence */
  scannedSources: string[]
  cache: CacheOutcome
  /** Fingerprint of everything that can change `text` */
  identity: string
}

export interface WatchHandle {
  close(): void
}

/** Watches a directory (not recursively); `filename` is relative to it, or null when the platform does not say. */
export type WatchFn = (directory: string, onEvent: (filename: string | null) => void) => WatchHandle

/** Last modification time of a file in milliseconds since the epoch, or undefined when it cannot be read. */
export type MtimeFn = (path: string) => Promise<number | undefined>

/** Time, as `watch` reads it. */
export interface Clock {
  now(): number
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
