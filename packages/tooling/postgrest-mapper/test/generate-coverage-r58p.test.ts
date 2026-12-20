import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 58, F4: the object a held key names is the contents of an rpc argument, never the presence of the property that
 * holds it (`classify`, `recover`). `extra: values[choice.key]` is written next to the sure key `n`, and the explicit
 * type arguments say `extra` is optional: a strict consumer enumerates both key sets, `{n}` (the named overload, text)
 * and `{n, extra}` (the unnamed jsonb overload, integer). Both have to be planned, though the held key is recovered.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'

const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
import * as values from '../lib/values'
declare const supabase: PostgrestClient

const choice = { key: 'payload' } as const
console.log(choice)

const fn = '${FUNCTION}'
type Args = { n: number; extra?: typeof values.payload }

const r = supabase.rpc<typeof fn, Args>(fn, {
  n: 1,
  extra: values[choice.key],
})
export type W = Expect<Equal<Data<typeof r>, string | number>>
`
const VALUES = { 'lib/values.ts': "export const payload = { label: 'x' }\n" }

describe('F4: a held key recovers the contents of the argument, not the presence of its property', () => {
  it('plans the key set without the property that holds the object a held key names', async () => {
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
          'src/helpers.ts': HELPERS,
          'src/app.ts': APP,
          ...VALUES,
        },
      })
      expect(result.diagnostics).toEqual([])
      expect([...checked.byFile.values()].flat()).toEqual([])
      // the explicit type arguments of the call, and the member a held key names (14:10): both are warned at, as before
      expect(result.warnings).toEqual([
        expect.stringMatching(/^src\/app\.ts:12:45 escaped-builder: the explicit type arguments/),
        expect.stringMatching(/^src\/app\.ts:14:10 escaped-builder: the argument object of /),
      ])
    } finally {
      p.remove()
    }
  }, 240_000)
})
