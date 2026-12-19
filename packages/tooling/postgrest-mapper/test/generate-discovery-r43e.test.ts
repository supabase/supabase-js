import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 43 F6: a held relation name of a builder reached through a namespace import, and the evidence of a defining
 * module that the scan walks. `lib/` is outside the `include` of the project (the generator loads it for import
 * resolution only), `src/` is scanned.
 * - (a) `db.base` of `import * as db` resolves through the module graph as the named import `base` does, and so does an
 *   exported request created in the module;
 * - (b) the defining file warns at the held name; the request made from it in the consuming file is a warned request, so
 *   the select that does not resolve there is not a failure, with no second warning text.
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

const HELD = (client: string, tail: string): string => `import { supabase } from '${client}'
const config = { table: 'users' } as const
Object.assign(config, { table: 'channels' })
${tail}
`
const HELD_BASE = (client: string): string =>
  HELD(client, `export const base = supabase.from(config.table)`)
const HELD_REQUEST = (client: string): string =>
  HELD(client, `export const q = supabase.from(config.table).select('username')`)

describe('F6 (a): a namespace import of a builder from an unwalked module', () => {
  it('warns at the use that creates the request', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': HELD_BASE('../src/client'),
      'src/app.ts': `import * as db from '../lib/base'
await db.base.select('username')
await db.base.update({ x: 1 })
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder', 'src/app.ts:3:7 escaped-builder'])
  })

  it('warns at the use of an exported request created from a held name', async () => {
    const { failures, warnings } = await run({
      'lib/q.ts': HELD_REQUEST('../src/client'),
      'src/app.ts': `import * as db from '../lib/q'
await db.q
`,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })

  it('stays quiet for a namespace member that is a primitive table name (control)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
export const TABLE = 'users'
export const base = supabase.from(TABLE)
`,
      'src/app.ts': `import * as db from '../lib/base'
await db.base.select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual([])
  })
})

describe('F6 (b): a defining module that the scan walks', () => {
  it('warns once, in the defining file, and the local request is a warned one', async () => {
    const { failures, warnings } = await run({
      'src/lib/base.ts': HELD_BASE('../client'),
      'src/app.ts': `import { base } from './lib/base'
export async function f(columns: string) {
  return await base.select(columns)
}
`,
    })
    expect(failures).toEqual([])
    expect(warnings.filter((w) => w.startsWith('src/app.ts'))).toEqual([])
    expect(warnings.filter((w) => w.startsWith('src/lib/base.ts'))).toContainEqual(
      expect.stringMatching(/^src\/lib\/base\.ts:4:\d+ escaped-builder$/)
    )
  })

  it('does the same through a namespace import', async () => {
    const { failures } = await run({
      'src/lib/base.ts': HELD_BASE('../client'),
      'src/app.ts': `import * as db from './lib/base'
export async function f(columns: string) {
  return await db.base.select(columns)
}
`,
    })
    expect(failures).toEqual([])
  })

  it('keeps the failure when the defining module holds nothing (control)', async () => {
    const { failures, warnings } = await run({
      'src/lib/base.ts': `import { supabase } from '../client'
const config = { table: 'users' } as const
export const base = supabase.from(config.table)
`,
      'src/app.ts': `import { base } from './lib/base'
export async function f(columns: string) {
  return await base.select(columns)
}
`,
    })
    expect(failures).toEqual(['src/app.ts:3:28 unresolved-select'])
    // (the exported builder warns for itself, as it always has: that is not about the name)
    expect(warnings.filter((w) => w.startsWith('src/app.ts'))).toEqual([])
  })
})
