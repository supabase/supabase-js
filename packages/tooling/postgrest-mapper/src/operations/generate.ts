import { dirname, resolve } from 'node:path'
import { createGenerator, generateFrom, type Generator } from '../generate'
import { locateOptionDiagnostic, readMapperConfig } from './config'
import {
  resolveDeps,
  type GenerateInput,
  type GenerateResult,
  type GeneratedFile,
  type LocatedDiagnostic,
  type OperationDeps,
  type OperationFs,
  type ResolvedDeps,
} from './types'

/**
 * One run of the generate pipeline on a generator the caller keeps (`watch` reuses its planner and live schema).
 * With a `holder` the generator keeps a live schema fresh for as long as the holder lives (see `Generator.generate`).
 */
export async function generateWith(
  deps: ResolvedDeps,
  input: GenerateInput,
  generator: Generator,
  holder?: string
): Promise<GenerateResult> {
  const config = await readMapperConfig(deps, input)
  const output = await generateFrom(generator, {
    configFileName: config.configFileName,
    options: config.options,
    ...(holder !== undefined ? { holder } : {}),
    ...(input.out !== undefined ? { moduleFile: resolve(deps.cwd, input.out) } : {}),
  })
  const diagnostics: LocatedDiagnostic[] = [
    ...output.optionDiagnostics.map((diagnostic) => locateOptionDiagnostic(config, diagnostic)),
    ...output.diagnostics.map((diagnostic) => ({
      file: config.configFileName,
      line: 1,
      column: 1,
      code: diagnostic.code,
      message: diagnostic.messageText,
    })),
  ]
  return {
    ok: diagnostics.length === 0,
    configFileName: config.configFileName,
    text: output.text,
    diagnostics,
    coverage: output.coverage.map((finding) => ({
      file: finding.file,
      line: finding.line,
      column: finding.column,
      code: finding.code,
      message: finding.message,
    })),
    warnings: output.warnings,
    sidecars:
      diagnostics.length === 0 && output.overrides
        ? [output.overrides.checkFile, output.overrides.manifest]
        : [],
    obsoleteSidecars: diagnostics.length === 0 ? (output.obsoleteSidecars ?? []) : [],
    watchedFiles: [...output.watchedFiles, config.configFileName],
    scannedDirectories: output.scannedDirectories,
    scannedEntries: output.scannedEntries,
    scannedSources: output.scannedSources,
    cache: output.cache,
    identity: output.identity,
  }
}

/**
 * Generates the declarations of the project in the tsconfig `input.project` (default `tsconfig.json`): reads its
 * `contentMappers` entry for `.pgrst-index`, runs the pipeline and returns the text with every diagnostic located.
 * Throws `OperationError` when the tsconfig cannot be read or has no entry. The planner is stopped before it returns.
 */
export async function generate(
  deps: OperationDeps,
  input: GenerateInput = {}
): Promise<GenerateResult> {
  const resolved = resolveDeps(deps)
  const generator = createGenerator(resolved)
  try {
    return await generateWith(resolved, input, generator)
  } finally {
    await generator.close()
  }
}

export interface WriteInput extends GenerateInput {
  /** The declaration file, absolute or relative to `cwd` */
  out: string
}

export interface WriteResult extends GenerateResult {
  /** Absolute path of the output */
  out: string
  /** Whether the file was written; false when it already held the text or when generation failed (nothing is written) */
  changed: boolean
  /** The sidecars that were written (the others already held their text) */
  changedSidecars: string[]
  /** The sidecars of a removed overrides file that were removed (`obsoleteSidecars` of the result) */
  removedSidecars: string[]
}

/** Writes `text` to `path` (creating its directory) unless the file already holds it. */
export async function writeIfChanged(
  fs: Pick<OperationFs, 'readFile' | 'writeFile' | 'mkdir'>,
  path: string,
  text: string
): Promise<boolean> {
  const existing = await fs.readFile(path).catch(() => undefined)
  if (existing === text) return false
  await fs.mkdir(dirname(path))
  await fs.writeFile(path, text)
  return true
}

/** Writes the files that differ and returns their paths. */
export async function writeFiles(
  fs: Pick<OperationFs, 'readFile' | 'writeFile' | 'mkdir'>,
  files: readonly GeneratedFile[]
): Promise<string[]> {
  const changed: string[] = []
  for (const file of files) {
    if (await writeIfChanged(fs, file.path, file.text)) changed.push(file.path)
  }
  return changed
}

/** Removes the sidecars of an overrides file that is gone, and returns them. */
export async function removeSidecars(
  fs: Pick<OperationFs, 'rm'>,
  paths: readonly string[]
): Promise<string[]> {
  for (const path of paths) await fs.rm(path)
  return [...paths]
}

/**
 * `generate`, then the declarations are written to `input.out` when the file differs, and so are the files the overrides
 * file brings; the ones of an overrides file that is gone are removed. Nothing is written or removed on diagnostics.
 */
export async function writeWith(
  deps: ResolvedDeps,
  input: WriteInput,
  generator: Generator,
  holder?: string
): Promise<WriteResult> {
  const out = resolve(deps.cwd, input.out)
  const result = await generateWith(deps, input, generator, holder)
  const changed = result.ok ? await writeIfChanged(deps.fs, out, result.text) : false
  const changedSidecars = result.ok ? await writeFiles(deps.fs, result.sidecars) : []
  const removedSidecars = await removeSidecars(deps.fs, result.obsoleteSidecars)
  return { ...result, out, changed, changedSidecars, removedSidecars }
}

export async function write(deps: OperationDeps, input: WriteInput): Promise<WriteResult> {
  const resolved = resolveDeps(deps)
  const generator = createGenerator(resolved)
  try {
    return await writeWith(resolved, input, generator)
  } finally {
    await generator.close()
  }
}

export type CheckStatus = 'up-to-date' | 'missing' | 'stale' | 'failed'

type Compared = Exclude<CheckStatus, 'failed'>

/** How one file stands against what the generation makes. */
export interface CheckedFile {
  /** Absolute path */
  path: string
  /** `obsolete`: a sidecar the generator wrote for an overrides file that is gone; the generation makes no such file */
  status: Compared | 'obsolete'
  /** For `stale`: the first differing lines, `  <line>: - <current>` and `  <line>: + <generated>` */
  drift: string[]
}

export interface CheckResult extends GenerateResult {
  /** Absolute path of the output */
  out: string
  /** `failed`: generation reported diagnostics and nothing was compared. Else the status of `out`, the declarations */
  status: CheckStatus
  /** For `stale`: the first differing lines of `out`, `  <line>: - <current>` and `  <line>: + <generated>` */
  drift: string[]
  /**
   * The same for each file the overrides file brings: a stale one fails the check like a stale `out`, and so does the
   * sidecar of an overrides file that is gone (`obsolete`)
   */
  sidecarStatus: CheckedFile[]
}

const MAX_SHOWN = 5

/** A short summary of how `current` differs from `next`: the first differing lines. */
export function summarizeDrift(current: string, next: string): string[] {
  const a = current.split('\n')
  const b = next.split('\n')
  const lines: string[] = []
  let differing = 0
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue
    differing++
    if (differing > MAX_SHOWN) continue
    if (a[i] !== undefined) lines.push(`  ${i + 1}: - ${a[i]}`)
    if (b[i] !== undefined) lines.push(`  ${i + 1}: + ${b[i]}`)
  }
  if (differing > MAX_SHOWN) lines.push(`  ... and ${differing - MAX_SHOWN} more differing line(s)`)
  return lines
}

/** One file against the text the generation makes of it. */
async function checkFile(
  fs: Pick<OperationFs, 'readFile'>,
  path: string,
  text: string
): Promise<CheckedFile & { status: Compared }> {
  const existing = await fs.readFile(path).catch(() => undefined)
  if (existing === text) return { path, status: 'up-to-date', drift: [] }
  if (existing === undefined) return { path, status: 'missing', drift: [] }
  return { path, status: 'stale', drift: summarizeDrift(existing, text) }
}

/**
 * `generate`, then the declarations are compared with `input.out`, and the check file and the manifest of the
 * overrides file with theirs; nothing is ever written.
 */
export async function check(deps: OperationDeps, input: WriteInput): Promise<CheckResult> {
  const resolved = resolveDeps(deps)
  const out = resolve(resolved.cwd, input.out)
  const result = await generate(deps, input)
  if (!result.ok) return { ...result, out, status: 'failed', drift: [], sidecarStatus: [] }
  const declarations = await checkFile(resolved.fs, out, result.text)
  const sidecarStatus = [
    ...(await Promise.all(
      result.sidecars.map((file) => checkFile(resolved.fs, file.path, file.text))
    )),
    ...result.obsoleteSidecars.map(
      (path): CheckedFile => ({ path, status: 'obsolete', drift: [] })
    ),
  ]
  return {
    ...result,
    out,
    status: declarations.status,
    drift: declarations.drift,
    sidecarStatus,
  }
}
