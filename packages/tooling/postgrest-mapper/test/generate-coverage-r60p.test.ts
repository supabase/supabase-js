import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 60, F3: an rpc argument recovered through a held namespace key keeps the coverage of an argument the scanner
 * does not read, alongside the keys of the object it recovers. The key narrows to `one` by control flow: the consumer
 * calls `s106_pick` with the keys of `values.one`, which the recovered object (`values.many`, the initializer) does not
 * tell. With `{ p: undefined }` the SDK sends no key (`s106_pick()`), with `{ p: 1 }` the key `p` (`s106_pick(p)`):
 * either is planned, whichever object the key was initialized with.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import * as values from '../lib/values'
declare const supabase: PostgrestClient

export async function load(single: boolean) {
  const choice = { key: 'many' }
  if (single) choice.key = 'one'
  if (choice.key !== 'one') return
  return await supabase.rpc('s106_pick', values[choice.key])
}
`

describe('F3: a held key keeps every key set the argument may hold planned', () => {
  it.each([
    [
      'the empty key set (the witness)',
      'export const many = { p: 1 }\nexport const one = { p: undefined }\n',
    ],
    [
      'the key set the initializer lacks (reversed)',
      'export const many = { p: undefined }\nexport const one = { p: 1 }\n',
    ],
  ])(
    'plans %s',
    async (_what, values) => {
      const VALUES = { 'lib/values.ts': values }
      const p = await createTempProject(acquired, { 'src/app.ts': APP, ...VALUES })
      try {
        const result = await generateDeclarations({
          configFileName: p.configFileName,
          options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
        const checked = typecheckConsumer({
          files: {
            'src/db.d.ts': result.text,
            'src/helpers.ts': TYPE_HELPERS,
            'src/app.ts': APP,
            ...VALUES,
          },
        })
        expect(result.diagnostics).toEqual([])
        expect([...checked.byFile.values()].flat()).toEqual([])
        expect(result.warnings).toEqual([
          expect.stringMatching(
            /^src\/app\.ts:9:42 escaped-builder: the argument object of s106_pick/
          ),
        ])
      } finally {
        p.remove()
      }
    },
    240_000
  )
})
