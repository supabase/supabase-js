import { basename, dirname, join, resolve } from 'node:path'
import type { ProjectFs } from '../generate/project'
import { checkFileHeader } from './check'
import { checkFileOf, manifestFileOf } from './index'

/** `a.check.ts` -> `a.ts` */
const CHECK_FILE = /^(.+)\.check\.([mc]?ts)$/

/** Whether `value` is what `buildManifest` makes: the manifest has no marker of its own, so the shape is the proof. */
const isManifest = (value: unknown): value is { overrides: { file: string } } => {
  if (typeof value !== 'object' || value === null) return false
  const m = value as Record<string, unknown>
  const o = m.overrides as Record<string, unknown> | null | undefined
  return (
    typeof m.generator === 'number' &&
    typeof m.schemaInputFingerprint === 'string' &&
    typeof o === 'object' &&
    o !== null &&
    typeof o.file === 'string' &&
    typeof o.fingerprint === 'string' &&
    'proofs' in m &&
    'claims' in m &&
    'coverage' in m
  )
}

/** The overrides file a sidecar was made from, when the generator wrote the sidecar. Undefined for any other file. */
async function sourceOf(
  fs: Pick<ProjectFs, 'readFile'>,
  directory: string,
  name: string
): Promise<string | undefined> {
  const path = join(directory, name)
  const check = CHECK_FILE.exec(name)
  // by name first: a directory holds files nothing here made, and a read can block (a FIFO) or cost (a big file)
  if (!check && !name.endsWith('.manifest.json')) return undefined
  const text = await fs.readFile(path).catch(() => undefined)
  if (text === undefined) return undefined
  if (check) {
    const sourceName = `${check[1]}.${check[2]}`
    if (!text.startsWith(`${checkFileHeader(sourceName)}\n`)) return undefined
    const source = join(directory, sourceName)
    return checkFileOf(source) === path ? source : undefined
  }
  let manifest: unknown
  try {
    manifest = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isManifest(manifest)) return undefined
  const source = resolve(directory, manifest.overrides.file)
  return manifestFileOf(source) === path ? source : undefined
}

/**
 * The check files and manifests of an overrides file that is gone, in `directories`: what the generator wrote for a
 * file that was removed, or that the `overrides` option no longer names. A file is only listed when the generator
 * provably wrote it (the header of a check file, the shape of a manifest), it names an overrides file whose own
 * sidecar path is this file, and that file does not exist: a sidecar of an overrides file that is still there is the
 * user's to keep, and so is every file that merely looks alike. A sidecar of a moved overrides file is found only
 * in a directory that is looked at: the ones given, and the ones of the project's files that are check files, where
 * a moved overrides file left its own.
 */
export async function findObsoleteSidecars(
  fs: Pick<ProjectFs, 'readFile' | 'readdir'>,
  directories: readonly string[],
  projectFiles: readonly string[]
): Promise<string[]> {
  const found: string[] = []
  const looked = [
    ...directories,
    ...projectFiles.filter((file) => CHECK_FILE.test(basename(file))).map((file) => dirname(file)),
  ]
  for (const directory of new Set(looked.map((d) => resolve(d)))) {
    const entries = await fs.readdir(directory).catch(() => [])
    for (const entry of entries) {
      if (entry.isDirectory) continue
      const source = await sourceOf(fs, directory, entry.name)
      if (source === undefined) continue
      const gone = await fs.readFile(source).then(
        () => false,
        (error: unknown) => (error as { code?: unknown }).code === 'ENOENT'
      )
      if (gone) found.push(join(directory, entry.name))
    }
  }
  return found.sort()
}
