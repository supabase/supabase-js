import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 41 F8: a relation builder imported from a module the scan does not walk (`lib/` is outside the `include` of the
 * project, the generator loads it for import resolution only). A relation name read out of an object that something
 * else holds warns where the request is created, in the scanned file; where both files are scanned, the file that
 * defines the builder warns at the name and the use adds nothing.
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
  }
}

const HELD_BASE = (client: string): string => `import { supabase } from '${client}'
const config = { table: 'users' } as const
Object.assign(config, { table: 'channels' })
export const base = supabase.from(config.table)
`

describe('a held relation name of a builder imported from an unscanned module', () => {
  it('warns at the use that creates the request (the witness)', async () => {
    const { result, selects, failures } = await run({
      'lib/base.ts': HELD_BASE('../src/client'),
      'src/app.ts': `import { base } from '../lib/base'
await base.select('username')
await base.update({ x: 1 })
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(result.warnings.map((w) => w.replace(/: .*/, ''))).toEqual([
      'src/app.ts:2:7 escaped-builder',
      'src/app.ts:3:7 escaped-builder',
    ])
  })

  it('warns once, in the defining file, when both files are scanned', async () => {
    const { result, selects, failures } = await run({
      'src/lib/base.ts': HELD_BASE('../client'),
      'src/app.ts': `import { base } from './lib/base'
await base.select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    // (the exported builder warns for itself, as it always has: that is not about the name)
    const names = result.warnings.filter((w) => w.includes('read out of an object'))
    expect(names.map((w) => w.replace(/: .*/, ''))).toEqual([
      'src/lib/base.ts:4:35 escaped-builder',
    ])
  })

  it('stays quiet for an imported primitive table name (control)', async () => {
    const { result, selects, failures } = await run({
      'lib/base.ts': `import { supabase } from '../src/client'
export const TABLE = 'users'
export const base = supabase.from(TABLE)
`,
      'src/app.ts': `import { base } from '../lib/base'
await base.select('username')
`,
    })
    expect(selects).toEqual(['users|username'])
    expect(failures).toEqual([])
    expect(result.warnings).toEqual([])
  })
})
