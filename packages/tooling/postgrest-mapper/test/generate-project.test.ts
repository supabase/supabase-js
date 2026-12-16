import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { resolveProjectFiles, stripJsonc, type ProjectFs } from '../src'
import { nodeProjectFs } from '../src/generate/project'

/** A file system of `files` (absolute path to text) with directories implied by the paths. */
function memoryFs(files: Record<string, string>): ProjectFs {
  return {
    async readFile(path) {
      const text = files[path]
      if (text === undefined) throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' })
      return text
    },
    async readdir(path) {
      const entries = new Map<string, boolean>()
      for (const file of Object.keys(files)) {
        const prefix = path.endsWith('/') ? path : path + '/'
        if (!file.startsWith(prefix)) continue
        const rest = file.slice(prefix.length)
        const [head, ...tail] = rest.split('/')
        entries.set(head!, tail.length > 0)
      }
      if (entries.size === 0) throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' })
      return [...entries].map(([name, isDirectory]) => ({ name, isDirectory }))
    },
  }
}

const DIR = '/work/app'
const at = (...parts: string[]) => join(DIR, ...parts)
const SOURCES = {
  [at('src/a.ts')]: '',
  [at('src/nested/b.tsx')]: '',
  [at('src/types.d.ts')]: '',
  [at('src/legacy.js')]: '',
  [at('src/skip/c.ts')]: '',
  [at('tools/d.ts')]: '',
  [at('dist/e.ts')]: '',
  [at('node_modules/pkg/index.ts')]: '',
}

const resolveWith = (tsconfig: string, scan?: string[], extra: Record<string, string> = {}) =>
  resolveProjectFiles(memoryFs({ ...SOURCES, ...extra, [at('tsconfig.json')]: tsconfig }), {
    configFileName: at('tsconfig.json'),
    projectDir: DIR,
    ...(scan ? { scan } : {}),
  })

describe('stripJsonc', () => {
  it('drops comments and trailing commas outside strings', () => {
    const text = `{
      // line
      "a": "x // not a comment", /* block */
      "b": [1, 2,],
    }`
    expect(JSON.parse(stripJsonc(text))).toEqual({ a: 'x // not a comment', b: [1, 2] })
  })
})

describe('resolveProjectFiles', () => {
  it('takes include minus exclude, never declarations, scripts or node_modules', async () => {
    const { files, warnings } = await resolveWith(
      `{ // comment\n "include": ["src", "tools"], "exclude": ["src/skip"], }`
    )
    expect(files).toEqual([at('src/a.ts'), at('src/nested/b.tsx'), at('tools/d.ts')])
    expect(warnings).toEqual([])
  })

  it('takes everything below the config without include or files, but outDir and node_modules', async () => {
    const { files } = await resolveWith(`{ "compilerOptions": { "outDir": "dist" } }`)
    expect(files).toEqual([
      at('src/a.ts'),
      at('src/nested/b.tsx'),
      at('src/skip/c.ts'),
      at('tools/d.ts'),
    ])
  })

  it('adds javascript files when the config allows them', async () => {
    const { files } = await resolveWith(
      `{ "compilerOptions": { "allowJs": true }, "include": ["src/*.*"] }`
    )
    expect(files).toEqual([at('src/a.ts'), at('src/legacy.js')])
  })

  it('lists files explicitly, with include on top', async () => {
    const { files } = await resolveWith(`{ "files": ["tools/d.ts"], "include": ["src/nested"] }`)
    expect(files).toEqual([at('src/nested/b.tsx'), at('tools/d.ts')])
  })

  it('follows a relative extends and lets the child override', async () => {
    const { files } = await resolveWith(
      `{ "extends": "./base.json", "include": ["tools"] }`,
      undefined,
      {
        [at('base.json')]: `{ "include": ["src"], "exclude": ["tools"] }`,
      }
    )
    // include of the child wins; the inherited exclude still applies
    expect(files).toEqual([])
  })

  it('replaces include and files with the scan globs, relative to the project directory', async () => {
    const { files } = await resolveWith(`{ "include": ["tools"] }`, [
      'src/**/*.ts',
      'src/legacy.js',
    ])
    expect(files).toEqual([at('src/a.ts'), at('src/legacy.js'), at('src/skip/c.ts')])
  })

  it('walks from the root of an absolute include, and applies an absolute exclude', async () => {
    const { files, warnings } = await resolveWith(
      `{ "include": ["/work/app/src/**/*.ts", "/work/app/tools"], "exclude": ["/work/app/src/skip"] }`
    )
    expect(files).toEqual([at('src/a.ts'), at('tools/d.ts')])
    expect(warnings).toEqual([])
  })

  it('walks from the filesystem root for an absolute pattern that starts with a wildcard', async () => {
    const { files } = await resolveWith(`{ "include": ["/**/nested/*.tsx"] }`, undefined, {
      '/elsewhere/nested/z.tsx': '',
    })
    expect(files).toEqual(['/elsewhere/nested/z.tsx', at('src/nested/b.tsx')])
  })

  it('reads a single-star glob as one directory level', async () => {
    const { files } = await resolveWith(`{}`, ['src/*.ts'])
    expect(files).toEqual([at('src/a.ts')])
  })

  it('expands brace alternatives in scan globs, not in tsconfig include', async () => {
    const extra = {
      [at('src/m.mts')]: '',
      [at('src/n.cts')]: '',
      [at('src/b/x.tsx')]: '',
      [at('src/c/y.ts')]: '',
    }
    const scanned = await resolveWith(`{}`, ['src/**/*.{ts,tsx,mts,cts}'], extra)
    expect(scanned.files).toEqual([
      at('src/a.ts'),
      at('src/b/x.tsx'),
      at('src/c/y.ts'),
      at('src/m.mts'),
      at('src/n.cts'),
      at('src/nested/b.tsx'),
      at('src/skip/c.ts'),
    ])
    const grouped = await resolveWith(`{}`, ['src/{b,c}/**/*.{ts,{tsx,js}}'], extra)
    expect(grouped.files).toEqual([at('src/b/x.tsx'), at('src/c/y.ts')])
    const included = await resolveWith(`{ "include": ["src/*.{ts,tsx}"] }`)
    expect(included.files).toEqual([])
  })

  it('warns about a scan glob with an unbalanced brace and ignores it', async () => {
    const { files, warnings } = await resolveWith(`{}`, ['src/*.{ts,tsx', 'tools/*.ts'])
    expect(files).toEqual([at('tools/d.ts')])
    expect(warnings).toEqual([`scan pattern 'src/*.{ts,tsx' has an unbalanced brace: ignored`])
  })

  it('warns about a config it cannot read and scans nothing from it', async () => {
    const result = await resolveProjectFiles(memoryFs(SOURCES), {
      configFileName: at('missing.json'),
      projectDir: DIR,
    })
    expect(result.warnings).toHaveLength(1)
    expect(dirname(at('missing.json'))).toBe(DIR)
  })

  it('lists the index files the traversal met and the exclude left in, which are never sources', async () => {
    const indexes = {
      [at('src/a.pgrst-index')]: '',
      [at('src/legacy.pgrst-index')]: '',
      [at('src/skip/b.pgrst-index')]: '',
      [at('legacy/c.pgrst-index')]: '',
      [at('other/d.pgrst-index')]: '',
      [at('node_modules/pkg/e.pgrst-index')]: '',
    }
    const { files, indexFiles } = await resolveWith(
      `{ "include": ["src", "legacy"], "exclude": ["src/legacy.pgrst-index", "src/skip", "legacy"] }`,
      undefined,
      indexes
    )
    expect(indexFiles).toEqual([at('src/a.pgrst-index')])
    expect(files.some((file) => file.endsWith('.pgrst-index'))).toBe(false)
  })

  it('excludes everything below an excluded path, even one named like a file', async () => {
    const { isExcluded } = await resolveWith(
      `{ "include": ["src"], "exclude": [".config", "src/skip"] }`
    )
    expect(isExcluded(at('.config'))).toBe(true)
    expect(isExcluded(at('.config/queries.pgrst-index'))).toBe(true)
    expect(isExcluded(at('src/skip/c.ts'))).toBe(true)
    expect(isExcluded(at('.configs/queries.pgrst-index'))).toBe(false)
    expect(isExcluded(at('src/a.ts'))).toBe(false)
  })

  describe('the configs it read', () => {
    it('is the config itself when it extends nothing', async () => {
      const { configFiles } = await resolveWith(`{ "include": ["src"] }`)
      expect(configFiles).toEqual([at('tsconfig.json')])
    })

    it('is the whole extends chain: relative, nested, an array and a package', async () => {
      const { configFiles, files } = await resolveWith(
        `{ "extends": ["./base.json", "@acme/tsconfig/lib.json", "@acme/preset"] }`,
        undefined,
        {
          [at('base.json')]: `{ "extends": "./configs/root" }`,
          [at('configs/root.json')]: `{ "include": ["../src"] }`,
          // found in the nearest node_modules upwards
          ['/work/node_modules/@acme/tsconfig/lib.json']: `{ "exclude": ["/work/app/src/skip"] }`,
          // a bare package name is its tsconfig.json
          [at('node_modules/@acme/preset/tsconfig.json')]:
            `{ "compilerOptions": { "allowJs": true } }`,
        }
      )
      expect(configFiles).toEqual(
        [
          at('tsconfig.json'),
          at('base.json'),
          at('configs/root.json'),
          '/work/node_modules/@acme/tsconfig/lib.json',
          at('node_modules/@acme/preset/tsconfig.json'),
        ].sort()
      )
      // the package configs apply: the inherited include, exclude and allowJs
      expect(files).toEqual([at('src/a.ts'), at('src/legacy.js'), at('src/nested/b.tsx')])
    })

    it('lists a parent that cannot be read, so creating it is noticed', async () => {
      const { configFiles, warnings } = await resolveWith(`{ "extends": "./later.json" }`)
      expect(configFiles).toEqual([at('later.json'), at('tsconfig.json')])
      expect(warnings).toHaveLength(1)
    })
  })
})

describe('resolveProjectFiles on a real project tree', () => {
  let dir: string
  const write = (name: string, text = ''): void => {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  const resolveTree = (configName = 'tsconfig.json') =>
    resolveProjectFiles(nodeProjectFs, {
      configFileName: join(dir, configName),
      projectDir: dir,
    })
  const rel = (files: string[]): string[] => files.map((f) => f.slice(dir.length + 1))

  beforeEach(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-tsconfig-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  describe('${configDir}', () => {
    it('stands for the directory of the config in include, exclude and files', async () => {
      write('src/a.ts')
      write('src/skip/b.ts')
      write('tools/c.ts')
      write(
        'tsconfig.json',
        JSON.stringify({
          files: ['${configDir}/tools/c.ts'],
          include: ['${configDir}/src/**/*.ts'],
          exclude: ['${configDir}/src/skip'],
        })
      )
      const { files, warnings } = await resolveTree()
      expect(rel(files)).toEqual(['src/a.ts', 'tools/c.ts'])
      expect(warnings).toEqual([])
    })

    it('stands for the directory of the config being loaded, not of the one that inherits it', async () => {
      write('app/src/a.ts')
      write('app/dist/gen.ts')
      write('shared/configs/src/wrong.ts')
      write(
        'shared/configs/base.json',
        JSON.stringify({
          include: ['${configDir}/src'],
          compilerOptions: { outDir: '${configDir}/dist' },
        })
      )
      write('app/tsconfig.json', JSON.stringify({ extends: '../shared/configs/base.json' }))
      const { files } = await resolveProjectFiles(nodeProjectFs, {
        configFileName: join(dir, 'app/tsconfig.json'),
        projectDir: join(dir, 'app'),
      })
      expect(rel(files)).toEqual(['app/src/a.ts'])
      // the inherited outDir is the leaf's too: a pattern reaching into it finds nothing
      write(
        'shared/configs/out.json',
        JSON.stringify({
          include: ['${configDir}'],
          compilerOptions: { outDir: '${configDir}/dist' },
        })
      )
      write('app/out.json', JSON.stringify({ extends: '../shared/configs/out.json' }))
      const out = await resolveProjectFiles(nodeProjectFs, {
        configFileName: join(dir, 'app/out.json'),
        projectDir: join(dir, 'app'),
      })
      expect(rel(out.files)).toEqual(['app/src/a.ts'])
    })
  })

  describe('a directory that cannot be listed', () => {
    const asRoot = process.getuid?.() === 0
    const unlistable = (name: string): void => {
      write(`${name}/hidden.ts`)
      chmodSync(join(dir, name), 0o000)
    }
    afterEach(() => {
      try {
        chmodSync(join(dir, 'src/private'), 0o755) // or the directory cannot be removed
      } catch {
        // never created
      }
    })
    const resolveWith = (tsconfig: object, scan?: string[]) => {
      write('tsconfig.json', JSON.stringify(tsconfig))
      return resolveProjectFiles(nodeProjectFs, {
        configFileName: join(dir, 'tsconfig.json'),
        projectDir: dir,
        ...(scan ? { scan } : {}),
      })
    }
    const it_ = asRoot ? it.skip : it

    it_('is reported when a pattern can reach files in it', async () => {
      write('src/app.ts')
      unlistable('src/private')
      for (const resolved of [
        await resolveWith({ include: ['src'] }),
        await resolveWith({ include: ['src/**/*.ts'] }),
        await resolveWith({ include: ['src/*/hidden.ts'] }),
        await resolveWith({}, ['src/**/*.ts']),
      ]) {
        expect(rel(resolved.unlisted)).toEqual(['src/private'])
      }
    })

    it_('is left alone when no pattern can reach below it', async () => {
      write('src/app.ts')
      write('src/other/o.ts')
      unlistable('src/private')
      for (const resolved of [
        await resolveWith({ include: ['src/app.ts'] }),
        await resolveWith({ include: ['src/*.ts'] }),
        await resolveWith({}, ['src/*.ts']),
        await resolveWith({ include: ['src/other'] }),
      ]) {
        expect(resolved.unlisted).toEqual([])
        expect(resolved.warnings).toEqual([])
      }
      expect(rel((await resolveWith({ include: ['src/app.ts'] })).files)).toEqual(['src/app.ts'])
    })
  })

  describe('extends', () => {
    it('resolves an ancestor reached through two branches the same way each time', async () => {
      write('src/a.ts')
      write('src/legacy.js')
      write('tests/t.ts')
      write('base.json', JSON.stringify({ include: ['src'], compilerOptions: { allowJs: true } }))
      write('strict.json', JSON.stringify({ extends: './base.json', include: ['tests'] }))
      write('tsconfig.json', JSON.stringify({ extends: ['./strict.json', './base.json'] }))
      const { files, warnings } = await resolveTree()
      // TypeScript: the later base.json wins, so `src` is included and JavaScript is allowed
      expect(rel(files)).toEqual(['src/a.ts', 'src/legacy.js'])
      expect(warnings).toEqual([])
    })

    it('keeps allowJs from an earlier parent when a later one says nothing about it', async () => {
      write('src/legacy.js')
      write('js.json', JSON.stringify({ compilerOptions: { allowJs: true }, include: ['src'] }))
      write('quiet.json', JSON.stringify({ compilerOptions: { strict: true } }))
      write('tsconfig.json', JSON.stringify({ extends: ['./js.json', './quiet.json'] }))
      expect(rel((await resolveTree()).files)).toEqual(['src/legacy.js'])
    })

    it('warns about a cycle and still resolves the rest', async () => {
      write('src/a.ts')
      write('a.json', JSON.stringify({ extends: './b.json', include: ['src'] }))
      write('b.json', JSON.stringify({ extends: './a.json' }))
      const { files, warnings } = await resolveTree('a.json')
      expect(rel(files)).toEqual(['src/a.ts'])
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toMatch(/cycle|circular/i)
    })
  })
})

describe('a project on Windows paths', () => {
  const ROOT = 'C:\\work\\app'
  const w = (...parts: string[]): string => win32.join(ROOT, ...parts)
  /** `memoryFs` for `\\`-separated keys */
  const windowsFs = (files: Record<string, string>): ProjectFs => {
    const posixFiles = Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k.replace(/\\/g, '/'), v])
    )
    const inner = memoryFs(posixFiles)
    const slash = (path: string): string => path.replace(/\\/g, '/')
    return {
      readFile: (path) => inner.readFile(slash(path)),
      readdir: (path) => inner.readdir(slash(path)),
    }
  }
  const resolveWindows = async (tsconfig: string, extra: Record<string, string> = {}) => {
    const files = {
      [w('src/a.ts')]: '',
      [w('src/nested/b.tsx')]: '',
      [w('src/types.d.ts')]: '',
      [w('src/skip/c.ts')]: '',
      [w('tools/d.ts')]: '',
      [w('dist/e.ts')]: '',
      [w('node_modules/pkg/index.ts')]: '',
      [w('tsconfig.json')]: tsconfig,
      ...extra,
    }
    return resolveProjectFiles(windowsFs(files), {
      configFileName: w('tsconfig.json'),
      projectDir: ROOT,
      path: win32,
    })
  }
  const relative = (files: string[]): string[] =>
    files.map((f) => win32.relative(ROOT, f).replace(/\\/g, '/'))

  it('matches include and exclude patterns against paths with a drive letter and backslashes', async () => {
    const { files, warnings } = await resolveWindows(
      JSON.stringify({
        include: ['src', 'tools/*.ts'],
        exclude: ['src/skip'],
        compilerOptions: { outDir: 'dist' },
      })
    )
    expect(warnings).toEqual([])
    expect(relative(files)).toEqual(['src/a.ts', 'src/nested/b.tsx', 'tools/d.ts'])
  })

  it('takes the default include, an absolute pattern and an inherited include relative to the config that wrote it', async () => {
    expect(relative((await resolveWindows('{}')).files)).toEqual([
      'dist/e.ts',
      'src/a.ts',
      'src/nested/b.tsx',
      'src/skip/c.ts',
      'tools/d.ts',
    ])
    expect(
      relative(
        (await resolveWindows(JSON.stringify({ include: [`C:/work/app/src/**/*.ts`] }))).files
      )
    ).toEqual(['src/a.ts', 'src/skip/c.ts'])
    const inherited = await resolveWindows(JSON.stringify({ extends: './configs/base.json' }), {
      [w('configs/base.json')]: JSON.stringify({
        include: ['../tools'],
        exclude: ['../tools/x.ts'],
      }),
      [w('tools/x.ts')]: '',
    })
    expect(relative(inherited.files)).toEqual(['tools/d.ts'])
  })

  it('does not take a file of another drive, nor one outside the pattern', async () => {
    const { files } = await resolveWindows(JSON.stringify({ include: ['src/nested'] }), {
      [win32.join('D:\\work\\app', 'src/nested/z.ts')]: '',
    })
    expect(relative(files)).toEqual(['src/nested/b.tsx'])
  })
})
