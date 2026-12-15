import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { dirname, join, resolve } from 'node:path'
import {
  generate,
  init,
  runCli,
  write,
  writeSnapshot,
  type AcquiredSchema,
  type ExecFn,
  type OperationDeps,
} from '../src'
import { nodeProjectFs, resolveProjectFiles } from '../src/generate'
import { entryCovers } from '../src/operations'
import { acquireFromStack, plannerWasmPath, stackExec } from './support/acquired'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-init-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const put = (name: string, text: string): void => {
  mkdirSync(dirname(join(dir, name)), { recursive: true })
  writeFileSync(join(dir, name), text)
}
const read = (name: string): string => readFileSync(join(dir, name), 'utf8')

const wasm = plannerWasmPath()
const deps = (extra: OperationDeps = {}): OperationDeps => ({
  cwd: dir,
  env: { ...process.env },
  ...(wasm ? { wasmPath: wasm } : {}),
  ...extra,
})

/** The `typescript` package a project resolves, as the package manager installs it */
const installTypescript = (version: string, at = ''): void =>
  put(
    join(at, 'node_modules', 'typescript', 'package.json'),
    JSON.stringify({ name: 'typescript', version })
  )

/** Only the config edits: the tests of those do not need a schema, a generated file or a package.json */
const BARE = { snapshot: false, generate: false, scripts: false }

const SOURCE =
  "declare const supabase: any\nexport const q = supabase.from('users').select('username')\n"

describe('init sets a fresh project up so that generate succeeds', () => {
  it('writes the entry, with a snapshot source when there is no supabase/config.toml, and the generated file is the producer', async () => {
    put(
      'tsconfig.json',
      '{\n  // my project\n  "compilerOptions": { "strict": true },\n  "include": ["src"]\n}\n'
    )
    put('src/app.ts', SOURCE)

    const result = await init(deps(), { out: 'src/supabase.types.d.ts' })
    expect(result).toMatchObject({
      configFileName: join(dir, 'tsconfig.json'),
      out: join(dir, 'src', 'supabase.types.d.ts'),
      index: join(dir, 'src', 'supabase.pgrst-index'),
      schemaSource: 'snapshot',
    })
    // generated-file mode: the index file is only for the content mapper, so none is created
    expect(result.changes.map((c) => [c.file, c.action])).toEqual([
      [join(dir, 'tsconfig.json'), 'edited'],
    ])
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
    expect(read('tsconfig.json')).toContain('// my project')
    const tsconfig = JSON.parse(read('tsconfig.json').replace(/\/\/.*\n/g, ''))
    expect(tsconfig.contentMappers).toEqual([
      {
        package: '@supabase/postgrest-mapper',
        extensions: ['.pgrst-index'],
        options: {
          postgrest: expect.stringMatching(/^\d+\.\d+$/),
          schema: { source: 'snapshot', path: 'supabase/postgrest-schema.json' },
        },
      },
    ])

    // the snapshot is what the user produces next; then generate works on the project init left
    await writeSnapshot(join(dir, 'supabase', 'postgrest-schema.json'), acquired)
    const generated = await generate(deps())
    expect(generated.diagnostics).toEqual([])
    expect(generated.ok).toBe(true)
    const written = await write(deps(), { out: 'src/supabase.types.d.ts' })
    expect(written.changed).toBe(true)
    expect(read('src/supabase.types.d.ts')).toContain('r|public|users|username')
  }, 120_000)

  it('names the supabase-local source when it finds a supabase/config.toml, and generate reads the stack', async () => {
    put('supabase/config.toml', 'project_id = "test"\n')
    put('tsconfig.json', '{ "include": ["src"] }')
    put('src/app.ts', SOURCE)

    const result = await init(deps(), BARE)
    expect(result.schemaSource).toBe('supabase-local')
    expect(JSON.parse(read('tsconfig.json')).contentMappers[0].options.schema).toEqual({
      source: 'supabase-local',
    })

    const generated = await generate(deps({ schema: { exec: stackExec } }))
    expect(generated.diagnostics).toEqual([])
    expect(generated.text).toContain('r|public|users|username')
  }, 180_000)

  it('is idempotent: a project that is set up gets no change, and the index file is not overwritten', async () => {
    installTypescript('7.1.0')
    put('tsconfig.json', '{ "include": ["src"] }')
    const first = await init(deps(), BARE)
    expect(first.changes.map((c) => c.file)).toContain(join(dir, 'src', 'supabase.pgrst-index'))
    expect(read('src/supabase.pgrst-index')).toMatch(/^\/\/ postgrest-mapper index file/)
    const tsconfig = read('tsconfig.json')
    put('src/supabase.pgrst-index', '// edited by the user\n')

    const second = await init(deps(), BARE)
    expect(second.changes).toEqual([])
    expect(second.schemaSource).toBeUndefined()
    expect(read('tsconfig.json')).toBe(tsconfig)
    expect(read('src/supabase.pgrst-index')).toBe('// edited by the user\n')
  }, 60_000)

  describe('adds a file to include unless a pattern of include matches it as TypeScript does', () => {
    const OUT = 'src/supabase.types.d.ts'
    const INDEX = 'src/supabase.pgrst-index'
    /** The producer's file is the only one added: the declaration file, or on TypeScript 7.1 the index file */
    const included = async (include: string[], mode: 'generated-file' | 'content-mapper') => {
      if (mode === 'content-mapper') installTypescript('7.1.0')
      put('tsconfig.json', JSON.stringify({ include }))
      await init(deps(), BARE)
      return JSON.parse(read('tsconfig.json')).include
    }

    it.each([
      // [pattern, covers the index file, covers the declaration file]; the index extension is not .ts
      ['src/**/*.ts', false, true],
      ['src/**/*.tsx', false, false],
      ['src/*.d.ts', false, true],
      ['src/sub/**/*.ts', false, false],
      ['lib/**/*', false, false],
      // TypeScript takes nothing from a trailing `**`
      ['src/**', false, false],
    ] as const)('%s', async (pattern, coversIndex, coversOut) => {
      expect(await included([pattern], 'generated-file')).toEqual(
        coversOut ? [pattern] : [pattern, OUT]
      )
      rmSync(join(dir, 'tsconfig.json'))
      expect(await included([pattern], 'content-mapper')).toEqual(
        coversIndex ? [pattern] : [pattern, INDEX]
      )
    })

    it.each([
      ['src/**/*'],
      ['src/*'],
      ['./src/'],
      ['**/*'],
      ['src/supabase.*'],
      ['src/**/supabase.*'],
    ])('%s covers both files', async (pattern) => {
      expect(await included([pattern], 'generated-file')).toEqual([pattern])
      expect(await included([pattern], 'content-mapper')).toEqual([pattern])
    })

    it('reads a pattern that covers one file and not the other, per file', async () => {
      expect(await included(['src/**/*.d.ts', 'src/*.pgrst-index'], 'generated-file')).toEqual([
        'src/**/*.d.ts',
        'src/*.pgrst-index',
      ])
      expect(await included(['src/**/*.d.ts', 'src/*.pgrst-index'], 'content-mapper')).toEqual([
        'src/**/*.d.ts',
        'src/*.pgrst-index',
      ])
    })
  })

  it('agrees with the files TypeScript itself takes for an include entry', () => {
    const files = [
      'src/a.ts',
      'src/a.tsx',
      'src/supabase.pgrst-index',
      'src/supabase.types.d.ts',
      'src/sub/b.ts',
      'src/sub/supabase.pgrst-index',
      'src/.hidden/c.ts',
      'src/app.min.js',
      'node_modules/x/n.ts',
      'lib/l.ts',
      'lib/supabase.pgrst-index',
    ]
    for (const file of files) put(file, '\n')
    const entries = [
      'src',
      './src/',
      'src/sub',
      'src/**',
      'src/**/*',
      'src/*',
      'src/**/*.ts',
      'src/**/*.tsx',
      'src/*.d.ts',
      'src/**/*.d.ts',
      'src/supabase.*',
      'src/**/supabase.*',
      'src/?.ts',
      'src/sub/**/*.ts',
      'lib/**/*',
      '**/*',
      '**/*.ts',
      '**/*.pgrst-index',
      'src/supabase.types.d.ts',
      'src/supabase.pgrst-index',
      '../project/src/*.ts',
    ]
    const extensions = ['.ts', '.tsx', '.d.ts', '.pgrst-index']
    const disagreements: string[] = []
    for (const entry of entries) {
      const taken = new Set(
        ts.sys
          .readDirectory(dir, extensions, undefined, [entry])
          .map((f) => f.slice(dir.length + 1))
      )
      for (const file of files) {
        if (entryCovers(entry, file, dir) !== taken.has(file)) {
          disagreements.push(`${entry} ${file}: TypeScript ${taken.has(file) ? 'takes' : 'skips'}`)
        }
      }
    }
    expect(disagreements).toEqual([])
  })

  describe('respects the include an extends chain provides', () => {
    const run = async (): Promise<string[]> => {
      await init(deps(), { out: 'src/supabase.types.d.ts', ...BARE })
      return JSON.parse(read('tsconfig.json')).include
    }
    const projectFiles = async (): Promise<string[]> =>
      (
        await resolveProjectFiles(nodeProjectFs, {
          projectDir: dir,
          configFileName: join(dir, 'tsconfig.json'),
        })
      ).files

    it('carries the inherited include over to the local tsconfig, so the project keeps its files and the new ones are listed', async () => {
      put('base.json', '{ "include": ["app"] }')
      put('tsconfig.json', '{ "extends": "./base.json" }')
      put('app/main.ts', SOURCE)
      put('src/supabase.types.d.ts', 'export {}\n')

      expect(await run()).toEqual(['app', 'src/supabase.types.d.ts'])
      // a `.d.ts` is never scanned: the resolved program keeps the inherited `app` and no more
      expect(await projectFiles()).toEqual([join(dir, 'app', 'main.ts')])
    }, 60_000)

    it('rebases the inherited entries from the directory of the config that wrote them', async () => {
      put('configs/base.json', '{ "include": ["../app"] }')
      put('tsconfig.json', '{ "extends": "./configs/base.json" }')
      put('app/main.ts', SOURCE)

      expect(await run()).toEqual(['app', 'src/supabase.types.d.ts'])
    }, 60_000)

    it('carries every inherited entry over, even one a glob next to it names but does not take the files of', async () => {
      // `*` takes the files at the top only: `app` is what takes `app/main.ts`
      put('base.json', '{ "include": ["*", "app"] }')
      put('tsconfig.json', '{ "extends": "./base.json" }')
      put('next.config.ts', SOURCE)
      put('app/main.ts', SOURCE)

      expect(await run()).toEqual(['*', 'app', 'src/supabase.types.d.ts'])
      expect((await projectFiles()).sort()).toEqual(
        [join(dir, 'app', 'main.ts'), join(dir, 'next.config.ts')].sort()
      )
    }, 60_000)

    it('writes nothing when the inherited include already covers the new files', async () => {
      put('base.json', '{ "include": ["src"] }')
      put('tsconfig.json', '{ "extends": "./base.json" }')

      const result = await init(deps(), { out: 'src/supabase.types.d.ts', ...BARE })
      expect(JSON.parse(read('tsconfig.json'))).not.toHaveProperty('include')
      expect(result.changes.map((c) => c.message)).toEqual([
        'added the .pgrst-index entry to contentMappers',
      ])
    }, 60_000)
  })

  it('does not start the planner when the tsconfig already has the entry', async () => {
    put(
      'tsconfig.json',
      JSON.stringify({
        include: ['src'],
        contentMappers: [
          { package: '@supabase/postgrest-mapper', extensions: ['.pgrst-index'], options: {} },
        ],
      })
    )
    const result = await init(
      deps({
        createHost: () => {
          throw new Error('the planner must not start')
        },
      }),
      BARE
    )
    expect(result.changes).toEqual([])
  })

  it('reports an unreadable tsconfig as an OperationError, and the CLI prints it', async () => {
    await expect(init(deps(), { project: 'missing.json' })).rejects.toMatchObject({
      code: 'config-unreadable',
    })
    let stderr = ''
    const code = await runCli(['init', '--project', 'missing.json'], {
      stdout: { write: () => undefined },
      stderr: { write: (chunk) => (stderr += chunk) },
      cwd: dir,
      env: {},
    })
    expect(code).toBe(1)
    expect(stderr).toContain('cannot read missing.json')
  })
})

describe('init leaves a working setup in one command', () => {
  const SCRIPT_NAMES = ['postgrest:watch', 'postgrest:check', 'postgrest:snapshot']
  const downExec: ExecFn = async () => {
    throw new Error('the stack is down')
  }
  const scriptsOf = (name = 'package.json'): Record<string, string> =>
    JSON.parse(read(name)).scripts
  /** The CLI arguments of a script (`postgrest-mapper <args>`), run against the project like a package script would */
  const runScript = async (
    script: string,
    extra: Partial<Parameters<typeof runCli>[1]> = {}
  ): Promise<{ code: number; stdout: string; stderr: string }> => {
    const [bin, ...args] = script.split(' ')
    expect(bin).toBe('postgrest-mapper')
    let stdout = ''
    let stderr = ''
    const code = await runCli(args, {
      stdout: { write: (chunk) => (stdout += chunk) },
      stderr: { write: (chunk) => (stderr += chunk) },
      cwd: dir,
      env: { ...process.env },
      ...(wasm ? { deps: { wasmPath: wasm } } : {}),
      ...extra,
    })
    return { code, stdout, stderr }
  }

  it('without a supabase/config.toml: snapshot source, no snapshot attempt, generated file, watch and check scripts', async () => {
    put('tsconfig.json', '{ "include": ["src"] }')
    put(
      'package.json',
      '{\n    "name": "app",\n    "scripts": {\n        "test": "jest"\n    }\n}\n'
    )
    put('src/app.ts', SOURCE)
    await writeSnapshot(join(dir, 'supabase', 'postgrest-schema.json'), acquired)

    const result = await init(
      deps({
        schema: {
          exec: () => {
            throw new Error('no snapshot may be taken')
          },
        },
      })
    )
    expect(result.schemaSource).toBe('snapshot')
    expect(result.snapshot).toBeUndefined()
    expect(result.generate).toEqual({ status: 'written' })
    expect(read('src/supabase.types.d.ts')).toContain('r|public|users|username')
    expect(result.scripts).toEqual({
      added: ['postgrest:watch', 'postgrest:check'],
      existing: [],
      packageJson: join(dir, 'package.json'),
      installed: false,
    })
    // inserted in the style of the file: four spaces, the existing script untouched
    expect(read('package.json')).toBe(
      '{\n    "name": "app",\n    "scripts": {\n        "test": "jest",\n' +
        '        "postgrest:watch": "postgrest-mapper generate --out src/supabase.types.d.ts --watch",\n' +
        '        "postgrest:check": "postgrest-mapper generate --out src/supabase.types.d.ts --check"\n    }\n}\n'
    )
    expect(result.changes.map((c) => [c.file, c.action])).toEqual([
      [join(dir, 'tsconfig.json'), 'edited'],
      [join(dir, 'src', 'supabase.types.d.ts'), 'created'],
      [join(dir, 'package.json'), 'edited'],
    ])
    // the scripts work as written
    expect(await runScript(scriptsOf()['postgrest:check']!)).toMatchObject({
      code: 0,
      stdout: 'src/supabase.types.d.ts is up to date\n',
    })
  }, 120_000)

  it('without a snapshot file and a stack, generate is skipped with its reason and init still succeeds', async () => {
    put('tsconfig.json', '{ "include": ["src"] }')
    put('src/app.ts', SOURCE)
    const result = await init(deps())
    expect(result.generate).toMatchObject({ status: 'skipped', reason: expect.any(String) })
    expect(result.generate?.reason).toBeTruthy()
    // no package.json at or above the project: no scripts, and the note says so
    expect(result.scripts).toMatchObject({ added: [], existing: [] })
    expect(result.scripts?.packageJson).toBeUndefined()
    expect(result.scripts?.reason).toMatch(/package\.json/)
    expect(result.changes.map((c) => c.file)).toEqual([join(dir, 'tsconfig.json')])
  }, 120_000)

  it('with a supabase/config.toml but no running stack: the source stays supabase-local, the snapshot and generate are skipped', async () => {
    put('supabase/config.toml', 'project_id = "not-running"\n')
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{ "name": "app" }\n')
    put('src/app.ts', SOURCE)

    const result = await init(deps({ schema: { exec: downExec } }))
    expect(result.schemaSource).toBe('supabase-local')
    expect(result.snapshot).toMatchObject({
      file: join(dir, 'supabase', 'postgrest-schema.json'),
      status: 'skipped',
      reason: expect.stringContaining('the stack is down'),
    })
    expect(result.generate).toMatchObject({ status: 'skipped' })
    expect(JSON.parse(read('tsconfig.json')).contentMappers[0].options.schema).toEqual({
      source: 'supabase-local',
    })
    expect(() => read('supabase/postgrest-schema.json')).toThrow()
    // the scripts are there for when the stack is up
    expect(result.scripts?.added).toEqual(SCRIPT_NAMES)
    expect(scriptsOf()).toEqual({
      'postgrest:watch': 'postgrest-mapper generate --out src/supabase.types.d.ts --watch',
      'postgrest:check':
        'postgrest-mapper generate --out src/supabase.types.d.ts --check --snapshot supabase/postgrest-schema.json',
      'postgrest:snapshot': 'postgrest-mapper snapshot --out supabase/postgrest-schema.json',
    })
  }, 120_000)

  it('against the running stack: writes the snapshot, keeps the live source, generates, and the CI script passes from the snapshot alone', async () => {
    put('supabase/config.toml', 'project_id = "test"\n')
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{\n  "name": "app"\n}\n')
    put('src/app.ts', SOURCE)

    const result = await init(deps({ schema: { exec: stackExec } }))
    expect(result.schemaSource).toBe('supabase-local')
    expect(result.snapshot).toEqual({
      file: join(dir, 'supabase', 'postgrest-schema.json'),
      status: 'written',
    })
    expect(JSON.parse(read('supabase/postgrest-schema.json')).dump).toBeDefined()
    expect(JSON.parse(read('tsconfig.json')).contentMappers[0].options.schema).toEqual({
      source: 'supabase-local',
    })
    expect(result.generate).toEqual({ status: 'written' })
    expect(read('src/supabase.types.d.ts')).toContain('r|public|users|username')
    expect(result.scripts?.added).toEqual(SCRIPT_NAMES)
    expect(result.changes.map((c) => c.file)).toContain(
      join(dir, 'supabase', 'postgrest-schema.json')
    )

    // CI: no stack, no exec: the check reads the committed snapshot
    const scripts = scriptsOf()
    const check = await runScript(scripts['postgrest:check']!, {
      deps: { ...(wasm ? { wasmPath: wasm } : {}), schema: { exec: downExec } },
    })
    expect(check).toMatchObject({ code: 0, stdout: 'src/supabase.types.d.ts is up to date\n' })
    // dev: the snapshot script reads the stack and finds it unchanged
    expect(
      await runScript(scripts['postgrest:snapshot']!, { deps: { schema: { exec: stackExec } } })
    ).toMatchObject({ code: 0, stdout: 'supabase/postgrest-schema.json is up to date\n' })
  }, 240_000)

  it('names the project and the workdir in the scripts when the tsconfig and the config.toml are elsewhere', async () => {
    put('supabase/config.toml', 'project_id = "not-running"\n')
    put('web/package.json', '{ "name": "web" }\n')
    put('web/tsconfig.app.json', '{ "include": ["src"] }')
    put('web/src/app.ts', SOURCE)

    const result = await init(deps({ schema: { exec: downExec } }), {
      project: 'web/tsconfig.app.json',
    })
    expect(result.scripts?.packageJson).toBe(join(dir, 'web', 'package.json'))
    expect(scriptsOf('web/package.json')).toEqual({
      'postgrest:watch':
        'postgrest-mapper generate --project tsconfig.app.json --out src/supabase.types.d.ts --watch',
      'postgrest:check':
        'postgrest-mapper generate --project tsconfig.app.json --out src/supabase.types.d.ts --check --snapshot supabase/postgrest-schema.json',
      'postgrest:snapshot':
        'postgrest-mapper snapshot --out supabase/postgrest-schema.json --workdir ..',
    })
  }, 120_000)

  it('never rewrites a script that exists, and a second run changes nothing', async () => {
    put('tsconfig.json', '{ "include": ["src"] }')
    put(
      'package.json',
      '{\n  "scripts": {\n    "postgrest:watch": "my-own-watch",\n    "build": "tsc"\n  },\n  "devDependencies": { "@supabase/postgrest-mapper": "^1.0.0" }\n}\n'
    )
    put('src/app.ts', SOURCE)
    await writeSnapshot(join(dir, 'supabase', 'postgrest-schema.json'), acquired)

    const first = await init(deps())
    expect(first.scripts).toMatchObject({
      added: ['postgrest:check'],
      existing: ['postgrest:watch'],
      installed: true,
    })
    expect(scriptsOf()['postgrest:watch']).toBe('my-own-watch')
    expect(scriptsOf()['build']).toBe('tsc')

    const before = [read('tsconfig.json'), read('package.json'), read('src/supabase.types.d.ts')]
    const second = await init(deps())
    expect(second.changes).toEqual([])
    expect(second.generate).toEqual({ status: 'unchanged' })
    expect(second.scripts).toMatchObject({
      added: [],
      existing: ['postgrest:watch', 'postgrest:check'],
    })
    expect([read('tsconfig.json'), read('package.json'), read('src/supabase.types.d.ts')]).toEqual(
      before
    )
  }, 120_000)

  it('creates the scripts object when package.json has none', async () => {
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{\n\t"name": "app"\n}\n')
    await init(deps(), { generate: false })
    expect(read('package.json')).toBe(
      '{\n\t"name": "app",\n\t"scripts": {\n\t\t"postgrest:watch": "postgrest-mapper generate --out src/supabase.types.d.ts --watch",\n' +
        '\t\t"postgrest:check": "postgrest-mapper generate --out src/supabase.types.d.ts --check"\n\t}\n}\n'
    )
  }, 60_000)

  describe('each step has a switch', () => {
    const setUp = async (): Promise<void> => {
      put('supabase/config.toml', 'project_id = "test"\n')
      put('tsconfig.json', '{ "include": ["src"] }')
      put('package.json', '{ "name": "app" }\n')
      put('src/app.ts', SOURCE)
    }
    const stack = { schema: { exec: stackExec } }

    it('snapshot: false takes no snapshot', async () => {
      await setUp()
      const result = await init(deps(stack), { snapshot: false })
      expect(result.snapshot).toBeUndefined()
      expect(() => read('supabase/postgrest-schema.json')).toThrow()
      expect(result.generate).toEqual({ status: 'written' }) // the live source still serves generate
      expect(result.scripts?.added).toEqual(SCRIPT_NAMES)
    }, 240_000)

    it('generate: false writes no declaration file', async () => {
      await setUp()
      const result = await init(deps(stack), { generate: false })
      expect(result.generate).toBeUndefined()
      expect(() => read('src/supabase.types.d.ts')).toThrow()
      expect(result.snapshot?.status).toBe('written')
    }, 240_000)

    it('scripts: false leaves package.json alone', async () => {
      await setUp()
      const result = await init(deps(stack), { scripts: false })
      expect(result.scripts).toBeUndefined()
      expect(read('package.json')).toBe('{ "name": "app" }\n')
      expect(result.snapshot?.status).toBe('written')
      expect(result.generate?.status).toBe('written')
    }, 240_000)
  })

  it('the CLI prints what it skipped and the next steps, and takes --skip-snapshot, --skip-generate and --skip-scripts', async () => {
    put('supabase/config.toml', 'project_id = "not-running"\n')
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{ "name": "app" }\n')
    put('src/app.ts', SOURCE)
    const cli = async (
      args: string[]
    ): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = ''
      let stderr = ''
      const code = await runCli(['init', ...args], {
        stdout: { write: (chunk) => (stdout += chunk) },
        stderr: { write: (chunk) => (stderr += chunk) },
        cwd: dir,
        env: { ...process.env },
        deps: { ...(wasm ? { wasmPath: wasm } : {}), schema: { exec: downExec } },
      })
      return { code, stdout, stderr }
    }

    const full = await cli([])
    expect(full.code).toBe(0)
    expect(full.stdout).toContain('supabase/postgrest-schema.json: snapshot skipped')
    expect(full.stdout).toContain('the stack is down')
    expect(full.stdout).toContain('src/supabase.types.d.ts: generate skipped')
    // nothing was generated: the file the line names is not there to supply anything yet
    expect(full.stdout).toContain(
      'src/supabase.types.d.ts supplies the declarations once it is generated'
    )
    expect(full.stdout).not.toMatch(/\.d\.ts supplies the declarations\n/)
    expect(full.stdout).toContain('package.json: added the postgrest:watch')
    expect(full.stdout).toMatch(/postgrest:check.*CI/)
    expect(full.stdout).toMatch(/postgrest:snapshot.*migration/)
    expect(full.stdout).toContain('TypeScript 7.1')

    // `generate` and `scripts` have nothing left to do; `snapshot` reports no skip
    const second = await cli(['--skip-snapshot', '--skip-generate', '--skip-scripts'])
    expect(second.stdout).toBe('src/supabase.types.d.ts is already set up\n')

    rmSync(join(dir, 'package.json'))
    rmSync(join(dir, 'tsconfig.json'))
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{ "name": "app" }\n')
    const skipped = await cli(['--skip-snapshot', '--skip-generate', '--skip-scripts'])
    expect(skipped.code).toBe(0)
    expect(skipped.stdout).not.toMatch(/skipped|postgrest:/)
    expect(read('package.json')).toBe('{ "name": "app" }\n')

    const unknown = await runCli(['generate', '--skip-scripts'], {
      stdout: { write: () => undefined },
      stderr: { write: () => undefined },
      cwd: dir,
      env: {},
    })
    expect(unknown).toBe(2)
  }, 120_000)
})

describe('init gives a project exactly one declaration producer', () => {
  const downExec: ExecFn = async () => {
    throw new Error('the stack is down')
  }
  const includeOf = (): string[] => JSON.parse(read('tsconfig.json')).include
  const cli = async (args: string[]): Promise<{ code: number; stdout: string }> => {
    let stdout = ''
    const code = await runCli(['init', ...args], {
      stdout: { write: (chunk) => (stdout += chunk) },
      stderr: { write: () => undefined },
      cwd: dir,
      env: { ...process.env },
      deps: { ...(wasm ? { wasmPath: wasm } : {}), schema: { exec: downExec } },
    })
    return { code, stdout }
  }

  it('TypeScript 7.1: the content mapper is the producer, so the declaration file is neither included nor generated', async () => {
    installTypescript('7.1.1-rc')
    put('supabase/config.toml', 'project_id = "test"\n')
    put('tsconfig.json', '{ "include": ["app"] }')
    put('package.json', '{ "name": "app" }\n')
    put('app/app.ts', SOURCE)

    const result = await init(deps({ schema: { exec: downExec } }))
    expect(result.producer).toEqual({
      kind: 'content-mapper',
      reason: 'TypeScript 7.1.1-rc resolves from the project',
    })
    const tsconfig = JSON.parse(read('tsconfig.json'))
    expect(tsconfig.contentMappers).toHaveLength(1)
    expect(tsconfig.include).toEqual(['app', 'src/supabase.pgrst-index'])
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(true)
    expect(existsSync(join(dir, 'src', 'supabase.types.d.ts'))).toBe(false)
    expect(result.generate).toBeUndefined()
    // no watch or check script: they need the generated file
    expect(result.scripts).toMatchObject({ added: ['postgrest:snapshot'], existing: [] })
    expect(JSON.parse(read('package.json')).scripts).toEqual({
      'postgrest:snapshot': 'postgrest-mapper snapshot --out supabase/postgrest-schema.json',
    })
    expect(result.changes.map((c) => c.file)).not.toContain(join(dir, 'src', 'supabase.types.d.ts'))
  }, 120_000)

  it('TypeScript 7.1 from a parent node_modules, as in a monorepo, and a later major, count too', async () => {
    installTypescript('8.0.0')
    put('packages/app/tsconfig.json', '{ "include": ["app"] }')
    const result = await init(deps(), { project: 'packages/app/tsconfig.json', ...BARE })
    expect(result.producer.kind).toBe('content-mapper')
    expect(JSON.parse(read('packages/app/tsconfig.json')).include).toEqual([
      'app',
      'src/supabase.pgrst-index',
    ])
  }, 60_000)

  it('TypeScript 5.x keeps the generated file as the producer, with the entry as its options holder', async () => {
    installTypescript('5.8.3')
    put('tsconfig.json', '{ "include": ["app"] }')
    put('package.json', '{ "name": "app" }\n')
    put('app/app.ts', SOURCE)
    await writeSnapshot(join(dir, 'supabase', 'postgrest-schema.json'), acquired)

    const result = await init(deps())
    expect(result.producer).toEqual({
      kind: 'generated-file',
      reason: 'TypeScript 5.8.3 resolves from the project, and content mappers need 7.1',
    })
    expect(JSON.parse(read('tsconfig.json')).contentMappers).toHaveLength(1)
    expect(includeOf()).toEqual(['app', 'src/supabase.types.d.ts'])
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
    expect(result.generate).toEqual({ status: 'written' })
    expect(read('src/supabase.types.d.ts')).toContain('r|public|users|username')
    expect(result.scripts?.added).toEqual(['postgrest:watch', 'postgrest:check'])
  }, 120_000)

  it('no TypeScript to resolve, and Deno even beside TypeScript 7.1, stay on the generated file', async () => {
    put('tsconfig.json', '{ "include": ["app"] }')
    const none = await init(deps(), BARE)
    expect(none.producer).toMatchObject({ kind: 'generated-file' })
    expect(none.producer.reason).toMatch(/no TypeScript/)
    expect(includeOf()).toContain('src/supabase.types.d.ts')

    rmSync(join(dir, 'tsconfig.json'))
    installTypescript('7.1.0')
    put('tsconfig.json', '{ "include": ["app"] }')
    put('deno.json', '{}')
    const deno = await init(deps(), BARE)
    expect(deno.producer).toMatchObject({ kind: 'generated-file' })
    expect(deno.producer.reason).toMatch(/deno\.json/)
    expect(JSON.parse(read('deno.json')).compilerOptions.types).toEqual([
      './src/supabase.types.d.ts',
    ])
  }, 60_000)

  it('generated-file mode adds no index file, also to a files array', async () => {
    installTypescript('5.9.2')
    put('tsconfig.json', '{ "files": ["src/app.ts"] }')
    put('src/app.ts', SOURCE)

    await init(deps(), BARE)
    expect(JSON.parse(read('tsconfig.json')).files).toEqual([
      'src/app.ts',
      'src/supabase.types.d.ts',
    ])
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
  }, 60_000)

  it('re-running init after the upgrade to TypeScript 7.1 creates and includes the index file, and keeps its content', async () => {
    installTypescript('5.9.2')
    put('tsconfig.json', '{ "files": ["src/app.ts"] }')
    put('src/app.ts', SOURCE)
    await init(deps(), BARE)
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)

    installTypescript('7.1.0')
    const upgraded = await init(deps(), BARE)
    expect(upgraded.producer.kind).toBe('content-mapper')
    expect(upgraded.changes.map((c) => c.message)).toEqual([
      'created the index file',
      'added src/supabase.pgrst-index to files',
    ])
    expect(JSON.parse(read('tsconfig.json')).contentMappers).toHaveLength(1)
    expect(JSON.parse(read('tsconfig.json')).files).toContain('src/supabase.pgrst-index')
    expect(read('src/supabase.pgrst-index')).toMatch(/^\/\/ postgrest-mapper index file/)

    // a stub the user edited is never rewritten, only included
    rmSync(join(dir, 'tsconfig.json'))
    put('tsconfig.json', '{ "files": ["src/app.ts"] }')
    put('src/supabase.pgrst-index', '// mine\n')
    const again = await init(deps(), BARE)
    expect(again.changes.map((c) => c.message)).toContain(
      'added the .pgrst-index entry to contentMappers'
    )
    expect(read('src/supabase.pgrst-index')).toBe('// mine\n')
    expect(JSON.parse(read('tsconfig.json')).files).toContain('src/supabase.pgrst-index')
  }, 60_000)

  it('re-running init reuses the index file the tsconfig already lists instead of adding a second one', async () => {
    installTypescript('7.1.0')
    put('tsconfig.json', '{ "files": ["src/app.ts", "src/queries.pgrst-index"] }')
    put('src/app.ts', SOURCE)
    put('src/queries.pgrst-index', '// mine\n')

    const first = await init(deps(), BARE)
    expect(first.index).toBe(join(dir, 'src', 'queries.pgrst-index'))
    const configured = read('tsconfig.json')

    const again = await init(deps(), BARE)
    expect(again.changes).toEqual([])
    expect(read('tsconfig.json')).toBe(configured)
    expect(JSON.parse(configured).files).toEqual(['src/app.ts', 'src/queries.pgrst-index'])
    expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
    expect(read('src/queries.pgrst-index')).toBe('// mine\n')
  }, 60_000)

  describe('re-running init reuses an index file the tsconfig takes without naming it', () => {
    const setUp = (tsconfig: string, index: string): void => {
      installTypescript('7.1.0')
      put('tsconfig.json', tsconfig)
      put('src/app.ts', SOURCE)
      put(index, '// mine\n')
    }
    const reused = async (index: string): Promise<void> => {
      const configured = (): string => read('tsconfig.json')
      const first = await init(deps(), BARE)
      expect(first.index).toBe(join(dir, index))
      expect(first.changes.map((c) => c.message)).toEqual([
        'added the .pgrst-index entry to contentMappers',
      ])
      const after = configured()
      expect(after).not.toContain('supabase.pgrst-index')
      expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
      expect(read(index)).toBe('// mine\n')

      const again = await init(deps(), BARE)
      expect(again.index).toBe(join(dir, index))
      expect(again.changes).toEqual([])
      expect(configured()).toBe(after)
    }

    it('a directory in include', async () => {
      setUp('{ "include": ["src"] }', 'src/queries.pgrst-index')
      await reused('src/queries.pgrst-index')
      expect(JSON.parse(read('tsconfig.json')).include).toEqual(['src'])
    }, 60_000)

    it('a glob in include, also in a nested directory', async () => {
      setUp('{ "include": ["src/**/*"] }', 'src/nested/queries.pgrst-index')
      await reused('src/nested/queries.pgrst-index')
      expect(JSON.parse(read('tsconfig.json')).include).toEqual(['src/**/*'])
    }, 60_000)

    it('a tsconfig without include or files, which takes every file below it', async () => {
      setUp('{}', 'queries.pgrst-index')
      await reused('queries.pgrst-index')
    }, 60_000)

    it('an index file an inherited include covers', async () => {
      put('base/tsconfig.base.json', '{ "include": ["../src"] }')
      setUp('{ "extends": "./base/tsconfig.base.json" }', 'src/queries.pgrst-index')
      await reused('src/queries.pgrst-index')
    }, 60_000)

    it('prefers an index file the project takes to a default it does not take', async () => {
      // `include: ["app"]` takes app/queries.pgrst-index; a default outside it would be a second program root
      installTypescript('7.1.0')
      put('tsconfig.json', '{ "include": ["app"] }')
      put('app/queries.pgrst-index', '// mine\n')
      put('src/supabase.pgrst-index', '// default\n')
      const first = await init(deps(), BARE)
      expect(first.index).toBe(join(dir, 'app', 'queries.pgrst-index'))
      expect(JSON.parse(read('tsconfig.json')).include).toEqual(['app'])
      expect((await init(deps(), BARE)).changes).toEqual([])
    }, 60_000)

    it('keeps an existing default the project takes, next to another index it takes', async () => {
      installTypescript('7.1.0')
      put('tsconfig.json', '{ "include": ["src"] }')
      put('src/aaa.pgrst-index', '// other\n')
      put('src/supabase.pgrst-index', '// default\n')
      expect((await init(deps(), BARE)).index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
    }, 60_000)

    it('does not reuse an index file that exclude removes, a file or a directory root', async () => {
      for (const tsconfig of [
        '{ "include": ["src"], "exclude": ["src/legacy.pgrst-index"] }',
        '{ "include": ["src", "legacy"], "exclude": ["legacy"] }',
      ]) {
        rmSync(dir, { recursive: true, force: true })
        mkdirSync(dir, { recursive: true })
        installTypescript('7.1.0')
        put('tsconfig.json', tsconfig)
        put('src/app.ts', SOURCE)
        put(
          tsconfig.includes('legacy"]') ? 'legacy/queries.pgrst-index' : 'src/legacy.pgrst-index',
          '// x\n'
        )
        const result = await init(deps(), BARE)
        expect(result.index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
        expect(read('src/supabase.pgrst-index')).toMatch(/^\/\/ postgrest-mapper index file/)
      }
    }, 60_000)

    it('does not reuse a hidden-directory index file an implicit include skips, an explicit include takes it', async () => {
      setUp('{}', '.config/queries.pgrst-index')
      const implicit = await init(deps(), BARE)
      expect(implicit.index).toBe(join(dir, 'src', 'supabase.pgrst-index'))

      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      setUp('{ "include": [".config/**/*"] }', '.config/queries.pgrst-index')
      const explicit = await init(deps(), BARE)
      expect(explicit.index).toBe(join(dir, '.config', 'queries.pgrst-index'))
      expect(JSON.parse(read('tsconfig.json')).include).toEqual(['.config/**/*'])
    }, 60_000)

    it('keeps the default when the index file that exists is not in the file set', async () => {
      // not covered by include, below an excluded directory, or covered only by a pattern that names no index file
      for (const [tsconfig, index] of [
        ['{ "include": ["src"] }', 'other/queries.pgrst-index'],
        ['{ "include": ["src"], "exclude": ["src/legacy"] }', 'src/legacy/queries.pgrst-index'],
        ['{ "include": ["src/**/*.ts"] }', 'src/queries.pgrst-index'],
        ['{ "files": ["src/app.ts"] }', 'src/queries.pgrst-index'],
      ] as const) {
        rmSync(dir, { recursive: true, force: true })
        mkdirSync(dir, { recursive: true })
        setUp(tsconfig, index)
        const result = await init(deps(), BARE)
        expect(result.index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
        expect(read('src/supabase.pgrst-index')).toMatch(/^\/\/ postgrest-mapper index file/)
      }
    }, 60_000)
  })

  describe('init takes an index file only when the file set and the mapper entry take it', () => {
    const reset = (tsconfig: string, files: Record<string, string>): void => {
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      installTypescript('7.1.0')
      put('tsconfig.json', tsconfig)
      put('src/app.ts', SOURCE)
      for (const [name, text] of Object.entries(files)) put(name, text)
    }

    it('refuses an excluded default, existing or not, and edits nothing', async () => {
      const tsconfig = '{ "include": ["src"], "exclude": ["src/supabase.pgrst-index"] }'
      for (const files of [{ 'src/supabase.pgrst-index': '// mine\n' }, {}] as Record<
        string,
        string
      >[]) {
        reset(tsconfig, files)
        await expect(init(deps(), BARE)).rejects.toMatchObject({
          code: 'config-invalid',
          message: expect.stringContaining('src/supabase.pgrst-index is excluded by exclude'),
        })
        expect(read('tsconfig.json')).toBe(tsconfig)
        expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(
          Object.keys(files).length > 0
        )
      }
    }, 60_000)

    it('applies exclude to a literal include entry naming an index file, not to a files entry', async () => {
      reset(
        '{ "include": ["src", "src/legacy.pgrst-index"], "exclude": ["src/legacy.pgrst-index"] }',
        {
          'src/legacy.pgrst-index': '// x\n',
        }
      )
      expect((await init(deps(), BARE)).index).toBe(join(dir, 'src', 'supabase.pgrst-index'))

      reset(
        '{ "files": ["src/app.ts", "src/legacy.pgrst-index"], "exclude": ["src/legacy.pgrst-index"] }',
        {
          'src/legacy.pgrst-index': '// x\n',
        }
      )
      const result = await init(deps(), BARE)
      expect(result.index).toBe(join(dir, 'src', 'legacy.pgrst-index'))
      expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
    }, 60_000)

    it('applies exclude to a literal include entry below an excluded directory, whatever its name looks like', async () => {
      reset('{ "include": ["src", ".config/queries.pgrst-index"], "exclude": [".config"] }', {
        '.config/queries.pgrst-index': '// x\n',
      })
      expect((await init(deps(), BARE)).index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
    }, 60_000)

    // `include` of a contentMappers entry narrows the files the mapper handles
    const MAPPER = (include: string): string =>
      JSON.stringify({
        package: '@supabase/postgrest-mapper',
        extensions: ['.pgrst-index'],
        include: [include],
        options: {
          postgrest: '16.8',
          schema: { source: 'snapshot', path: 'postgrest-schema.json' },
        },
      })

    it('takes an index file the mapper entry takes, and includes the default it takes when none else is', async () => {
      reset(
        `{ "include": ["app", "src/**/*.ts"], "contentMappers": [${MAPPER('src/**/*.pgrst-index')}] }`,
        { 'app/queries.pgrst-index': '// app\n', 'src/supabase.pgrst-index': '// default\n' }
      )
      const first = await init(deps(), BARE)
      expect(first.index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
      expect(JSON.parse(read('tsconfig.json')).include).toEqual([
        'app',
        'src/**/*.ts',
        'src/supabase.pgrst-index',
      ])
      expect((await init(deps(), BARE)).changes).toEqual([])

      // an index file the project takes and the entry takes is reused, a literal one in files included
      reset(
        `{ "include": ["app", "src"], "contentMappers": [${MAPPER('src/**/*.pgrst-index')}] }`,
        { 'app/queries.pgrst-index': '// app\n', 'src/queries.pgrst-index': '// src\n' }
      )
      expect((await init(deps(), BARE)).index).toBe(join(dir, 'src', 'queries.pgrst-index'))
      reset(
        `{ "files": ["src/app.ts", "app/queries.pgrst-index"], "contentMappers": [${MAPPER('src/**/*.pgrst-index')}] }`,
        { 'app/queries.pgrst-index': '// app\n' }
      )
      expect((await init(deps(), BARE)).index).toBe(join(dir, 'src', 'supabase.pgrst-index'))
    }, 60_000)

    it('refuses a default the mapper entry does not take, and edits nothing', async () => {
      const tsconfig = `{ "include": ["src"], "contentMappers": [${MAPPER('app/**/*.pgrst-index')}] }`
      reset(tsconfig, {})
      await expect(init(deps(), BARE)).rejects.toMatchObject({
        code: 'config-invalid',
        message: expect.stringContaining(
          'src/supabase.pgrst-index is outside the include of the .pgrst-index contentMappers entry'
        ),
      })
      expect(read('tsconfig.json')).toBe(tsconfig)
      expect(existsSync(join(dir, 'src', 'supabase.pgrst-index'))).toBe(false)
    }, 60_000)

    it('blames the mapper entry, not exclude, for a files root exclude cannot remove', async () => {
      reset(
        `{ "files": ["src/app.ts"], "exclude": ["**/*.pgrst-index"], "contentMappers": [${MAPPER('app/**/*.pgrst-index')}] }`,
        {}
      )
      await expect(init(deps(), BARE)).rejects.toMatchObject({
        code: 'config-invalid',
        message: expect.stringContaining('outside the include of the .pgrst-index contentMappers'),
      })
    }, 60_000)

    it('resolves a mapper include that climbs out of a nested project against the real directory', async () => {
      const nested = join(dir, 'packages', 'web')
      mkdirSync(nested, { recursive: true })
      writeFileSync(
        join(nested, 'tsconfig.json'),
        `{ "include": ["src"], "contentMappers": [${MAPPER('../../packages/*/src/*.pgrst-index')}] }`
      )
      mkdirSync(join(nested, 'src'), { recursive: true })
      writeFileSync(join(nested, 'src', 'app.ts'), SOURCE)
      writeFileSync(join(nested, 'src', 'supabase.pgrst-index'), '// mine\n')
      installTypescript('7.1.0')
      const result = await init(deps(), { project: 'packages/web/tsconfig.json', ...BARE })
      expect(result.index).toBe(join(nested, 'src', 'supabase.pgrst-index'))
    }, 60_000)
  })

  it('imports the generated types from @supabase/supabase-js when the project depends on it, else from postgrest-js', async () => {
    const importFromOf = (): unknown => JSON.parse(read('tsconfig.json')).contentMappers[0].options
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{ "dependencies": { "@supabase/postgrest-js": "^2.0.0" } }')
    await init(deps(), BARE)
    expect(importFromOf()).not.toHaveProperty('importFrom')

    rmSync(join(dir, 'tsconfig.json'))
    put('tsconfig.json', '{ "include": ["src"] }')
    put('package.json', '{ "devDependencies": { "@supabase/supabase-js": "^3.0.0" } }')
    await init(deps(), BARE)
    expect(importFromOf()).toMatchObject({ importFrom: '@supabase/supabase-js' })
  }, 60_000)

  it('on 7.1 a declaration file that is already there is reported to delete, never deleted', async () => {
    installTypescript('7.1.0')
    put('tsconfig.json', '{ "include": ["app"] }')
    put('src/supabase.types.d.ts', '// generated earlier\n')

    const result = await init(deps(), BARE)
    expect(result.producer.stale).toBe(join(dir, 'src', 'supabase.types.d.ts'))
    expect(read('src/supabase.types.d.ts')).toBe('// generated earlier\n')
    // the report stays on the next run, which has nothing else to change
    const second = await init(deps(), BARE)
    expect(second.changes).toEqual([])
    expect(second.producer.stale).toBe(join(dir, 'src', 'supabase.types.d.ts'))

    const output = await cli(['--skip-snapshot', '--skip-scripts'])
    expect(output.stdout).toBe(
      'src/supabase.types.d.ts: delete it (and its include or types entry): it declares the same globals as the index file, so they conflict after a schema change\n' +
        'src/supabase.pgrst-index is already set up\n'
    )
  }, 60_000)

  it('the CLI says which mode it chose and what that skipped', async () => {
    installTypescript('7.1.0')
    put('supabase/config.toml', 'project_id = "test"\n')
    put('tsconfig.json', '{ "include": ["app"] }')
    put('package.json', '{ "name": "app" }\n')

    const mapper = await cli([])
    expect(mapper.code).toBe(0)
    const lines = mapper.stdout.split('\n')
    expect(lines.slice(0, 3)).toEqual([
      'tsconfig.json: added the .pgrst-index entry to contentMappers',
      'src/supabase.pgrst-index: created the index file',
      'tsconfig.json: added src/supabase.pgrst-index to include',
    ])
    expect(lines).toContain('package.json: added the postgrest:snapshot script')
    expect(lines).toContain(
      'content mapper mode: TypeScript 7.1.0 resolves from the project. The index file supplies the declarations, so src/supabase.types.d.ts is not included or generated, and no watch or check script is added'
    )
    expect(mapper.stdout).toContain('supabase/postgrest-schema.json: snapshot skipped')
    expect(mapper.stdout).toContain('  postgrest:snapshot after each migration')
    expect(mapper.stdout).toContain('run tsc with --runExternalCode')
    expect(mapper.stdout).not.toMatch(/generate skipped|postgrest:(watch|check)/)
  }, 60_000)

  it('does not call a project set up while the scripts it was asked for could not be added', async () => {
    installTypescript('7.1.0')
    put('tsconfig.json', '{ "include": ["app"] }')
    const args = ['--skip-snapshot', '--skip-generate']
    expect((await cli(args)).stdout).toContain('tsconfig.json: added the .pgrst-index entry')

    const again = await cli(args)
    expect(again.code).toBe(0)
    expect(again.stdout).not.toContain('already set up')
    expect(again.stdout).toContain('scripts skipped: no package.json found at or above the project')
  }, 60_000)

  describe('with tsc 7.1', () => {
    const PACKAGE_DIR = join(__dirname, '..')
    const TSC = join(PACKAGE_DIR, 'node_modules', 'typescript-7.1', 'bin', 'tsc')
    const POSTGREST_JS_SRC = resolve(__dirname, '../../../core/postgrest-js/src/index.ts')
    const tsc = () => {
      const run = spawnSync(
        process.execPath,
        [TSC, '--runExternalCode', '--noEmit', '--pretty', 'false', '-p', '.'],
        {
          cwd: dir,
          encoding: 'utf8',
          timeout: 120_000,
          env: { ...process.env, ...(wasm ? { POSTGREST_PLANNER_WASM: wasm } : {}) },
        }
      )
      return { status: run.status, output: `${run.stdout}${run.stderr}` }
    }
    const link = (name: string, target: string): void => {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      symlinkSync(target, join(dir, name), 'dir')
    }
    const app = (...columns: string[]): string =>
      [
        "import type { PostgrestClient } from '@supabase/postgrest-js'",
        'declare const supabase: PostgrestClient',
        ...columns.map((c, i) => `export const q${i} = supabase.from('users').select('${c}')`),
      ].join('\n')

    it('a project init set up compiles clean, and keeps compiling clean after a schema change', async () => {
      if (!existsSync(join(PACKAGE_DIR, 'dist', 'main', 'generate', 'index.js'))) {
        throw new Error('dist is missing: run `pnpm nx build postgrest-mapper` first')
      }
      link('node_modules/typescript', join(PACKAGE_DIR, 'node_modules', 'typescript-7.1'))
      link('node_modules/@supabase/postgrest-mapper', PACKAGE_DIR)
      put(
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            module: 'esnext',
            moduleResolution: 'bundler',
            target: 'es2022',
            lib: ['es2022', 'dom'],
            types: [],
            paths: { '@supabase/postgrest-js': [POSTGREST_JS_SRC] },
          },
        })
      )
      put('package.json', '{ "name": "app" }\n')
      put('src/app.ts', app('username'))
      await writeSnapshot(join(dir, 'supabase', 'postgrest-schema.json'), acquired)

      const result = await init(deps())
      expect(result.producer.kind).toBe('content-mapper')
      expect(existsSync(join(dir, 'src', 'supabase.types.d.ts'))).toBe(false)
      expect(tsc()).toEqual({ status: 0, output: '' })

      // a schema change alters the declarations: a generated file left in the project would now disagree with the index
      const snapshotFile = join(dir, 'supabase', 'postgrest-schema.json')
      const schema = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      for (const [name, table] of schema.dump.dbTables) {
        if (name.qiSchema === 'public' && name.qiName === 'users') {
          table.tableColumns.username.colNullable = true
        }
      }
      writeFileSync(snapshotFile, JSON.stringify(schema))
      expect(tsc()).toEqual({ status: 0, output: '' })
    }, 240_000)
  })
})
