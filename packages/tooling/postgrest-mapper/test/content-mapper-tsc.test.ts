import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'
import { init, type AcquiredSchema } from '../src'

const PACKAGE_DIR = join(__dirname, '..')
const TSC = join(PACKAGE_DIR, 'node_modules', 'typescript-7.1', 'bin', 'tsc')
const POSTGREST_JS_SRC = resolve(__dirname, '../../../core/postgrest-js/src/index.ts')

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

let project: TempProject
afterEach(() => project.remove())

interface Scenario {
  /** Replaces the default options (a snapshot source with `defaultSchema: 'public'`) */
  options?: (defaults: Record<string, unknown>) => unknown
  files: Record<string, string>
  /** Replaces the default tsconfig */
  tsconfig?: (defaults: Record<string, unknown>) => unknown
  /** Runs once the tsconfig is written, before tsc */
  prepare?: (dir: string) => Promise<void>
}

/**
 * A temp project whose tsconfig lists the built mapper for `.pgrst-index` and a snapshot of the test stack as the
 * schema; returns tsc 7.1's verdict. The planner is the pinned build the tests run against, handed to the mapper
 * process through the environment.
 */
async function check({ options, files, tsconfig, prepare }: Scenario) {
  if (!existsSync(join(PACKAGE_DIR, 'dist', 'main', 'generate', 'index.js'))) {
    throw new Error('dist is missing: run `pnpm nx build postgrest-mapper` first')
  }
  project = await createTempProject(acquired, files)
  const { dir } = project
  const link = join(dir, 'node_modules', '@supabase', 'postgrest-mapper')
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(PACKAGE_DIR, link, 'dir')
  const defaults = { ...project.options, defaultSchema: 'public', unplanned: 'error' }
  const defaultConfig = {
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
    include: ['src'],
    contentMappers: [
      {
        package: '@supabase/postgrest-mapper',
        extensions: ['.pgrst-index'],
        options: options ? options(defaults) : defaults,
      },
    ],
  }
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify(tsconfig ? tsconfig(defaultConfig) : defaultConfig)
  )
  await prepare?.(dir)
  const wasm = plannerWasmPath()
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
  return {
    status: run.status,
    output: `${run.stdout}${run.stderr}`.replaceAll(realpathSync(dir), '<dir>'),
  }
}

const INDEX = {
  'src/supabase.pgrst-index': '# Types are generated here. This content is ignored.\n',
}

const CLIENT = [
  "import type { PostgrestClient } from '@supabase/postgrest-js'",
  'declare const supabase: PostgrestClient',
]

describe('tsc 7.1 with the content mapper', () => {
  it('types a builder chain from the entries the real generator printed', async () => {
    const result = await check({
      files: {
        ...INDEX,
        'src/app.ts': [
          ...CLIENT,
          "export const q = supabase.from('users').select('username, messages(id)')",
          'export async function run() {',
          '  const { data, error } = await q',
          '  if (error) return',
          '  const name: string = data[0]!.username',
          '  const id: number = data[0]!.messages[0]!.id',
          '  return [name, id]',
          '}',
        ].join('\n'),
      },
    })
    expect(result).toEqual({ status: 0, output: '' })
  }, 180_000)

  it('reports a wrong usage of the generated types in the user file', async () => {
    const result = await check({
      files: {
        ...INDEX,
        'src/app.ts': [
          ...CLIENT,
          "export const q = supabase.from('users').select('username, messages(id)')",
          'export async function run() {',
          '  const { data, error } = await q',
          '  if (error) return',
          '  const id: string = data[0]!.messages[0]!.id',
          '  return id',
          '}',
        ].join('\n'),
      },
    })
    expect(result.status).toBe(2)
    expect(result.output).toContain('src/app.ts(7,9): error TS2322')
    expect(result.output).toContain("'number' is not assignable to type 'string'")
  }, 180_000)

  it('types an rpc chain and a filter operand from the planned entries', async () => {
    const files = (usage: string[]) => ({
      ...INDEX,
      'src/app.ts': [
        ...CLIENT,
        "export const q = supabase.rpc('function_returning_set_of_rows').select('username, messages(id, message)').eq('messages.message', 'x')",
        "export const s = supabase.rpc('get_status', { name_param: 'x' })",
        'export async function run() {',
        '  const { data, error } = await q',
        '  if (error) return',
        '  const name: string | null = data[0]!.username',
        '  const id: number = data[0]!.messages[0]!.id',
        '  const status = (await s).data',
        ...usage,
        '  return [name, id, status]',
        '}',
      ].join('\n'),
    })
    expect(await check({ files: files([]) })).toEqual({ status: 0, output: '' })

    const wrong = await check({ files: files(['  const bad: number = (await s).data']) })
    expect(wrong.status).toBe(2)
    expect(wrong.output).toContain('src/app.ts(11,9): error TS2322')
  }, 180_000)

  it('rejects a select the planner rejected', async () => {
    const result = await check({
      files: {
        ...INDEX,
        'src/app.ts': [
          ...CLIENT,
          "export const q = supabase.from('users').select('username, nope(id)')",
          'export const run = async () => (await q).data',
        ].join('\n'),
      },
    })
    expect(result.status).toBe(2)
    expect(result.output).toContain('src/app.ts')
    expect(result.output).toContain('PGRST200')
  }, 180_000)

  it('reports invalid options at the tsconfig value', async () => {
    const result = await check({
      options: (defaults) => ({ ...defaults, postgrest: 'latest', extra: 1 }),
      files: INDEX,
    })
    expect(result.status).toBe(2)
    expect(result.output).toMatch(
      /tsconfig\.json\(\d+,\d+\): error postgrest-mapper1003: Option 'postgrest'/
    )
    expect(result.output).toMatch(
      /tsconfig\.json\(\d+,\d+\): error postgrest-mapper1004: Unknown option 'extra'/
    )
  })

  describe('with an overrides file', () => {
    const OVERRIDES = 'src/supabase.overrides.ts'
    const withOverrides = (overrides: string, usage: string[] = []) => ({
      options: (defaults: Record<string, unknown>) => ({ ...defaults, overrides: OVERRIDES }),
      files: {
        ...INDEX,
        [OVERRIDES]: overrides,
        'src/app.ts': [
          ...CLIENT,
          "export const q = supabase.from('inference_cases').select('id, note')",
          'export async function run() {',
          '  const { data, error } = await q',
          '  if (error) return',
          ...usage,
          '  return data',
          '}',
        ].join('\n'),
      },
    })
    const declare = (columns: string) => `export type Overrides = { columns: { ${columns} } }\n`

    it('types the rows of a select with the declared value', async () => {
      const files = (usage: string[]) =>
        withOverrides(
          declare(
            "'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'note holds one of two words' }"
          ),
          usage
        )
      expect(await check(files(["  const ok: 'a' | 'b' | null = data[0]!.note"]))).toEqual({
        status: 0,
        output: '',
      })
      const wrong = await check(files(["  const bad: 'c' | null = data[0]!.note"]))
      expect(wrong.status).toBe(2)
      expect(wrong.output).toContain('src/app.ts(7,9): error TS2322')
    }, 180_000)

    it('reports a declaration that does not hold at the index file, with its code and position', async () => {
      const result = await check(
        withOverrides(
          declare("'public.inference_cases.nope': { read: { nullable: false }, reason: 'r' }")
        )
      )
      expect(result.status).toBe(2)
      expect(result.output).toMatch(
        /src\/supabase\.pgrst-index\(1,1\): error postgrest-mapper3004: src\/supabase\.overrides\.ts:1:\d+ 'public\.inference_cases\.nope': 'public\.inference_cases' has no column 'nope'/
      )
    }, 180_000)

    it('reports a declared value that does not fit its column as a type error of the index file', async () => {
      const result = await check(
        withOverrides(
          declare("'public.inference_cases.note': { read: { value: number }, reason: 'r' }")
        )
      )
      expect(result.status).toBe(2)
      expect(result.output).toContain('src/supabase.pgrst-index')
      expect(result.output).toContain(
        'public.inference_cases.note (read): the declared value is not assignable to the type the database gives the column'
      )
    }, 180_000)
  })

  it('flags a second index file', async () => {
    const result = await check({ files: { ...INDEX, 'src/other.pgrst-index': '# second\n' } })
    expect(result.status).toBe(2)
    // which of the two is "second" depends on the order TypeScript transforms them in
    expect(result.output).toMatch(
      /src\/(supabase|other)\.pgrst-index\(1,1\): error postgrest-mapper2001: Only one index file/
    )
  })

  it('runs on the index file init takes when the mapper entry narrows the files it handles', async () => {
    const result = await check({
      // the project takes `app` and the `.ts` files below `src`, the mapper only the index files below `src`
      tsconfig: (defaults) => {
        const [entry] = defaults['contentMappers'] as Record<string, unknown>[]
        return {
          ...defaults,
          include: ['app', 'src/**/*.ts'],
          contentMappers: [{ ...entry, include: ['src/**/*.pgrst-index'] }],
        }
      },
      files: {
        'app/queries.pgrst-index': '# app: not handled by the mapper\n',
        ...INDEX,
        'app/main.ts': [
          ...CLIENT,
          "export const q = supabase.from('users').select('username')",
          'export async function run() {',
          '  const { data, error } = await q',
          '  if (error) return',
          '  const name: string | null = data[0]!.username',
          '  return name',
          '}',
        ].join('\n'),
      },
      prepare: async (dir) => {
        // the compiler `init` resolves from the project decides the producer
        const typescript = join(dir, 'node_modules', 'typescript')
        mkdirSync(typescript, { recursive: true })
        writeFileSync(
          join(typescript, 'package.json'),
          JSON.stringify({ name: 'typescript', version: '7.1.0' })
        )
        await init(
          { cwd: dir, env: { ...process.env } },
          { snapshot: false, generate: false, scripts: false }
        )
      },
    })
    expect(result).toEqual({ status: 0, output: '' })
  }, 180_000)
})
