import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 62 (alternatives), the findings whose claim is about dispatch, each with a strict consumer:
 * - F1: a hook among the elements of a loop, read through a member, drops `extra` on that iteration (`s119_wide(a)`, the
 *   STRICT named overload, SQL NULL) where the consumer reads `{a, extra}` (the jsonb overload): both key sets are planned
 *   and the value warns;
 * - F3: a defaulted namespace key that now resolves recovers the contents of `extra`, never its presence: `{n}` and
 *   `{n, extra}` stay planned (the explicit type arguments say `extra` is optional);
 * - F4: a held namespace key followed by a property keeps the coverage of an argument the scanner does not read beside
 *   the keys it recovers (`s106_pick()` and `s106_pick(p)`), in both value orders.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

async function generate(files: Record<string, string>) {
  const p = await createTempProject(acquired, files)
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { ...files, 'src/db.d.ts': result.text, 'src/helpers.ts': HELPERS },
    })
    return { result, errors: [...checked.byFile.values()].flat() }
  } finally {
    p.remove()
  }
}

describe('F1: a hook among loop alternatives keeps both dispatch possibilities', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient

export async function load() {
  for (const item of [
    { payload: { label: 'x' } },
    { payload: { toJSON() { return undefined } } },
  ] as const) {
    await supabase.rpc('s119_wide', {
      a: 1,
      extra: item.payload,
    }).throwOnError()
  }
}
`
  it('plans both key sets and warns at the value (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    expect(result.text).toMatch(/s119_wide/)
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /^src\/app\.ts:11:14 escaped-builder: the argument object of s119_wide/
      ),
    ])
  }, 240_000)
})

describe('F3: a defaulted namespace key recovers contents, never presence', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
import * as values from '../lib/values'
declare const supabase: PostgrestClient

const fn = '${FUNCTION}'
type Args = { n: number; extra?: typeof values.payload }

export function load(key: 'payload' = 'payload') {
  return supabase.rpc<typeof fn, Args>(fn, {
    n: 1,
    extra: values[key],
  })
}
export type W = Expect<Equal<Data<ReturnType<typeof load>>, string | number>>
`
  const VALUES = { 'lib/values.ts': "export const payload = { label: 'x' }\n" }

  it('plans {n} and {n, extra} (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP, ...VALUES })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
  }, 240_000)
})

describe('F4: a held key followed by a property keeps the unknown-argument coverage', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import * as values from '../lib/values'
declare const supabase: PostgrestClient

export async function load(single: boolean) {
  const choice = { key: 'many' }
  if (single) choice.key = 'one'
  if (choice.key !== 'one') return
  return await supabase.rpc('s106_pick', values[choice.key].args)
}
`
  it.each([
    [
      'the empty key set (the witness)',
      'export const many = { args: { p: 1 } }\nexport const one = { args: { p: undefined } }\n',
    ],
    [
      'the key set the initializer lacks (reversed)',
      'export const many = { args: { p: undefined } }\nexport const one = { args: { p: 1 } }\n',
    ],
  ])(
    'plans %s',
    async (_what, values) => {
      const { result, errors } = await generate({ 'src/app.ts': APP, 'lib/values.ts': values })
      expect(result.diagnostics).toEqual([])
      expect(errors).toEqual([])
      expect(result.warnings).toEqual([
        expect.stringMatching(
          /^src\/app\.ts:9:42 escaped-builder: the argument object of s106_pick/
        ),
      ])
    },
    240_000
  )
})
