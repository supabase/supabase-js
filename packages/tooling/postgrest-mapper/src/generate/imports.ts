import { fileCandidates, type ModuleGraph } from '../modules'
import { NODE_PATH, type ModuleResolution, type ProjectFs, type ProjectPath } from './project'

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/
const DECLARATION = /\.d\.([cm]?)ts$/
const SOURCE_FOR_DECLARATION: Record<string, string[]> = {
  '': ['.ts', '.tsx'],
  m: ['.mts'],
  c: ['.cts'],
}

/** What an `exports` / `imports` condition set takes: the conditions of a TypeScript import, in no order (the package orders them). */
const CONDITIONS = new Set(['types', 'import', 'require', 'node', 'default'])

type Json = unknown
const isRecord = (v: Json): v is Record<string, Json> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

// ---------------------------------------------------------------------------------------------------------------
// package.json `exports` / `imports` (Node's PACKAGE_EXPORTS_RESOLVE / PACKAGE_IMPORTS_RESOLVE, for the conditions above)
// ---------------------------------------------------------------------------------------------------------------

/** The target a (possibly nested, conditional) `exports` value names for `subpath`'s pattern match `star`, or `undefined`. */
function targetOf(value: Json, star: string | undefined): string | undefined {
  if (typeof value === 'string') return star === undefined ? value : value.replaceAll('*', star)
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = targetOf(item, star)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (isRecord(value)) {
    for (const [condition, inner] of Object.entries(value)) {
      if (!CONDITIONS.has(condition)) continue
      const found = targetOf(inner, star)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** The entry of a subpath map (`"./a"`, `"./features/*"`) that `subpath` selects, with what its `*` stands for. */
function matchSubpath(map: Record<string, Json>, subpath: string): string | undefined {
  if (subpath in map && !subpath.includes('*')) return targetOf(map[subpath], undefined)
  let best: { key: string; star: string } | undefined
  for (const key of Object.keys(map)) {
    const at = key.indexOf('*')
    if (at < 0) continue
    const head = key.slice(0, at)
    const tail = key.slice(at + 1)
    if (
      subpath.startsWith(head) &&
      subpath.length >= key.length &&
      subpath.endsWith(tail) &&
      (!best || head.length > best.key.indexOf('*'))
    ) {
      best = { key, star: subpath.slice(head.length, subpath.length - tail.length) }
    }
  }
  return best ? targetOf(map[best.key], best.star) : undefined
}

/** `exports` of a package for `.` or `./sub`. */
function resolveExports(exportsField: Json, subpath: string): string | undefined {
  const isMap = isRecord(exportsField) && Object.keys(exportsField).some((k) => k.startsWith('.'))
  if (!isMap) return subpath === '.' ? targetOf(exportsField, undefined) : undefined
  return matchSubpath(exportsField as Record<string, Json>, subpath)
}

// ---------------------------------------------------------------------------------------------------------------
// the loader
// ---------------------------------------------------------------------------------------------------------------

export interface LoadedModules {
  /** Absolute paths of the files the loader read besides the scanned sources: what a scan result depends on as well */
  modules: string[]
  /** The package.json files that decided a resolution */
  packageFiles: string[]
}

/**
 * Makes every import the scanned files make resolvable: each static specifier of a file (and of the files it leads
 * to) is resolved the way TypeScript would resolve it (relative path, `paths`, `baseUrl`, `node_modules` through
 * `exports` / `main`, `#imports`), and what it names is read into `graph` when it is project source. A dependency (a
 * file whose real path is below `node_modules`), a declaration file with no source beside it and a file that is not
 * a script are not read: their specifiers stay unresolved, and the scanner reports a use that needs one.
 * No type checker: the target is the first file that exists, from the extensions and `index` files TypeScript tries.
 */
export async function loadModules(
  fs: ProjectFs,
  graph: ModuleGraph,
  resolution: ModuleResolution,
  p: ProjectPath = NODE_PATH
): Promise<LoadedModules> {
  const scanned = new Set(graph.fileNames())
  const packageFiles = new Set<string>()
  /** `undefined`: absent or unreadable */
  const texts = new Map<string, Promise<string | undefined>>()
  const read = (path: string): Promise<string | undefined> => {
    let text = texts.get(path)
    if (!text) {
      text = fs.readFile(path).then(
        (t) => t,
        () => undefined
      )
      texts.set(path, text)
    }
    return text
  }
  const packageJson = async (dir: string): Promise<Record<string, Json> | undefined> => {
    const path = p.join(dir, 'package.json')
    const text = await read(path)
    if (text === undefined) return undefined
    packageFiles.add(path)
    try {
      const parsed = JSON.parse(text) as Json
      return isRecord(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }

  /** The first file among the candidates a path stands for that exists and is project source. */
  const firstSource = async (path: string): Promise<string | undefined> => {
    const names = DECLARATION.test(path)
      ? SOURCE_FOR_DECLARATION[DECLARATION.exec(path)![1]!]!.map((e) =>
          path.replace(DECLARATION, e)
        )
      : fileCandidates(path, p.join)
    for (const name of names) {
      if (!SCRIPT.test(name) || DECLARATION.test(name)) continue
      if ((await read(name)) === undefined) continue
      const real = fs.realpath ? await fs.realpath(name).catch(() => name) : name
      if (real.split(p.sep).includes('node_modules')) return undefined
      return real
    }
    return undefined
  }

  const inPackage = async (dir: string, subpath: string): Promise<string | undefined> => {
    const manifest = await packageJson(dir)
    if (!manifest) return undefined
    if (manifest.exports !== undefined) {
      const target = resolveExports(manifest.exports, subpath)
      return target === undefined ? undefined : firstSource(p.resolve(dir, target))
    }
    if (subpath !== '.') return firstSource(p.resolve(dir, subpath))
    for (const field of ['types', 'typings', 'main']) {
      const entry = manifest[field]
      if (typeof entry !== 'string') continue
      const found = await firstSource(p.resolve(dir, entry))
      if (found) return found
    }
    return firstSource(p.join(dir, 'index'))
  }

  const fromNodeModules = async (from: string, specifier: string): Promise<string | undefined> => {
    const parts = specifier.split('/')
    const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
    const rest = specifier.slice(name.length)
    for (let dir = p.dirname(from); ; dir = p.dirname(dir)) {
      const found = await inPackage(
        p.join(dir, 'node_modules', name),
        rest === '' ? '.' : `.${rest}`
      )
      if (found) return found
      if (p.dirname(dir) === dir) return undefined
    }
  }

  const fromImports = async (from: string, specifier: string): Promise<string | undefined> => {
    for (let dir = p.dirname(from); ; dir = p.dirname(dir)) {
      const manifest = await packageJson(dir)
      if (manifest) {
        const map = manifest.imports
        const target = isRecord(map) ? matchSubpath(map, specifier) : undefined
        if (target === undefined) return undefined
        return target.startsWith('.')
          ? firstSource(p.resolve(dir, target))
          : fromNodeModules(p.join(dir, '-'), target)
      }
      if (p.dirname(dir) === dir) return undefined
    }
  }

  const fromPaths = async (specifier: string): Promise<string | undefined> => {
    const { paths, baseUrl } = resolution
    if (paths) {
      const base = baseUrl ?? paths.base
      let best: { targets: string[]; star: string | undefined; length: number } | undefined
      for (const [pattern, targets] of Object.entries(paths.patterns)) {
        const at = pattern.indexOf('*')
        if (at < 0) {
          if (pattern === specifier) best = { targets, star: undefined, length: Infinity }
          continue
        }
        const head = pattern.slice(0, at)
        const tail = pattern.slice(at + 1)
        if (
          specifier.length >= pattern.length - 1 &&
          specifier.startsWith(head) &&
          specifier.endsWith(tail) &&
          (!best || head.length > best.length)
        ) {
          best = {
            targets,
            star: specifier.slice(head.length, specifier.length - tail.length),
            length: head.length,
          }
        }
      }
      for (const target of best?.targets ?? []) {
        const found = await firstSource(
          p.resolve(base, best!.star === undefined ? target : target.replaceAll('*', best!.star))
        )
        if (found) return found
      }
    }
    return baseUrl === undefined ? undefined : firstSource(p.resolve(baseUrl, specifier))
  }

  const resolve = async (from: string, specifier: string): Promise<string | undefined> => {
    if (specifier.startsWith('.') || p.isAbsolute(specifier)) {
      return firstSource(p.resolve(p.dirname(from), specifier))
    }
    if (specifier.startsWith('#')) return fromImports(from, specifier)
    return (await fromPaths(specifier)) ?? (await fromNodeModules(from, specifier))
  }

  const visited = new Set<string>(scanned)
  let queue = [...scanned].sort()
  while (queue.length > 0) {
    const next: string[] = []
    const settled = await Promise.all(
      queue.map(async (from) => {
        const targets: [string, string | undefined][] = []
        for (const specifier of graph.specifiers(from)) {
          targets.push([specifier, await resolve(from, specifier)])
        }
        return { from, targets }
      })
    )
    for (const { from, targets } of settled) {
      for (const [specifier, target] of targets) {
        graph.setResolution(from, specifier, target)
        if (target === undefined || visited.has(target)) continue
        const text = await read(target)
        if (text === undefined) continue
        visited.add(target)
        graph.add(target, text)
        next.push(target)
      }
    }
    queue = next.sort()
  }
  return {
    modules: [...visited].filter((file) => !scanned.has(file)).sort(),
    packageFiles: [...packageFiles].sort(),
  }
}
