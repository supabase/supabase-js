import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 48 F7: a builder of a module the scan does not walk (`lib/` is outside the `include` of the project, the generator
 * loads it for import resolution only, `src/` is scanned), reached through a namespace import.
 * - (a) a bare builder whose relation name does not resolve: the request made from it here carries that evidence, and
 *   warns where it is created, as one whose name is held does;
 * - (b) a key that a constant names (`db[key]` of `const key = 'base'`) names the export as `db.base` does, so the
 *   relation is discovered and its warning kept.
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

describe('F7 (a): a bare builder of an unwalked module whose relation name does not resolve', () => {
  const UNRESOLVED = (from: string): string => `import { supabase } from '../src/client'
declare const name: string
const tables = ['users'] as const
Object.assign(tables, ['channels'])
export const base = supabase.from(${from})
`

  it.each(['name', 'tables.at(0)!'])(
    'warns where the local select creates the request: from(%s)',
    async (from) => {
      const { failures, warnings } = await run({
        'lib/base.ts': UNRESOLVED(from),
        'src/app.ts': `import * as db from '../lib/base'
await db.base.select('*')
`,
      })
      expect(failures).toEqual([])
      expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
    }
  )

  it('warns for a named import of the builder, and for a select of columns', async () => {
    const { failures, warnings } = await run({
      'lib/base.ts': UNRESOLVED('name'),
      'src/app.ts': `import { base } from '../lib/base'
await base.select('username')
`,
    })
    expect(failures).toEqual([])
    expect(warnings).toEqual(['src/app.ts:2:7 escaped-builder'])
  })

  it('stays quiet for a builder whose name resolves (control)', async () => {
    const { selects, failures, warnings } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
export const base = supabase.from('users')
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

describe('F7 (b): a key that a constant names', () => {
  const HELD_BASE = `import { supabase } from '../src/client'
const config = { table: 'users' } as const
Object.assign(config, { table: 'channels' })
export const base = supabase.from(config.table)
`

  it.each(["const key = 'base'", "const alias = 'base'\nconst key = alias"])(
    'names the export as db.base does: %s',
    async (declaration) => {
      const { selects, failures, warnings } = await run({
        'lib/base.ts': HELD_BASE,
        'src/app.ts': `import * as db from '../lib/base'
${declaration}
await db[key].select('username')
`,
      })
      expect(selects).toEqual(['users|username'])
      expect(failures).toEqual([])
      expect(warnings).toEqual([expect.stringMatching(/^src\/app\.ts:\d+:7 escaped-builder$/)])
    }
  )
})
