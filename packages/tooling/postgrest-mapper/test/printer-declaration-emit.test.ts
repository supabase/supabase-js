import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { printModule } from '../src'

const TSC = join(__dirname, '..', 'node_modules', 'typescript-7.1', 'bin', 'tsc')
const POSTGREST_JS = resolve(__dirname, '../../../core/postgrest-js')

/**
 * What a monorepo does with the generated module: a library project exports a client typed by it, and an app project
 * that reaches the library through a package path (`@lib/core/clients`, never a path the package exports for the
 * types file) infers a type from the client and emits declarations for it. The declaration emit has to name every type
 * of that inferred type through a module specifier the app can resolve; a type declared in the generated file itself
 * has none, and tsc rejects it with TS2883.
 */
const DATABASE = `    public: { Tables: { notes: { Row: { id: SupabaseColumnType<'public.notes.id', number>; meta: SupabaseColumnType<'public.notes.meta', Json> | null }; Insert: { id?: number }; Update: {}; Relationships: [] } }; Views: {}; Functions: {}; Enums: {}; CompositeTypes: {} }`

const LOCAL_JSON = `export type Json = string | number | boolean | null | { [k: string]: Json | undefined } | Json[]
export type JsonIn = Json
`

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-emit-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const write = (name: string, text: string): void => {
  mkdirSync(dirname(join(dir, name)), { recursive: true })
  writeFileSync(join(dir, name), text)
}

/** The two-project fixture around `types` (the text of the generated module), and tsc's verdict on `tsc -b` */
function build(types: string): { status: number | null; output: string } {
  write(
    'tsconfig.json',
    JSON.stringify({ files: [], references: [{ path: 'lib' }, { path: 'app' }] })
  )
  write(
    'tsconfig.base.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        composite: true,
        declaration: true,
        emitDeclarationOnly: true,
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        lib: ['es2022', 'dom'],
        types: [],
        skipLibCheck: true,
        allowImportingTsExtensions: true,
      },
    })
  )
  write(
    'lib/package.json',
    JSON.stringify({
      name: '@lib/core',
      type: 'module',
      exports: { './clients': './src/clients.ts' },
    })
  )
  write(
    'lib/tsconfig.json',
    JSON.stringify({
      extends: '../tsconfig.base.json',
      compilerOptions: { outDir: '../out/lib', rootDir: 'src' },
      include: ['src/**/*'],
    })
  )
  write('lib/src/supabase.types.d.ts', types)
  write(
    'lib/src/clients.ts',
    `import { PostgrestClient } from '@supabase/postgrest-js'\nexport const client = new PostgrestClient('http://localhost')\n`
  )
  // a package of its own, in the ES module format the other project's `exports` map is read in
  write('app/package.json', JSON.stringify({ name: 'app', type: 'module' }))
  write(
    'app/tsconfig.json',
    JSON.stringify({
      extends: '../tsconfig.base.json',
      compilerOptions: { outDir: '../out/app', rootDir: '..' },
      include: ['src/**/*', '../lib/src/supabase.types.d.ts'],
      references: [{ path: '../lib' }],
    })
  )
  write(
    'app/src/a.ts',
    `import { client } from '@lib/core/clients'\nexport async function getNotes() {\n  const { data } = await client.from('notes').select('id, meta')\n  return data\n}\n`
  )
  mkdirSync(join(dir, 'node_modules', '@supabase'), { recursive: true })
  symlinkSync(POSTGREST_JS, join(dir, 'node_modules', '@supabase', 'postgrest-js'), 'dir')
  mkdirSync(join(dir, 'node_modules', '@lib'), { recursive: true })
  symlinkSync(join(dir, 'lib'), join(dir, 'node_modules', '@lib', 'core'), 'dir')
  const run = spawnSync(process.execPath, [TSC, '-b', '--pretty', 'false'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120_000,
  })
  return { status: run.status, output: run.stdout + run.stderr }
}

describe('declaration emit of a project that infers a type from the generated module', () => {
  it('names Json through the SDK package, not through the generated file', () => {
    const module = printModule({ database: DATABASE })
    expect(module).toContain(
      `import type { Json, JsonIn, SupabaseColumnType } from '@supabase/postgrest-js'`
    )
    expect(module).not.toMatch(/^(export )?type Json\b/m)
    const { status, output } = build(module)
    expect(output).toBe('')
    expect(status).toBe(0)
  }, 120_000)

  it('is the check that rejects a Json declared in the generated file (TS2883)', () => {
    const module = printModule({ database: DATABASE })
      .replace(
        'import type { Json, JsonIn, SupabaseColumnType }',
        'import type { SupabaseColumnType }'
      )
      .replace('export type { Json, JsonIn }\n', LOCAL_JSON)
    const { status, output } = build(module)
    expect(output).toContain('TS2883')
    expect(status).not.toBe(0)
  }, 120_000)
})
