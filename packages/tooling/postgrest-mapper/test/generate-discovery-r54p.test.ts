import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 54, provenance, through the generator. `lib/` is outside the `include` of the project (the generator loads it for
 * import resolution only), `src/` is scanned. Withholding a proof never loses a candidate nor silences a verdict:
 * - F7: a choice of builders that does not join, by a key of a module nobody scans, warns at the use here;
 * - F8: a key that names several exports plans each, and warns at the key; an annotated alias of a conditional plans what
 *   it was written with, and warns;
 * - F9: a destructured `get: true` is planned both ways and warns, where the discarded change is not a finding.
 */
jest.setTimeout(30_000)
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const projects: TempProject[] = []
afterEach(() => {
  for (const p of projects.splice(0)) p.remove()
})

const CLIENT = `export declare const supabase: any\n`

async function run(files: Record<string, string>) {
  const p = await createTempProject(acquired, { 'src/client.ts': CLIENT, ...files })
  projects.push(p)
  const result = await generateDeclarations({
    configFileName: p.configFileName,
    options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
    deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
  })
  return {
    selects: result.keys.filter((k) => k.startsWith('r|public|')).map((k) => k.slice(9)),
    failures: result.coverage.map(
      (c) => `${relative(p.dir, c.file)}:${c.line}:${c.column} ${c.kind}`
    ),
    warnings: result.warnings.map((w) => w.replace(/: .*/, '')),
  }
}

describe('F7: a choice of builders that does not join, by a key nobody scans', () => {
  const BASE = `import { supabase } from '../src/client'
export const first = supabase.from('users').select('*')
export const second = supabase.from('users').select('*')
`
  const chosen = (key: string): string => `import * as db from './base'
declare const flag: boolean
const key = ${key}
export const q = db[key]
`
  const use = `import { q } from '../lib/chosen'
q.csv()
await q
`

  it('warns at each use here (the witness)', async () => {
    const { failures, warnings } = await run({
      'lib/base.ts': BASE,
      'lib/chosen.ts': chosen("flag ? 'first' : 'second'"),
      'src/app.ts': use,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:1 escaped-builder', 'src/app.ts:3:7 escaped-builder'])
  })

  it('warns where a single export is read, as before (control)', async () => {
    const { failures, warnings } = await run({
      'lib/base.ts': BASE,
      'lib/chosen.ts': chosen("'first'"),
      'src/app.ts': use,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:1 escaped-builder', 'src/app.ts:3:7 escaped-builder'])
  })
})

describe('F8: the exports a key names, and an annotated alias', () => {
  const COLUMNS = `export const compact = 'username'\nexport const full = 'username,status'\n`

  it('plans the projection of each export the key names, and warns at the key (the witness)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/columns.ts': COLUMNS,
      'src/app.ts': `import * as columns from '../lib/columns'
import { supabase } from './client'
export async function load(key: 'compact' | 'full') {
  return await supabase.from('users').select(columns[key]).throwOnError()
}
`,
    })
    expect(selects).toEqual(['users|username', 'users|username,status'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:4:54 escaped-builder'])
  })

  it('plans the projection and the star of an annotated conditional alias, and warns', async () => {
    const { selects, failures, warnings } = await run({
      'src/app.ts': `import { supabase } from './client'
export async function load(compact: boolean) {
  const columns: 'username' | undefined = compact ? 'username' : undefined
  return await supabase.from('users').select(columns).throwOnError()
}
`,
    })
    // the star is the default selection: nothing of it to declare
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:4:46 escaped-builder'])
  })
})

describe('F9: a destructured literal get', () => {
  const app = (read: string): string => `import { supabase } from './client'
export async function load() {
  ${read}
  const q = supabase.rpc('function_returning_row', {}, { get: read }).select('*', { head: true })
  q.csv()
  return await q
}
`

  it('warns at the options and reports no discarded change (the witness)', async () => {
    const { failures, warnings } = await run({
      'src/app.ts': app('const { read } = { read: true } as const'),
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:4:56 escaped-builder'])
  })

  it('keeps the finding of a get that is no literal (control)', async () => {
    const { failures, warnings } = await run({
      'src/app.ts': app('declare const config: { read: boolean }\n  const { read } = config'),
    })
    expect(failures).toEqual(['src/app.ts:6:5 discarded-widening'])
    expect(warnings).toEqual([])
  })
})
