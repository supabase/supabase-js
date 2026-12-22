import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AcquiredSchema } from '../src'
import { runCli } from '../src/cli'
import { findObsoleteSidecars } from '../src/overrides/obsolete'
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

/**
 * The project's tsconfig: the overrides option names a file, or is left out for the default one next to it, and the
 * `scan` option narrows the files the queries are read from
 */
const tsconfig = (overrides?: string, scan?: string[]): string =>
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
          ...(scan !== undefined ? { scan } : {}),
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
  // the fixtures export their builders: that is an `escaped-builder` warning, which this suite does not look at
  return { code, stdout, stderr: stderr.replace(/^warning: \S+ escaped-builder: .*\n/gm, '') }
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

  it('are found where the overrides file was, when it moves to another directory', async () => {
    const p = await setup({ 'src/old.overrides.ts': NOTE }, 'src/old.overrides.ts')
    expect((await generate()).code).toBe(0)
    expect(exists('src/old.overrides.check.ts')).toBe(true)

    // the file moves into a directory of its own, and the option follows: `src` is neither where the project
    // is nor where the new file is, but the old check file is still one of the project's files
    rmSync(join(p.dir, 'src/old.overrides.ts'))
    p.write('src/model/new.overrides.ts', NOTE)
    p.write('tsconfig.json', tsconfig('src/model/new.overrides.ts'))
    const check = await generate('--check')
    expect(check.code).toBe(1)
    expect(check.stderr).toContain('src/old.overrides.check.ts was generated for an overrides file')
    expect(check.stderr).toContain(
      'src/old.overrides.manifest.json was generated for an overrides file'
    )

    const written = await generate()
    expect(written.code).toBe(0)
    expect(exists('src/old.overrides.check.ts')).toBe(false)
    expect(exists('src/old.overrides.manifest.json')).toBe(false)
    expect(exists('src/model/new.overrides.check.ts')).toBe(true)
    expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
  }, 240_000)

  it('are found among the files of the program, whatever the explicit scan reads', async () => {
    const SCAN = ['src/queries/**/*.ts']
    const p = await setup(
      { 'src/queries/app.ts': APP, 'src/old.overrides.ts': NOTE },
      'src/old.overrides.ts'
    )
    p.write('tsconfig.json', tsconfig('src/old.overrides.ts', SCAN))
    expect((await generate()).code).toBe(0)
    expect(exists('src/old.overrides.check.ts')).toBe(true)

    // the file moves into a directory of its own and the option follows: the scan reads `src/queries` only, so the
    // old check file is not one of the scanned files, though it is still one of the program's
    rmSync(join(p.dir, 'src/old.overrides.ts'))
    p.write('src/model/new.overrides.ts', NOTE)
    p.write('tsconfig.json', tsconfig('src/model/new.overrides.ts', SCAN))
    const check = await generate('--check')
    expect(check.code).toBe(1)
    expect(check.stderr).toContain('src/old.overrides.check.ts was generated for an overrides file')

    const written = await generate()
    expect(written.code).toBe(0)
    expect(exists('src/old.overrides.check.ts')).toBe(false)
    expect(exists('src/old.overrides.manifest.json')).toBe(false)
    expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
  }, 240_000)

  it('are left where the program does not include them, with an explicit scan', async () => {
    // positive control: a check file outside the tsconfig's `include` is not the program's, scan or not
    const p = await setup(
      { 'src/queries/app.ts': APP, 'other/old.overrides.ts': NOTE },
      'other/old.overrides.ts'
    )
    p.write('tsconfig.json', tsconfig('other/old.overrides.ts', ['src/queries/**/*.ts']))
    expect((await generate()).code).toBe(0)
    expect(exists('other/old.overrides.check.ts')).toBe(true)

    rmSync(join(p.dir, 'other/old.overrides.ts'))
    p.write('src/model/new.overrides.ts', NOTE)
    p.write('tsconfig.json', tsconfig('src/model/new.overrides.ts', ['src/queries/**/*.ts']))
    expect((await generate('--check')).code).toBe(1) // the new files are missing
    expect((await generate()).code).toBe(0)
    expect(exists('other/old.overrides.check.ts')).toBe(true)
  }, 240_000)

  it('are not removed when the new overrides file shares their path: a.mts renamed to a.ts keeps the new manifest', async () => {
    // `a.mts` and `a.ts` have different check files but the same manifest, `a.manifest.json`
    const p = await setup({ 'src/a.overrides.mts': NOTE }, 'src/a.overrides.mts')
    expect((await generate()).code).toBe(0)
    expect(exists('src/a.overrides.manifest.json')).toBe(true)

    rmSync(join(p.dir, 'src/a.overrides.mts'))
    p.write('src/a.overrides.ts', NOTE)
    p.write('tsconfig.json', tsconfig('src/a.overrides.ts'))
    const written = await generate()
    expect(written.code).toBe(0)
    const lines = written.stdout.split('\n')
    expect(lines).toContain('wrote src/a.overrides.check.ts')
    expect(lines).toContain('removed src/a.overrides.check.mts')
    // the manifest is rewritten for the new file, never removed in the same run
    expect(lines).not.toContain('removed src/a.overrides.manifest.json')
    expect(exists('src/a.overrides.manifest.json')).toBe(true)
    expect(JSON.parse(read('src/a.overrides.manifest.json')).overrides.file).toBe('a.overrides.ts')
    expect(exists('src/a.overrides.check.ts')).toBe(true)
    expect(exists('src/a.overrides.check.mts')).toBe(false)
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

describe('looking for the files of an overrides file that is gone', () => {
  it('reads only the files that are named like a check file or a manifest', async () => {
    const names = [
      'app.ts',
      'fifo',
      'data.json',
      'notes.manifest.txt',
      'a.check.ts',
      'b.manifest.json',
      'c.check.d.ts',
    ]
    const read: string[] = []
    const fs = {
      readdir: async () => names.map((name) => ({ name, isDirectory: false })),
      readFile: async (path: string) => {
        read.push(path.slice(path.lastIndexOf('/') + 1))
        throw Object.assign(new Error('unreadable'), { code: 'ENOENT' })
      },
    }
    expect(await findObsoleteSidecars(fs, ['/project'], [])).toEqual([])
    expect(read.sort()).toEqual(['a.check.ts', 'b.manifest.json'])
  })
})
