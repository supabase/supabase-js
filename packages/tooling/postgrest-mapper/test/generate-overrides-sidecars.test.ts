import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AcquiredSchema } from '../src'
import { runCli } from '../src/cli'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

let project: TempProject
afterEach(() => project?.remove())

const OUT = 'types/supabase.d.ts'
const APP = `declare const supabase: any
export const q = supabase.from('inference_cases').select('id, note')
`
const NOTE = `export type Overrides = {
  columns: {
    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'note holds one of two words' },
  }
}
`

/** The project's tsconfig: the overrides option names a file, or is left out for the default one next to it */
const tsconfig = (overrides?: string): string =>
  JSON.stringify({
    compilerOptions: { strict: true, noEmit: true },
    include: ['src'],
    contentMappers: [
      {
        package: '@supabase/postgrest-mapper',
        extensions: ['.pgrst-index'],
        options: {
          postgrest: '16.8',
          defaultSchema: 'public',
          schema: { source: 'snapshot', path: 'schema.snapshot.json' },
          ...(overrides !== undefined ? { overrides } : {}),
        },
      },
    ],
  })

async function setup(files: Record<string, string>, overrides?: string): Promise<TempProject> {
  project = await createTempProject(acquired, { 'src/app.ts': APP, ...files })
  project.write('tsconfig.json', tsconfig(overrides))
  return project
}

async function generate(...extra: string[]) {
  let stdout = ''
  let stderr = ''
  const wasm = plannerWasmPath()
  const code = await runCli(['generate', '--project', 'tsconfig.json', '--out', OUT, ...extra], {
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    cwd: project.dir,
    env: { ...process.env },
    ...(wasm ? { deps: { wasmPath: wasm } } : {}),
  })
  return { code, stdout, stderr }
}

const exists = (name: string): boolean => existsSync(join(project.dir, name))
const read = (name: string): string => readFileSync(join(project.dir, name), 'utf8')

describe('the files of an overrides file that is gone', () => {
  it('are reported by --check and removed by generate, when the default overrides file is deleted', async () => {
    const p = await setup({ 'supabase.overrides.ts': NOTE })
    expect(await generate()).toMatchObject({ code: 0, stderr: '' })
    expect(exists('supabase.overrides.check.ts')).toBe(true)
    expect(exists('supabase.overrides.manifest.json')).toBe(true)

    rmSync(join(p.dir, 'supabase.overrides.ts'))
    const check = await generate('--check')
    expect(check.code).toBe(1)
    for (const file of ['supabase.overrides.check.ts', 'supabase.overrides.manifest.json']) {
      expect(check.stderr).toContain(
        `${file} was generated for an overrides file that no longer exists`
      )
      expect(exists(file)).toBe(true) // --check never writes
    }

    const written = await generate()
    expect(written.code).toBe(0)
    expect(written.stdout.split('\n')).toEqual(
      expect.arrayContaining([
        'removed supabase.overrides.check.ts',
        'removed supabase.overrides.manifest.json',
      ])
    )
    expect(exists('supabase.overrides.check.ts')).toBe(false)
    expect(exists('supabase.overrides.manifest.json')).toBe(false)
    expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
  }, 180_000)

  it('are removed when the overrides option names another file, and kept while a diagnostic stops the run', async () => {
    const p = await setup({ 'src/old.overrides.ts': NOTE }, 'src/old.overrides.ts')
    expect((await generate()).code).toBe(0)
    expect(exists('src/old.overrides.check.ts')).toBe(true)

    // the file moves under a new name and the option follows; the new file does not hold up yet
    rmSync(join(p.dir, 'src/old.overrides.ts'))
    p.write(
      'src/new.overrides.ts',
      `export type Overrides = { columns: { 'public.nope.nope': {} } }\n`
    )
    p.write('tsconfig.json', tsconfig('src/new.overrides.ts'))
    const broken = await generate()
    expect(broken.code).toBe(1)
    expect(exists('src/old.overrides.check.ts')).toBe(true)
    expect(exists('src/old.overrides.manifest.json')).toBe(true)

    p.write('src/new.overrides.ts', NOTE)
    const check = await generate('--check')
    expect(check.code).toBe(1)
    expect(check.stderr).toContain('src/old.overrides.check.ts was generated for an overrides file')
    expect(check.stderr).toContain(
      'src/old.overrides.manifest.json was generated for an overrides file'
    )
    const written = await generate()
    expect(written.stdout.split('\n')).toEqual(
      expect.arrayContaining([
        'wrote src/new.overrides.check.ts',
        'wrote src/new.overrides.manifest.json',
        'removed src/old.overrides.check.ts',
        'removed src/old.overrides.manifest.json',
      ])
    )
    expect(exists('src/old.overrides.check.ts')).toBe(false)
    expect(exists('src/old.overrides.manifest.json')).toBe(false)
    expect(exists('src/new.overrides.check.ts')).toBe(true)
    expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
  }, 240_000)

  it('are the only files removed: nothing that merely looks generated is touched', async () => {
    const p = await setup({ 'supabase.overrides.ts': NOTE })
    expect((await generate()).code).toBe(0)
    const owned = {
      check: read('supabase.overrides.check.ts'),
      manifest: JSON.parse(read('supabase.overrides.manifest.json')),
    }
    // the generator's own files of an overrides file that is gone, besides the ones of the deleted file
    const gone = {
      'old.check.ts': owned.check.replace(/from supabase\.overrides\.ts/, 'from old.ts'),
      'old.manifest.json': JSON.stringify({
        ...owned.manifest,
        overrides: { ...owned.manifest.overrides, file: 'old.ts' },
      }),
    }
    for (const [name, text] of Object.entries(gone)) p.write(name, text)
    // what is not: each of these looks like one of them in one way and not in another
    const kept = {
      // a check file of an overrides file that is still there
      'live.check.ts': owned.check.replace(/from supabase\.overrides\.ts/, 'from live.ts'),
      'live.ts': 'export {}\n',
      // no header
      'mine.check.ts': 'export const mine = 1\n',
      // a header naming another file than the one it sits next to
      'other.check.ts': owned.check.replace(/from supabase\.overrides\.ts/, 'from nope.ts'),
      // a manifest-shaped file whose overrides file is gone, but whose name is not the manifest of that file
      'renamed.manifest.json': JSON.stringify({
        ...owned.manifest,
        overrides: { ...owned.manifest.overrides, file: 'gone.ts' },
      }),
      // a manifest that does not have the shape
      'data.manifest.json': JSON.stringify({ generator: 'me', overrides: { file: 'gone.ts' } }),
      'broken.manifest.json': '{ not json',
    }
    for (const [name, text] of Object.entries(kept)) p.write(name, text)
    rmSync(join(p.dir, 'supabase.overrides.ts'))

    const written = await generate()
    expect(written.code).toBe(0)
    expect(written.stdout.split('\n')).toEqual(
      expect.arrayContaining([
        'removed supabase.overrides.check.ts',
        'removed supabase.overrides.manifest.json',
      ])
    )
    expect(exists('supabase.overrides.check.ts')).toBe(false)
    expect(exists('old.check.ts')).toBe(false)
    expect(exists('old.manifest.json')).toBe(false)
    for (const [name, text] of Object.entries(kept)) expect(read(name)).toBe(text)
  }, 180_000)
})
