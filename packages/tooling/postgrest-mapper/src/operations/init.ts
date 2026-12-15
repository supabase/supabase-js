import { dirname, join, posix as posixPath, relative, resolve, sep } from 'node:path'
import { createPlannerHost } from '../host'
import {
  findSupabaseConfigDir,
  loadFileSets,
  resolveProjectFiles,
  stripJsonc,
  type ProjectFs,
} from '../generate'
import { INDEX_EXTENSION, display, isIndexEntry, messageOf } from './config'
import { write } from './generate'
import { addToArray, addToObject, addToStringArray, parseJsonc } from './jsonc'
import { snapshot } from './snapshot'
import { OperationError, resolveDeps, type OperationDeps, type ResolvedDeps } from './types'

/** Where `init` points the project when `out` is not given, as in the design's examples. */
export const DEFAULT_OUT = 'src/supabase.types.d.ts'
/** The index file `init` creates, relative to the tsconfig. */
export const DEFAULT_INDEX = 'src/supabase.pgrst-index'
/** The snapshot a project without a local Supabase stack reads, relative to the tsconfig. */
export const DEFAULT_SNAPSHOT = 'supabase/postgrest-schema.json'
const SUPABASE_JS = '@supabase/supabase-js'

const INDEX_STUB = `// postgrest-mapper index file: its content is ignored. Its extension (${INDEX_EXTENSION}) makes TypeScript run the
// content mapper configured in tsconfig.json, which scans this project and types its PostgREST calls.
`

export interface InitInput {
  /** The tsconfig, absolute or relative to `cwd`. Defaults to `tsconfig.json` */
  project?: string
  /** The declaration file `generate` writes. Defaults to `src/supabase.types.d.ts` next to the tsconfig */
  out?: string
  /** Take a snapshot of the live schema into `supabase/postgrest-schema.json` when the source is `supabase-local`. Defaults to true */
  snapshot?: boolean
  /** Write the declaration file once the project is configured. Defaults to true */
  generate?: boolean
  /** Add the `postgrest:*` scripts to the nearest package.json. Defaults to true */
  scripts?: boolean
}

export interface InitChange {
  /** Absolute path */
  file: string
  action: 'created' | 'edited'
  /** What changed, for example `added src/supabase.types.d.ts to include` */
  message: string
}

export interface InitResult {
  /** Absolute path of the tsconfig */
  configFileName: string
  /** Absolute path of the declaration file: the project includes and generates it only in `generated-file` mode */
  out: string
  /** Absolute path of the index file (created and included only in `content-mapper` mode) */
  index: string
  /**
   * What produces the project's global declarations, exactly one per tsconfig. `content-mapper`: TypeScript 7.1 or
   * later resolves from the project, so the content mapper supplies them through the index file and no declaration
   * file is included or generated. `generated-file`: any other compiler, no TypeScript, or Deno: the generated file
   * is the producer, and the `contentMappers` entry is only the options holder the CLI reads (older compilers ignore it).
   */
  producer: {
    kind: 'content-mapper' | 'generated-file'
    /** Why this one, for example `TypeScript 7.1.0 resolves from the project` */
    reason: string
    /** Absolute path of a declaration file that exists but must go in `content-mapper` mode (it would declare the same globals as the index): `init` never deletes it */
    stale?: string
  }
  /** The schema source of the entry `init` added; undefined when the tsconfig already had one */
  schemaSource?: 'supabase-local' | 'snapshot'
  /** The snapshot step; undefined when it did not apply (no live source) or was switched off. `skipped`: the stack could not be read */
  snapshot?: {
    /** Absolute path */
    file: string
    status: 'written' | 'unchanged' | 'skipped'
    reason?: string
  }
  /** The generate step; undefined when switched off or when the content mapper is the producer. `skipped`: no schema could be acquired, or the project reported diagnostics */
  generate?: { status: 'written' | 'unchanged' | 'skipped'; reason?: string }
  /** The scripts step; undefined when switched off. Without a package.json `packageJson` is unset and `reason` says why */
  scripts?: {
    /** Script names `init` inserted */
    added: string[]
    /** Script names that were there already, and were left as they are */
    existing: string[]
    /** Absolute path of the package.json the scripts live in */
    packageJson?: string
    /** Whether that package.json lists `@supabase/postgrest-mapper`, which the scripts' `postgrest-mapper` binary comes from */
    installed?: boolean
    reason?: string
  }
  /** Empty when the project was already set up */
  changes: InitChange[]
}

const posix = (path: string): string => path.split(sep).join('/')

// TypeScript's own wildcard semantics for `include` (`getSubPatternFromSpec`, `usage: 'files'` in its `utilities.ts`):
// `*` matches within a segment (not a leading dot, not a `.min.js` ending), `?` one character, `**` any directories
// (not dot-directories or package folders), a last segment without `.`, `*` or `?` is a directory (`/**/*`), and a
// wildcard segment never matches `node_modules`, `bower_components` or `jspm_packages`. The pattern is anchored at the
// tsconfig directory, so an entry covers a file exactly when TypeScript's file matcher would take it.
const RESERVED = /[^\w\s/]/g
const NOT_A_PACKAGE_FOLDER = '(?!(node_modules|bower_components|jspm_packages)(/|$))'
const SINGLE_ASTERISK = '([^./]|(\\.(?!min\\.js$))?)*'
const DOUBLE_ASTERISK = `(/${NOT_A_PACKAGE_FOLDER}[^/.][^/]*)*?`
const wildcard = (match: string): string =>
  match === '*' ? SINGLE_ASTERISK : match === '?' ? '[^/]' : `\\${match}`

/** `dir` as an absolute `/` path, a drive letter becoming its first segment, so `..` and `.` collapse as in TypeScript */
const rooted = (dir: string): string => posixPath.resolve('/', posix(dir))

function includePattern(entry: string, dir: string): RegExp | undefined {
  const components = ['', ...posixPath.resolve(rooted(dir), entry).split('/').filter(Boolean)]
  const lastComponent = components[components.length - 1]!
  if (lastComponent === '**') return undefined // TypeScript matches nothing for a trailing `**`
  if (!/[.*?]/.test(lastComponent)) components.push('**', '*')
  let pattern = ''
  let written = false
  for (let component of components) {
    if (component === '**') {
      pattern += DOUBLE_ASTERISK
    } else {
      if (written) pattern += '/'
      let part = ''
      if (component.startsWith('*')) {
        part += `([^./]${SINGLE_ASTERISK})?`
        component = component.slice(1)
      } else if (component.startsWith('?')) {
        part += '[^./]'
        component = component.slice(1)
      }
      part += component.replace(RESERVED, wildcard)
      if (part !== component) pattern += NOT_A_PACKAGE_FOLDER
      pattern += part
    }
    written = true
  }
  return new RegExp(`^(${pattern})$`)
}

/** Does a tsconfig `include` / `files` entry already cover `file`? Both are relative to `dir`, the tsconfig's directory. */
export function entryCovers(entry: string, file: string, dir: string): boolean {
  return includePattern(entry, dir)?.test(posixPath.resolve(rooted(dir), file)) ?? false
}

/**
 * The index files the tsconfig takes without naming them, sorted: those in `indexFiles` (the directories its file set
 * reaches, that `exclude` leaves in) that an `include` entry (a directory or a glob) matches, or `**\/*` does when the
 * tsconfig lists no `include` and no `files`, which skips a dot-directory.
 */
function coveredIndexes(
  indexFiles: string[],
  projectDir: string,
  sets: Awaited<ReturnType<typeof loadFileSets>>
): string[] {
  const patterns = sets.include
    ? sets.include.value.map(
        (entry) => posix(relative(projectDir, resolve(sets.include!.base, entry))) || '.'
      )
    : ['**/*']
  // `files` entries are program roots whatever they are, and were looked at already
  if (sets.include ? patterns.length === 0 : sets.files !== undefined) return []
  return indexFiles.filter((file) => {
    const rel = posix(relative(projectDir, file))
    return patterns.some((pattern) => entryCovers(pattern, rel, projectDir))
  })
}

/**
 * Sets a project up for the mapper (design v5 §3): the `contentMappers` entry for `.pgrst-index` (schema source
 * `supabase-local` when a `supabase/config.toml` is found at or above the project, a snapshot at
 * `supabase/postgrest-schema.json` otherwise), the stub index file in the tsconfig's `include` (or `files`), and
 * exactly one producer of the declarations (see `InitResult.producer`): the content mapper on TypeScript 7.1 or
 * later, else the generated declaration file, which is also included and, next to a `deno.json`, goes to
 * `compilerOptions.types`, because Deno does not discover ambient files. Comments and formatting are kept: only inserted text changes. Idempotent: a
 * project that is set up gets no change. Throws `OperationError` when a file cannot be read or edited, or when the
 * planner cannot say which PostgREST line the entry should name.
 */
export async function init(deps: OperationDeps, input: InitInput = {}): Promise<InitResult> {
  const { fs, cwd, ...rest } = resolveDeps(deps)
  const base: ResolvedDeps = { ...rest, fs, cwd }
  const configFileName = resolve(cwd, input.project ?? 'tsconfig.json')
  const projectDir = dirname(configFileName)
  const shown = (path: string): string => display(cwd, path)
  const out = resolve(cwd, input.out ?? resolve(projectDir, DEFAULT_OUT))
  let index = resolve(projectDir, DEFAULT_INDEX)
  const outRel = posix(relative(projectDir, out))

  let text: string
  try {
    text = await fs.readFile(configFileName)
  } catch (error) {
    throw new OperationError(
      'config-unreadable',
      `cannot read ${shown(configFileName)}: ${messageOf(error)}`
    )
  }
  let root
  try {
    root = parseJsonc(text)
  } catch (error) {
    throw new OperationError(
      'config-invalid',
      `cannot parse ${shown(configFileName)}: ${messageOf(error)}`
    )
  }
  if (root.kind !== 'object') {
    throw new OperationError('config-invalid', `${shown(configFileName)} is not an object`)
  }

  const changes: InitChange[] = []
  const edit = async (
    path: string,
    message: string,
    change: (current: string) => string | undefined
  ): Promise<void> => {
    const current = await fs.readFile(path)
    let next: string | undefined
    try {
      next = change(current)
    } catch (error) {
      throw new OperationError('edit-failed', `cannot edit ${shown(path)}: ${messageOf(error)}`)
    }
    if (next === undefined || next === current) return
    await fs.writeFile(path, next)
    changes.push({ file: path, action: 'edited', message })
  }

  // the planner is asked before anything is written, and only when an entry has to be added
  const { contentMappers } = JSON.parse(stripJsonc(text)) as { contentMappers?: unknown }
  const existingEntry = Array.isArray(contentMappers)
    ? contentMappers.find(isIndexEntry)
    : undefined
  const hasEntry = existingEntry !== undefined
  let schemaSource: InitResult['schemaSource']
  let entry: unknown
  if (!hasEntry) {
    const line = await plannerLine({ ...rest, fs, cwd })
    schemaSource = (await findSupabaseConfigDir(fs, projectDir)) ? 'supabase-local' : 'snapshot'
    const sdk = await dependsOnSupabaseJs(fs, projectDir)
    entry = {
      package: '@supabase/postgrest-mapper',
      extensions: [INDEX_EXTENSION],
      options: {
        postgrest: line,
        // an application that installs `@supabase/supabase-js` has no `@supabase/postgrest-js` of its own to import from
        ...(sdk ? { importFrom: SUPABASE_JS } : {}),
        schema:
          schemaSource === 'supabase-local'
            ? { source: 'supabase-local' }
            : { source: 'snapshot', path: DEFAULT_SNAPSHOT },
      },
    }
  }

  const producer = await chooseProducer(fs, projectDir)
  const mapperMode = producer.kind === 'content-mapper'

  // without `include` and `files` the tsconfig already takes every file below it, unless it inherits some: a local
  // `include` (or `files`) replaces the inherited one, so the inherited entries are carried over, rebased to this tsconfig
  const own = root.properties.some((p) => p.key === 'include')
    ? 'include'
    : root.properties.some((p) => p.key === 'files')
      ? 'files'
      : undefined
  let key: 'include' | 'files' | undefined = own
  let inherited: string[] = []
  let inheritedAll: string[] = []
  if (own === undefined) {
    const sets = await loadFileSets(fs, configFileName)
    const rebase = (set?: { value: string[]; base: string }): string[] =>
      (set?.value ?? []).map(
        (entry) => posix(relative(projectDir, resolve(set!.base, entry))) || '.'
      )
    inheritedAll = [...rebase(sets.include), ...rebase(sets.files)]
    key = sets.include ? 'include' : sets.files ? 'files' : undefined
    inherited = rebase(key === 'files' ? sets.files : sets.include)
  }
  const include = async (rel: string): Promise<void> => {
    if (key === undefined || rel.startsWith('..')) return
    if (inheritedAll.some((item) => entryCovers(item, rel, projectDir))) return
    await edit(configFileName, `added ${rel} to ${key}`, (current) => {
      let next = current
      // an inherited entry is carried over as is: a glob next to it may name it without taking its files
      // (`*` names `app`, not `app/main.ts`), so only the file added here is checked for coverage
      for (const value of [...inherited, rel]) {
        next =
          addToStringArray(next, [key!], value, (existing) =>
            existing.some(
              (item) => item === value || (value === rel && entryCovers(item, value, projectDir))
            )
          ) ?? next
      }
      return next
    })
  }

  const exists = (file: string): Promise<boolean> =>
    fs.readFile(file).then(
      () => true,
      () => false
    )

  if (mapperMode) {
    // a project takes one index file, chosen before anything is written so that a refusal leaves it as it was: one the
    // project's file set takes and the entry's own `include` (which narrows the files the mapper handles) lets through
    const sets = await loadFileSets(fs, configFileName)
    const project = await resolveProjectFiles(fs, { configFileName, projectDir })
    const narrowed = (existingEntry as { include?: unknown } | undefined)?.include
    const handled = (file: string): boolean =>
      !Array.isArray(narrowed) ||
      narrowed.some(
        (pattern) =>
          typeof pattern === 'string' &&
          entryCovers(pattern, posix(relative(projectDir, file)), projectDir)
      )
    // `exclude` removes a file from `include`, not from `files`
    const taken = (file: string): boolean => handled(file) && !project.isExcluded(file)
    let chosen: string | undefined
    for (const [set, usable] of [
      [sets.files, handled],
      [sets.include, taken],
    ] as const) {
      const listed = set?.value.find(
        (item) =>
          item.endsWith(INDEX_EXTENSION) && !/[*?]/.test(item) && usable(resolve(set.base, item))
      )
      if (set && listed !== undefined) {
        chosen = resolve(set.base, listed)
        break
      }
    }
    // else one a directory or a glob of the tsconfig takes: the default when it is one of those, else the first of them
    if (chosen === undefined) {
      const covered = coveredIndexes(project.indexFiles, projectDir, sets).filter(handled)
      chosen = covered.includes(index) ? index : covered[0]
    }
    // else the default, which `include` below adds to the tsconfig
    if (chosen === undefined) {
      if (!(key === 'files' ? handled : taken)(index)) {
        const rel = posix(relative(projectDir, index))
        throw new OperationError(
          'config-invalid',
          key !== 'files' && project.isExcluded(index)
            ? `${shown(configFileName)}: the index file ${rel} is excluded by exclude, so no index file supplies the declarations. Remove it from exclude, or include another ${INDEX_EXTENSION} file`
            : `${shown(configFileName)}: the index file ${rel} is outside the include of the ${INDEX_EXTENSION} contentMappers entry, so the mapper would not handle it. Add it to that include, or include another ${INDEX_EXTENSION} file the entry takes`
        )
      }
      chosen = index
    }
    index = chosen
  }

  if (entry !== undefined) {
    await edit(configFileName, `added the ${INDEX_EXTENSION} entry to contentMappers`, (current) =>
      addToArray(current, ['contentMappers'], entry, () => false)
    )
  }
  if (mapperMode) {
    const indexRel = posix(relative(projectDir, index))
    if (!(await exists(index))) {
      await fs.mkdir(dirname(index))
      await fs.writeFile(index, INDEX_STUB)
      changes.push({ file: index, action: 'created', message: 'created the index file' })
    }
    await include(indexRel)
  } else {
    await include(outRel)
  }

  for (const name of mapperMode ? [] : ['deno.json', 'deno.jsonc']) {
    const denoFile = resolve(projectDir, name)
    if (!(await exists(denoFile))) continue
    const typesEntry = outRel.startsWith('..') ? outRel : `./${outRel}`
    await edit(denoFile, `added ${typesEntry} to compilerOptions.types`, (current) =>
      addToStringArray(current, ['compilerOptions', 'types'], typesEntry)
    )
    break
  }

  // the declarations are generated from the schema the entry names; a live source is also saved as a snapshot, which
  // is what CI reads
  const source =
    schemaSource ??
    (existingEntry as { options?: { schema?: { source?: unknown } } } | undefined)?.options?.schema
      ?.source
  const live = source === 'supabase-local'
  const workdir = live ? ((await findSupabaseConfigDir(fs, projectDir)) ?? projectDir) : undefined
  const snapshotFile = resolve(projectDir, DEFAULT_SNAPSHOT)
  let snapshotStep: InitResult['snapshot']
  if (workdir !== undefined && input.snapshot !== false) {
    const existed = await exists(snapshotFile)
    try {
      const result = await snapshot(base, { out: snapshotFile, workdir })
      const status = result.status === 'written' ? 'written' : 'unchanged'
      if (status === 'written') {
        const action = existed ? 'edited' : 'created'
        changes.push({ file: snapshotFile, action, message: 'wrote the schema snapshot' })
      }
      snapshotStep = { file: snapshotFile, status }
    } catch (error) {
      snapshotStep = { file: snapshotFile, status: 'skipped', reason: firstLine(messageOf(error)) }
    }
  }

  let generateStep: InitResult['generate']
  if (input.generate !== false && !mapperMode) {
    const existed = await exists(out)
    try {
      const result = await write(base, { project: configFileName, out })
      if (!result.ok) {
        generateStep = { status: 'skipped', reason: diagnosticsReason(result.diagnostics) }
      } else {
        if (result.changed) {
          const action = existed ? 'edited' : 'created'
          changes.push({ file: out, action, message: 'generated the declarations' })
        }
        generateStep = { status: result.changed ? 'written' : 'unchanged' }
      }
    } catch (error) {
      generateStep = { status: 'skipped', reason: firstLine(messageOf(error)) }
    }
  }

  const scriptsStep =
    input.scripts === false
      ? undefined
      : await addScripts(fs, changes, {
          configFileName,
          out,
          snapshotFile,
          workdir,
          shown,
          mapperMode,
        })

  return {
    configFileName,
    out,
    index,
    producer: {
      ...producer,
      ...(mapperMode && (await exists(out)) ? { stale: out } : {}),
    },
    ...(schemaSource ? { schemaSource } : {}),
    ...(snapshotStep ? { snapshot: snapshotStep } : {}),
    ...(generateStep ? { generate: generateStep } : {}),
    ...(scriptsStep ? { scripts: scriptsStep } : {}),
    changes,
  }
}

/** The version of the `typescript` package the project resolves, through the injected fs; undefined when there is none. */
async function resolvedTypescriptVersion(
  fs: ResolvedDeps['fs'],
  projectDir: string
): Promise<string | undefined> {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    try {
      const manifest = JSON.parse(
        await fs.readFile(join(dir, 'node_modules', 'typescript', 'package.json'))
      ) as { version?: unknown }
      if (typeof manifest.version === 'string') return manifest.version
    } catch {
      // keep climbing
    }
    if (dirname(dir) === dir) return undefined
  }
}

/**
 * Exactly one producer of the global declarations is visible to a tsconfig: on TypeScript 7.1 or later the content
 * mapper, whose index file declares them in memory; everywhere else (an older compiler, none found, Deno, which has
 * no content mappers) the generated file. Both at once would declare the same globals twice and disagree after a
 * schema change.
 */
async function chooseProducer(
  fs: ResolvedDeps['fs'],
  projectDir: string
): Promise<{ kind: 'content-mapper' | 'generated-file'; reason: string }> {
  for (const name of ['deno.json', 'deno.jsonc']) {
    const found = await fs.readFile(resolve(projectDir, name)).then(
      () => true,
      () => false
    )
    if (found) {
      return {
        kind: 'generated-file',
        reason: `${name} is next to the tsconfig: Deno has no content mappers`,
      }
    }
  }
  const version = await resolvedTypescriptVersion(fs, projectDir)
  if (version === undefined) {
    return {
      kind: 'generated-file',
      reason: 'no TypeScript resolves from the project, so no content mapper can run',
    }
  }
  const [, major, minor] = /^(\d+)\.(\d+)/.exec(version) ?? []
  if (Number(major) > 7 || (Number(major) === 7 && Number(minor) >= 1)) {
    return { kind: 'content-mapper', reason: `TypeScript ${version} resolves from the project` }
  }
  return {
    kind: 'generated-file',
    reason: `TypeScript ${version} resolves from the project, and content mappers need 7.1`,
  }
}

const firstLine = (message: string): string => message.trim().split('\n')[0]!.trim()

function diagnosticsReason(diagnostics: { message: string }[]): string {
  const [first, ...more] = diagnostics
  if (!first) return 'the project reported a problem'
  return `${firstLine(first.message)}${more.length > 0 ? ` (and ${more.length} more)` : ''}`
}

/** A path as a shell word: left alone unless it holds a character the shell would read. */
const word = (path: string): string => (/^[\w@%+=:,./-]+$/.test(path) ? path : JSON.stringify(path))

/** The nearest package.json at or above `startDir`, with its text. */
async function findPackageJson(
  fs: ResolvedDeps['fs'],
  startDir: string
): Promise<{ file: string; text: string } | undefined> {
  for (let dir = startDir; ; dir = dirname(dir)) {
    const file = join(dir, 'package.json')
    try {
      return { file, text: await fs.readFile(file) }
    } catch {
      // keep climbing
    }
    if (dirname(dir) === dir) return undefined
  }
}

/**
 * Adds the `postgrest:*` scripts that are missing to the nearest package.json (existing ones stay as they are), with
 * paths relative to that package.json. The check script of a live source reads the snapshot, so CI needs no database.
 */
async function addScripts(
  fs: ResolvedDeps['fs'],
  changes: InitChange[],
  project: {
    configFileName: string
    out: string
    snapshotFile: string
    workdir: string | undefined
    shown: (path: string) => string
    /** The content mapper is the producer: no declaration file exists, so only the snapshot script applies */
    mapperMode: boolean
  }
): Promise<NonNullable<InitResult['scripts']>> {
  const found = await findPackageJson(fs, dirname(project.configFileName))
  if (!found) {
    return {
      added: [],
      existing: [],
      reason: 'no package.json found at or above the project',
    }
  }
  const packageDir = dirname(found.file)
  const rel = (path: string): string => word(posix(relative(packageDir, path)) || '.')
  const generateCommand = `postgrest-mapper generate${
    resolve(packageDir, 'tsconfig.json') === project.configFileName
      ? ''
      : ` --project ${rel(project.configFileName)}`
  } --out ${rel(project.out)}`
  // the content mapper regenerates the declarations in memory on each compile from the schema the entry names, so
  // there is no file to watch or to find stale: `tsc` is the check
  const scripts: [string, string][] = project.mapperMode
    ? []
    : [
        ['postgrest:watch', `${generateCommand} --watch`],
        [
          'postgrest:check',
          `${generateCommand} --check${
            project.workdir !== undefined ? ` --snapshot ${rel(project.snapshotFile)}` : ''
          }`,
        ],
      ]
  if (project.workdir !== undefined) {
    scripts.push([
      'postgrest:snapshot',
      `postgrest-mapper snapshot --out ${rel(project.snapshotFile)}${
        project.workdir === packageDir ? '' : ` --workdir ${rel(project.workdir)}`
      }`,
    ])
  }
  const added: string[] = []
  const existing: string[] = []
  let text = found.text
  try {
    for (const [name, command] of scripts) {
      const next = addToObject(text, 'scripts', name, command)
      if (next === undefined) existing.push(name)
      else {
        text = next
        added.push(name)
      }
    }
    const manifest = JSON.parse(stripJsonc(text)) as Record<string, unknown>
    const installed = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]
      .map((field) => manifest[field])
      .some(
        (deps) => typeof deps === 'object' && deps !== null && '@supabase/postgrest-mapper' in deps
      )
    if (text !== found.text) {
      await fs.writeFile(found.file, text)
      changes.push({
        file: found.file,
        action: 'edited',
        message: `added the ${added.join(', ')} script${added.length > 1 ? 's' : ''}`,
      })
    }
    return { added, existing, packageJson: found.file, installed }
  } catch (error) {
    return {
      added: [],
      existing: [],
      reason: `cannot edit ${project.shown(found.file)}: ${messageOf(error)}`,
    }
  }
}

/** Does the nearest package.json at or above the project list `@supabase/supabase-js` as a dependency? */
async function dependsOnSupabaseJs(fs: ResolvedDeps['fs'], projectDir: string): Promise<boolean> {
  const found = await findPackageJson(fs, projectDir)
  if (!found) return false
  try {
    const manifest = JSON.parse(stripJsonc(found.text)) as Record<string, unknown>
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some(
      (field) => {
        const deps = manifest[field]
        return typeof deps === 'object' && deps !== null && SUPABASE_JS in deps
      }
    )
  } catch {
    return false
  }
}

/** `16.8` for a planner that models PostgREST 16.8.x: the `postgrest` option names a line. */
async function plannerLine(deps: OperationDeps): Promise<string> {
  const host =
    deps.createHost?.() ?? createPlannerHost(deps.wasmPath ? { wasmPath: deps.wasmPath } : {})
  try {
    const info = await host.info()
    if (!info.ok) {
      throw new OperationError(
        'planner-unavailable',
        `the planner could not start: ${`${info.error.code ?? ''} ${info.error.message ?? ''}`.trim()}`
      )
    }
    return info.postgrest.version.split('.').slice(0, 2).join('.')
  } finally {
    await host.close()
  }
}
