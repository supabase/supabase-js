import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 45 F9: a builder or request of a module the scan does not walk (`lib/` is outside the `include` of the project,
 * the generator loads it for import resolution only, `src/` is scanned), reached through a namespace import.
 * - (a) a key that a transparent wrapper hides (`db['base' as const]`) names the export as `db.base` does;
 * - (b) a request whose relation name does not resolve, or is held, is no use that stays silent: the evidence of the
 *   foreign request does not depend on the name resolving.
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

const HELD_BASE = `import { supabase } from '../src/client'
const config = { table: 'users' } as const
Object.assign(config, { table: 'channels' })
export const base = supabase.from(config.table)
`

describe('F9 (a): a key behind a transparent wrapper', () => {
  it.each([
    "db['base' as const]",
    "db['base' as const]!",
    "(db['base' satisfies string] as typeof db.base)",
  ])('names the export as db.base does: %s', async (member) => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': HELD_BASE,
      'src/app.ts': `import * as db from '../lib/base'
await ${member}.select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })
})

describe('F9 (b): a request of an unwalked module whose relation name is not a name', () => {
  const HELD_TABLES = (from: string): string => `import { supabase } from '../src/client'
const tables = ['users'] as const
Object.assign(tables, ['channels'])
export const q = supabase.from(${from}).select('username')
`

  it('warns at the use where the name is read out of a held array', async () => {
    const { failures, warnings } = await run({
      'lib/q.ts': HELD_TABLES('tables.at(0)!'),
      'src/app.ts': `import * as db from '../lib/q'
await db.q
`,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })

  it('warns at the use where the name is a value the scan does not see', async () => {
    const { failures, warnings } = await run({
      'lib/q.ts': `import { supabase } from '../src/client'
declare const name: string
export const q = supabase.from(name).select('username')
`,
      'src/app.ts': `import * as db from '../lib/q'
await db.q
`,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })
})
