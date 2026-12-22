import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 52 F3: a namespace key that names several exports (`db[key]` with `key: 'first' | 'second'`) is a candidate set
 * that discovery reads, as it reads a single export. A key the scanner does not prove warns at the key whatever the
 * request is (a star selection and a call with no projection included), and the builders that are recoverable stay planned.
 * The export a namespace member names resolves the same way for a builder (`db[key]`) and for a value (`columns[key]`).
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
    result,
    selects: result.keys.filter((k) => k.startsWith('r|public|')).map((k) => k.slice(9)),
    failures: result.coverage.map(
      (c) => `${relative(p.dir, c.file)}:${c.line}:${c.column} ${c.kind}`
    ),
    warnings: result.warnings.map((w) => w.replace(/: .*/, '')),
  }
}

const SAME = `import { supabase } from '../src/client'
export const first = supabase.from('users')
export const second = supabase.from('users')
`

const DIFFERENT = `import { supabase } from '../src/client'
export const first = supabase.from('users')
export const second = supabase.from('channels')
`

const app = (use: string): string => `import * as db from '../lib/base'
async function load(key: 'first' | 'second') {
${use}
}
await load('first')
`

describe('F3: a key that names several exports', () => {
  it('warns at the key of a star selection whose modifier discards the rows (the witness)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': SAME,
      'src/app.ts': app(`  const q = db[key].select('*')
  q.csv()
  return await q`),
    })
    expect(selects).toEqual([])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:16 escaped-builder'])
  })

  it('plans the projection of a builder both exports name, and warns at the key', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': SAME,
      'src/app.ts': app(`  return await db[key].select('username')`),
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:19 escaped-builder'])
  })

  it('warns at the key of a call with no projection', async () => {
    const { failures, warnings } = await run({
      'lib/base.ts': SAME,
      'src/app.ts': app(`  return await db[key].delete().eq('id', 1)`),
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:19 escaped-builder'])
  })

  it('plans the relation of each export, as a union of relation names does', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': DIFFERENT,
      'src/app.ts': app(`  return await db[key].select('id')`),
    })
    expect(selects).toEqual(['channels|id', 'users|id'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:19 escaped-builder'])
  })

  it('follows none of the exports that are requests, and warns at the key (precision loss)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
export const first = supabase.from('users').select('id')
export const second = supabase.from('users').select('id')
`,
      'src/app.ts': app(`  return await db[key].eq('id', 1)`),
    })
    // Two requests are two builders of the scan, whatever the key holds: neither is followed, and the key warns.
    expect(selects).toEqual([])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:19 escaped-builder'])
  })

  it('keeps the export that is a builder where the other key names nothing', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
export const base = supabase.from('users')
`,
      'src/app.ts': `import * as db from '../lib/base'
declare const key: 'base' | 'other'
await db[key].select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:10 escaped-builder'])
  })

  it('stays quiet for a key that is proven (control)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': SAME,
      'src/app.ts': `import * as db from '../lib/base'
const key = 'first'
await db[key].select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual([])
  })
})

describe('F3: the export a namespace key names, for a value', () => {
  it('discovers the projection that a constant key names', async () => {
    const { selects, failures, warnings } = await run({
      'lib/columns.ts': `export const projection = 'username'\n`,
      'src/app.ts': `import * as columns from '../lib/columns'
import { supabase } from './client'
const key = 'projection'
await supabase.from('users').select(columns[key])
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual([])
  })
})
