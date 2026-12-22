import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 42: a request created in a module the scan does not walk (`lib/` is outside the `include` of the project) from
 * a relation name read out of an object that something else holds. Every warning lands in the scanned file, at the use
 * of the imported request (a request made in another file is not traced there), never at an offset of the other file.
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

const HELD_REQUEST = `import { supabase } from '../src/client'
const config = { table: 'users' } as const
Object.assign(config, { table: 'channels' })
export const q = supabase.from(config.table).select('username')
`

describe('a request created in an unscanned module from a held relation name', () => {
  it('warns only in the scanned file, at the use', async () => {
    const { result, selects, failures } = await run({
      'lib/q.ts': HELD_REQUEST,
      'src/app.ts': `import { q } from '../lib/q'
await q
`,
    })
    // the select of an unscanned module is not planned; the use warns, which is what the request needs
    expect(selects).toEqual([])
    expect(failures).toEqual([])
    expect(result.warnings.map((w) => w.replace(/: .*/, ''))).toEqual([
      'src/app.ts:2:7 escaped-builder',
    ])
  })
})
