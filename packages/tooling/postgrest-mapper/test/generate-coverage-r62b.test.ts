import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 62, F8 and F9: the strict consumer looks up an order entry for the column of an `order()`: through a
 * `referencedTable` it is the embed's, and a root order may name an embed's column (`channels(id)`). A planning site that
 * loses a candidate the discovery walk recovers leaves the entry missing, and the consumer rejects valid code.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

async function check(app: string) {
  const p = await createTempProject(acquired, { 'src/app.ts': app })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { 'src/db.d.ts': result.text, 'src/helpers.ts': TYPE_HELPERS, 'src/app.ts': app },
    })
    return {
      diagnostics: result.diagnostics,
      warnings: result.warnings,
      errors: [...checked.byFile.values()].flat(),
    }
  } finally {
    p.remove()
  }
}

const HEAD = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient
`

describe('F9: an embedded order a destructured tuple element names', () => {
  const APP = `${HEAD}const [embedded] = ['messages'] as const

export async function load() {
  return await supabase
    .from('users')
    .select('username, messages(id, message)')
    .order('message', { referencedTable: embedded })
}
`
  it('records the order entry of the embed, so the consumer accepts it', async () => {
    const r = await check(APP)
    expect(r.diagnostics).toEqual([])
    expect(r.errors).toEqual([])
    // the option is not proven (`tableStable`): its warning is the one that was always there
    expect(r.warnings).toEqual([
      expect.stringMatching(/^src\/app\.ts:\d+:\d+ escaped-builder: the referencedTable option/),
    ])
  }, 240_000)
})

describe('F8: a root order whose column an object written later holds', () => {
  const APP = `${HEAD}export async function load() {
  const sort = { column: 'id' }
  sort.column = 'channels(id)'
  if (sort.column !== 'channels(id)') return
  return await supabase.from('messages').select('id, channels(id)').order(sort.column)
}
`
  // The guard narrows the column to `channels(id)`, which the consumer looks up and the scanner, reading the initializer,
  // does not plan: the consumer rejects it (a documented precision loss), so the generator must warn at the column.
  it('warns at the column, where the consumer looks up an entry the scanner did not plan', async () => {
    const r = await check(APP)
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([
      expect.stringMatching(/^src\/app\.ts:7:75 escaped-builder: the column of `order` may differ/),
    ])
  }, 240_000)
})
