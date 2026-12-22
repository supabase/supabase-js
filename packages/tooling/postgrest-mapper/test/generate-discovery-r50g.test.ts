import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 50 F5: the export a namespace member names is a candidate that discovery reads (`resolveStrings`), whether or not
 * the key is a constant the scanner proves. A key that is not proven warns, apart from what the builder it reaches says:
 * `lib/` is outside the `include` of the project (the generator loads it for import resolution only), `src/` is scanned.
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

const CHOSEN = `import { supabase } from '../src/client'
export const base = supabase.from('users')
`

describe('F5: a key that a typed or imported constant names', () => {
  it('discovers the export a typed constant names and warns at the key (the witness)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/app.ts': `import * as db from '../lib/base'
const key: 'base' = 'base'
await db[key].select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:10 escaped-builder'])
  })

  it('discovers the export a parameter of a literal type names', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/app.ts': `import * as db from '../lib/base'
async function load(key: 'base') {
  return await db[key].select('username')
}
await load('base')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:19 escaped-builder'])
  })

  it('warns at the key of a star selection, which plans nothing of its own (the finding)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/app.ts': `import * as db from '../lib/base'
const key: 'base' = 'base'
await db[key].select('*')
`,
    })
    expect(selects).toEqual([])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:10 escaped-builder'])
  })

  it('discovers the export a key of another module names, and warns at the key', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/keys.ts': `export const key = 'base' as const\n`,
      'src/app.ts': `import * as db from '../lib/base'
import { key } from './keys'
await db[key].select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:10 escaped-builder'])
  })

  it('warns at the use where the key is read in a module that the scan does not walk', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'lib/mid.ts': `import * as db from './base'
const key: 'base' = 'base'
export const mid = db[key]
`,
      'src/app.ts': `import { mid } from '../lib/mid'
await mid.select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })

  it('keeps the warning of the key apart from the one of the builder it reaches', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
function chooseTable() { return 'users' as const }
export const base = supabase.from(chooseTable())
`,
      'src/app.ts': `import * as db from '../lib/base'
const key: 'base' = 'base'
await db[key].select('*')
`,
    })
    expect(selects).toEqual([])
    expect(failures).toEqual([])
    expect([...warnings].sort()).toEqual([
      'src/app.ts:3:10 escaped-builder',
      'src/app.ts:3:7 escaped-builder',
    ])
  })

  it('stays quiet for a key that is proven and a builder that resolves (control)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/app.ts': `import * as db from '../lib/base'
const key = 'base'
await db[key].select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual([])
  })

  it('plans the export a key that may name several exports names, and warns at the key', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': CHOSEN,
      'src/app.ts': `import * as db from '../lib/base'
declare const key: 'base' | 'other'
await db[key].select('username')
`,
    })
    // round 52 F3: the one candidate that is a builder is recovered (it was an unconnected select), and the key warns
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:3:10 escaped-builder'])
  })
})
