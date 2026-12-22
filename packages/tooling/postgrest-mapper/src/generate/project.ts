import { dirname, join, posix, relative, sep, win32, type PlatformPath } from 'node:path'
import { readdir, readFile, realpath } from 'node:fs/promises'

/** The file system the generator reads sources with. */
export interface ProjectFs {
  readFile(path: string): Promise<string>
  /** Entries of a directory; a missing directory is an error */
  readdir(path: string): Promise<{ name: string; isDirectory: boolean }[]>
  /**
   * The path with its symbolic links resolved, to tell a workspace package linked into `node_modules` from a
   * dependency. A file system without links omits it: a package is then only found when it is not below `node_modules`
   */
  realpath?(path: string): Promise<string>
}

export const nodeProjectFs: ProjectFs = {
  readFile: (path) => readFile(path, 'utf8'),
  realpath: (path) => realpath(path),
  readdir: async (path) =>
    (await readdir(path, { withFileTypes: true })).map((e) => ({
      name: e.name,
      isDirectory: e.isDirectory(),
    })),
}

export interface ProjectFiles {
  /** Absolute paths, sorted */
  files: string[]
  /**
   * Absolute paths, sorted: the tsconfig and every config of its `extends` chain (relative or package based, an
   * unreadable one included, so that creating it is noticed). What the files depend on besides themselves
   */
  configFiles: string[]
  /**
   * Absolute paths, sorted: every directory the scan listed, or tried to list (a root that does not exist yet
   * included). A file created in one of them, or a directory created below one, can change `files`
   */
  directories: string[]
  /**
   * Absolute paths, sorted: every directory and every script file (a file of a source or JavaScript extension, a
   * declaration included) the scan met in those directories, whether the `include` and `exclude` took it or not
   * (what is below an excluded directory was not listed). What a later listing is compared with to tell an entry
   * that appeared from one the scan already saw and left out
   */
  entries: string[]
  /**
   * Absolute paths, sorted: the index files (`.pgrst-index`) in the listed directories that the `exclude` leaves in.
   * They are not sources, so `files` never has them; whether an `include` takes one is for the caller to say
   */
  indexFiles: string[]
  /** Whether the tsconfig's `exclude` (`node_modules` and `outDir` included) removes an absolute path, one that does not exist yet too */
  isExcluded: (absolute: string) => boolean
  /** What the tsconfig says about where a non-relative import specifier points (`baseUrl`, `paths`) */
  moduleResolution: ModuleResolution
  /** Problems met while resolving (an unreadable tsconfig, an `extends` that cannot be resolved) */
  warnings: string[]
  /**
   * Directories that exist but could not be listed (a permission error): the files below them are missing from
   * `files`, so what was scanned is incomplete. A directory that does not exist is not one
   */
  unlisted: string[]
}

/** The `compilerOptions.baseUrl` and `compilerOptions.paths` of the project, as absolute locations. */
export interface ModuleResolution {
  /** Absolute directory a non-relative specifier is tried against after `paths` */
  baseUrl?: string
  /** The patterns (`@app/*`) with their targets, relative to `base` */
  paths?: { patterns: Record<string, string[]>; base: string }
}

/** The extension of the content mapper's index file */
export const INDEX_EXTENSION = '.pgrst-index'

/** The path operations the resolver works with: the platform's own, or `path.win32` / `path.posix` for a project of the other kind. */
export type ProjectPath = PlatformPath

export const NODE_PATH: ProjectPath = sep === win32.sep ? win32 : posix

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs']
const SCRIPT_EXTENSIONS = [...SOURCE_EXTENSIONS, ...JS_EXTENSIONS]

// ---------------------------------------------------------------------------------------------------------------
// tsconfig.json (JSON with comments and trailing commas)
// ---------------------------------------------------------------------------------------------------------------

/** Removes comments and trailing commas outside strings, so `JSON.parse` takes a tsconfig. */
export function stripJsonc(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 1
    } else {
      out += c
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

interface TsConfig {
  files?: string[]
  include?: string[]
  exclude?: string[]
  extends?: string | string[]
  compilerOptions?: {
    outDir?: string
    allowJs?: boolean
    rootDir?: string
    baseUrl?: string
    paths?: Record<string, unknown>
  }
}

interface ResolvedConfig {
  /** Directory the `files` / `include` / `exclude` of the final value are relative to */
  files?: { value: string[]; base: string }
  include?: { value: string[]; base: string }
  exclude?: { value: string[]; base: string }
  outDir?: string
  /** Absent until a config of the chain sets it, so a parent that says nothing never overrides an earlier one */
  allowJs?: boolean
  baseUrl?: string
  /** `base`: the directory of the config that set `paths`, what they are relative to without a `baseUrl` */
  paths?: { patterns: Record<string, string[]>; base: string }
}

/** TypeScript's template for the directory of the config being loaded; always the leaf of an `extends` chain. */
const CONFIG_DIR = '${configDir}'

/**
 * Substitutes `${configDir}` the way TypeScript 5.5+ does: a value that starts with it (any case) becomes a path
 * below `configDir`, the directory of the config being loaded (the leaf), never that of the inherited config that
 * wrote it. Any other value is returned as is.
 */
function substituteConfigDir(value: string, configDir: string, p: ProjectPath): string {
  return value.slice(0, CONFIG_DIR.length).toLowerCase() === CONFIG_DIR.toLowerCase()
    ? p.resolve(configDir, `./${value.slice(CONFIG_DIR.length)}`)
    : value
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

/** The files an `extends` can name, in the order TypeScript tries them: a path, or a package reached through `node_modules`. */
function extendsCandidates(base: string, specifier: string, p: ProjectPath): string[] {
  const withExtension = (path: string): string => (path.endsWith('.json') ? path : `${path}.json`)
  if (specifier.startsWith('.') || p.isAbsolute(specifier))
    return [withExtension(p.resolve(base, specifier))]
  const candidates: string[] = []
  for (let dir = base; ; dir = p.dirname(dir)) {
    const target = p.join(dir, 'node_modules', specifier)
    candidates.push(withExtension(target))
    if (!specifier.endsWith('.json')) candidates.push(p.join(target, 'tsconfig.json'))
    if (p.dirname(dir) === dir) return candidates
  }
}

async function loadConfig(
  fs: ProjectFs,
  configFileName: string,
  warnings: string[],
  configs: Set<string>,
  /** The directory `${configDir}` stands for: the one of the config the chain started from */
  configDir: string,
  p: ProjectPath,
  /** The configs being resolved right now (the recursion stack, not every config met): a repeat is a cycle */
  active = new Set<string>()
): Promise<ResolvedConfig> {
  const merged: ResolvedConfig = {}
  configs.add(configFileName)
  if (active.has(configFileName)) {
    warnings.push(`extends cycle: ${configFileName} extends itself: ignored`)
    return merged
  }
  active.add(configFileName)
  try {
    let config: TsConfig
    try {
      config = JSON.parse(stripJsonc(await fs.readFile(configFileName))) as TsConfig
    } catch (error) {
      warnings.push(
        `could not read ${configFileName}: ${error instanceof Error ? error.message : String(error)}`
      )
      return merged
    }
    const base = p.dirname(configFileName)
    const parents = typeof config.extends === 'string' ? [config.extends] : (config.extends ?? [])
    for (const parent of Array.isArray(parents) ? parents : []) {
      if (typeof parent !== 'string') {
        warnings.push(`extends '${String(parent)}' of ${configFileName} is not a path: ignored`)
        continue
      }
      const candidates = extendsCandidates(base, parent, p)
      let target = candidates[0]!
      if (candidates.length > 1) {
        // a package: the first candidate that exists, else the nearest one (its absence is reported by loadConfig)
        for (const candidate of candidates) {
          if (
            await fs.readFile(candidate).then(
              () => true,
              () => false
            )
          ) {
            target = candidate
            break
          }
        }
      }
      Object.assign(merged, await loadConfig(fs, target, warnings, configs, configDir, p, active))
    }
    const substituted = (values: string[]): string[] =>
      values.map((value) => substituteConfigDir(value, configDir, p))
    if (isStringArray(config.files)) merged.files = { value: substituted(config.files), base }
    if (isStringArray(config.include)) merged.include = { value: substituted(config.include), base }
    if (isStringArray(config.exclude)) merged.exclude = { value: substituted(config.exclude), base }
    const options = config.compilerOptions
    if (options && typeof options.outDir === 'string')
      merged.outDir = p.resolve(base, substituteConfigDir(options.outDir, configDir, p))
    if (options && typeof options.allowJs === 'boolean') merged.allowJs = options.allowJs
    if (options && typeof options.baseUrl === 'string')
      merged.baseUrl = p.resolve(base, substituteConfigDir(options.baseUrl, configDir, p))
    if (options && typeof options.paths === 'object' && options.paths !== null) {
      const patterns: Record<string, string[]> = {}
      for (const [pattern, targets] of Object.entries(options.paths)) {
        if (isStringArray(targets)) patterns[pattern] = substituted(targets)
      }
      merged.paths = { patterns, base }
    }
    return merged
  } finally {
    active.delete(configFileName)
  }
}

/** The `include` / `files` a tsconfig ends up with once its `extends` chain is merged, each with the directory its entries are relative to. */
export async function loadFileSets(
  fs: ProjectFs,
  configFileName: string
): Promise<Pick<ResolvedConfig, 'include' | 'files'>> {
  const { include, files } = await loadConfig(
    fs,
    configFileName,
    [],
    new Set(),
    dirname(configFileName),
    NODE_PATH
  )
  return { ...(include ? { include } : {}), ...(files ? { files } : {}) }
}

// ---------------------------------------------------------------------------------------------------------------
// Globs: `**`, `*`, `?` and a directory name standing for everything below it (what tsconfig `include` means)
// ---------------------------------------------------------------------------------------------------------------

const escapeRegExp = (s: string): string => s.replace(/[.+^${}()|[\]\\]/g, '\\$&')

/** The source of a regexp for one glob segment sequence, relative to `/`-separated paths. */
function globSource(glob: string): string {
  const segments = glob.split('/').filter((s) => s !== '' && s !== '.')
  let source = ''
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1
    if (segment === '**') {
      source += last ? '.*' : '(?:[^/]+/)*'
      return
    }
    source += segment
      .split('')
      .map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : escapeRegExp(c)))
      .join('')
    if (!last) source += '/'
  })
  return source
}

/**
 * Where a pattern starts and what follows: its leading segments up to the first wildcard (or file name) are the
 * directory `anchor` (absolute), the others the glob matched against what is below it.
 */
function splitPattern(
  pattern: string,
  base: string,
  p: ProjectPath
): { anchor: string; rest: string[] } {
  const segments = pattern.replace(/\\/g, '/').split('/')
  const fixed: string[] = []
  let at = 0
  for (; at < segments.length; at++) {
    const segment = segments[at]!
    if (/[*?]/.test(segment) || /\.[a-z]+$/i.test(segment)) break
    fixed.push(segment)
  }
  // an absolute pattern keeps its root: its leading empty segment must not be dropped by the join
  const joined = fixed.join('/')
  const anchor = p.resolve(base, joined === '' && p.isAbsolute(pattern) ? '/' : joined)
  return { anchor, rest: segments.slice(at).filter((s) => s !== '' && s !== '.') }
}

/**
 * A tsconfig-style pattern relative to `base`, as a test on absolute paths. A pattern without a wildcard and
 * extension names a directory (everything below it) or a file. The glob is matched against the path relative to the
 * pattern's own directory, `/`-separated, so a drive letter or a separator never takes part in the comparison.
 * With `below`, a match also takes everything below it, whatever the last segment looks like: that is how TypeScript
 * reads `exclude`, where `.config` is a directory.
 */
function matcher(
  pattern: string,
  base: string,
  p: ProjectPath,
  below = false
): (absolute: string) => boolean {
  const normalised = pattern.replace(/\\/g, '/')
  const hasWildcard = /[*?]/.test(normalised)
  const lastSegment = normalised.split('/').pop() ?? ''
  const isFile = !below && !hasWildcard && /\.[a-z]+$/i.test(lastSegment)
  const { anchor, rest } = splitPattern(pattern, base, p)
  const body = globSource(rest.join('/'))
  const regexp = new RegExp(isFile ? `^${body}$` : body === '' ? '^.*$' : `^${body}(?:/.*)?$`)
  return (path) => {
    const rel = p.relative(anchor, path)
    if (rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel)) return false
    return regexp.test(rel.split(p.sep).join('/'))
  }
}

/**
 * A test on absolute directories: can something below the directory match the pattern (the one `matcher` builds)? A
 * directory the pattern cannot reach need not be listed to find its files: a pattern naming `src/app.ts` has nothing to
 * look for in `src/private`.
 */
function reaches(pattern: string, base: string, p: ProjectPath): (directory: string) => boolean {
  const normalised = pattern.replace(/\\/g, '/')
  const isFile = !/[*?]/.test(normalised) && /\.[a-z]+$/i.test(normalised.split('/').pop() ?? '')
  const { anchor, rest } = splitPattern(pattern, base, p)
  const globs = rest.map((segment) =>
    segment === '**' ? undefined : new RegExp(`^${globSource(segment)}$`)
  )
  /** Whether a path below the `names` consumed so far can match `globs` from `at`; `at` past the end: all that is below */
  const below = (at: number, names: string[], from: number): boolean => {
    if (at === globs.length) return !isFile
    if (from === names.length) return true
    const glob = globs[at]
    if (glob === undefined) return below(at + 1, names, from) || below(at, names, from + 1)
    return glob.test(names[from]!) && below(at + 1, names, from + 1)
  }
  return (directory) => {
    const rel = p.relative(anchor, directory)
    if (rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel)) return false
    return below(0, rel === '' ? [] : rel.split(p.sep), 0)
  }
}

/**
 * The alternatives of a `scan` pattern's brace groups (`src/*.{ts,tsx}` is `src/*.ts` and `src/*.tsx`; groups may
 * nest or repeat), or `undefined` for an unbalanced brace. tsconfig patterns never go through this: TypeScript has
 * no braces in `include`.
 */
function expandBraces(pattern: string): string[] | undefined {
  let open = -1
  let depth = 0
  const commas: number[] = []
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '{') {
      if (depth++ === 0) open = i
    } else if (c === '}') {
      if (depth === 0) return undefined
      if (--depth === 0) {
        const head = pattern.slice(0, open)
        const tail = pattern.slice(i + 1)
        const bounds = [open, ...commas, i]
        const expanded: string[] = []
        for (let k = 0; k < bounds.length - 1; k++) {
          const rest = expandBraces(head + pattern.slice(bounds[k]! + 1, bounds[k + 1]) + tail)
          if (!rest) return undefined
          expanded.push(...rest)
        }
        return expanded
      }
    } else if (c === ',' && depth === 1) commas.push(i)
  }
  return depth === 0 ? [pattern] : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------------------------

async function walk(
  fs: ProjectFs,
  dir: string,
  isExcluded: (absolute: string) => boolean,
  visit: (file: string) => void,
  descends: (directory: string) => boolean,
  warnings: string[],
  directories: Set<string>,
  entries: Set<string>,
  indexFiles: Set<string>,
  unlisted: string[],
  p: ProjectPath
): Promise<void> {
  directories.add(dir)
  let listing: { name: string; isDirectory: boolean }[]
  try {
    listing = await fs.readdir(dir)
  } catch (error) {
    warnings.push(
      `could not list ${dir}: ${error instanceof Error ? error.message : String(error)}`
    )
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') unlisted.push(dir)
    return
  }
  for (const entry of listing) {
    const path = p.join(dir, entry.name)
    if (entry.isDirectory || SCRIPT_EXTENSIONS.some((ext) => entry.name.endsWith(ext)))
      entries.add(path)
    if (isExcluded(path)) continue
    if (!entry.isDirectory) {
      if (entry.name.endsWith(INDEX_EXTENSION)) indexFiles.add(path)
      visit(path)
    } else if (descends(path)) {
      await walk(
        fs,
        path,
        isExcluded,
        visit,
        descends,
        warnings,
        directories,
        entries,
        indexFiles,
        unlisted,
        p
      )
    }
  }
}

export interface ResolveProjectFilesOptions {
  /** Absolute path of the tsconfig, or an empty string for a project without one */
  configFileName: string
  /** Directory of a project without a tsconfig; defaults to the tsconfig's own */
  projectDir: string
  /** `options.scan`: globs relative to the project directory that replace the tsconfig's `include` / `files` */
  scan?: readonly string[]
  /** The path operations of the project's platform. Defaults to the running platform's; tests pass `path.win32` */
  path?: ProjectPath
}

/**
 * The files of a project that may hold builder chains (design v5 §4.1): the tsconfig's `files` and `include` minus
 * `exclude` (`node_modules` and `outDir` are always excluded), or `options.scan` when given. A small resolver, not
 * the TypeScript API (the mapper has no runtime dependency on it): `extends` follows relative paths and packages
 * (`node_modules`, upwards), a `.d.ts` is never scanned, a JavaScript file only when `allowJs` is set (or a `scan` glob names it).
 */
export async function resolveProjectFiles(
  fs: ProjectFs,
  options: ResolveProjectFilesOptions
): Promise<ProjectFiles> {
  const p = options.path ?? NODE_PATH
  const warnings: string[] = []
  const configs = new Set<string>()
  const config: ResolvedConfig = options.configFileName
    ? await loadConfig(
        fs,
        options.configFileName,
        warnings,
        configs,
        p.dirname(options.configFileName),
        p
      )
    : {}
  const root = options.projectDir

  const patterns: { pattern: string; base: string }[] = []
  const explicit = new Set<string>()
  if (options.scan !== undefined) {
    for (const pattern of options.scan) {
      const alternatives = expandBraces(pattern)
      if (alternatives) for (const alt of alternatives) patterns.push({ pattern: alt, base: root })
      else warnings.push(`scan pattern '${pattern}' has an unbalanced brace: ignored`)
    }
  } else {
    for (const file of config.files?.value ?? []) explicit.add(p.resolve(config.files!.base, file))
    if (config.include)
      for (const pattern of config.include.value) {
        patterns.push({ pattern, base: config.include.base })
      }
    else if (!config.files) patterns.push({ pattern: '**/*', base: root })
  }
  const includes = patterns.map((entry) => matcher(entry.pattern, entry.base, p))
  const reachable = patterns.map((entry) => reaches(entry.pattern, entry.base, p))

  const excludeBase = config.exclude?.base ?? root
  const excludes = (config.exclude?.value ?? []).map((pattern) =>
    matcher(pattern, excludeBase, p, true)
  )
  if (options.scan === undefined && config.outDir) excludes.push(matcher('.', config.outDir, p))
  const isExcluded = (absolute: string): boolean =>
    absolute.split(p.sep).includes('node_modules') || excludes.some((m) => m(absolute))

  const allowed = [
    ...SOURCE_EXTENSIONS,
    ...(config.allowJs === true || options.scan !== undefined ? JS_EXTENSIONS : []),
  ]
  const isSource = (file: string): boolean =>
    allowed.some((ext) => file.endsWith(ext)) && !/\.d\.[cm]?ts$/.test(file)

  // an explicit `files` root is a program root, not necessarily something to scan: a declaration file, such as the
  // output the first generation has yet to write, or a script when `allowJs` is off, is not a source
  const found = new Set<string>([...explicit].filter(isSource))
  const directories = new Set<string>()
  const entries = new Set<string>()
  const indexFiles = new Set<string>()
  const unlisted: string[] = []
  if (includes.length > 0) {
    // walk from the directories the patterns can reach: the bases, pruned by the excludes
    const bases = new Set(
      patterns.map((entry) => splitPattern(entry.pattern, entry.base, p).anchor)
    )
    for (const base of bases) {
      await walk(
        fs,
        base,
        isExcluded,
        (file) => {
          if (isSource(file) && includes.some((m) => m(file))) found.add(file)
        },
        (directory) => reachable.some((reach) => reach(directory)),
        warnings,
        directories,
        entries,
        indexFiles,
        unlisted,
        p
      )
    }
  }
  return {
    files: [...found].sort(),
    configFiles: [...configs].sort(),
    directories: [...directories].sort(),
    entries: [...entries].sort(),
    indexFiles: [...indexFiles].sort(),
    isExcluded,
    moduleResolution: {
      ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
      ...(config.paths ? { paths: config.paths } : {}),
    },
    warnings,
    unlisted: [...new Set(unlisted)].sort(),
  }
}

/** A path relative to the project, `/`-separated, for messages. */
export function displayPath(projectDir: string, file: string): string {
  const rel = relative(projectDir, file)
  return (rel.startsWith('..') ? file : rel).split(sep).join('/')
}

/** The nearest directory upwards from `startDir` that holds `supabase/config.toml`, or `undefined`. */
export async function findSupabaseConfigDir(
  fs: Pick<ProjectFs, 'readFile'>,
  startDir: string
): Promise<string | undefined> {
  for (let dir = startDir; ; dir = dirname(dir)) {
    try {
      await fs.readFile(join(dir, 'supabase', 'config.toml'))
      return dir
    } catch {
      // keep climbing
    }
    if (dirname(dir) === dir) return undefined
  }
}
