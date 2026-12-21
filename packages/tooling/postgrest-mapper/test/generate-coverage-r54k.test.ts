import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 54, key sets of an rpc call that a strict consumer looks up exactly (`PickCall`), with the application of rounds 43
 * to 52 (`a`, `c`, `d`, `e`, `f`, `h`, `i`, `j` and `k` are typed `number`, `b` and `g` `number | undefined`):
 * - F5: what a resolver finds out about a value warns and moves no key between planning treatments: optional values a
 *   namespace or an import reaches (A) and a `toJSON` a prototype of a prototype holds (B) keep the set {a, c, d, e, f, h};
 * - F6: the held omissions charge only the families no other treatment lists: {a, c, d, e, f, h, i, j, k} is planned.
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

const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const b: number | undefined
declare const c: number
declare const d: number
declare const e: number
declare const f: number
declare const g: number | undefined
declare const h: number
declare const i: number
declare const j: number
declare const k: number
`
const DATA = 'export type W = Expect<Equal<Data<typeof r>, number>>'

/** The reviewed module: two optional values read out of one object that the module reads twice */
const FIELDS = `declare function read(): number | undefined

const pair = { b: read(), g: read() }
export const low = pair.b
export const high = pair.g
`

async function consumer(before: string, args: string, extra: Record<string, string> = {}) {
  const app = `${PRELUDE}${before}
const r = supabase.rpc('${FUNCTION}', ${args})
${DATA}
`
  const p = await createTempProject(acquired, { 'src/app.ts': app, ...extra })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { 'src/db.d.ts': result.text, 'src/helpers.ts': HELPERS, 'src/app.ts': app, ...extra },
    })
    return {
      result,
      diagnostics: [...checked.byFile.values()].flat(),
    }
  } finally {
    p.remove()
  }
}

const HOLDER = 'const holder = { a: c }\nconsole.log(holder)'

describe('F5A: optional values from another module next to a held member', () => {
  it.each([
    [
      'a namespace member named by a constant key',
      "import * as fields from '../lib/fields'\nconst lo = 'low'\nconst hi = 'high'",
      'fields[lo]',
      'fields[hi]',
    ],
    ['a named import', "import { low, high } from '../lib/fields'", 'low', 'high'],
  ])(
    'plans the set that sends a and omits b and g for %s',
    async (_what, imports, lo, hi) => {
      const { result, diagnostics } = await consumer(
        `${imports}\n${HOLDER}`,
        `{ a: holder.a, b: ${lo}, c, d, e, f, g: ${hi}, h }`,
        { 'lib/fields.ts': FIELDS }
      )
      expect(result.diagnostics).toEqual([])
      expect(diagnostics).toEqual([])
      // the holder is read again
      expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
    },
    240_000
  )
})

describe('F5B: a toJSON that a prototype of a prototype holds', () => {
  it('plans the set that sends a while the held members b and g vary, and warns', async () => {
    const { result, diagnostics } = await consumer(
      'const pair = { b, g }',
      '{ a: { __proto__: { __proto__: { toJSON() { return 1 } } } }, b: pair.b, c, d, e, f, g: pair.g, h }'
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F6: an omission another treatment lists is not charged', () => {
  it('plans the set that omits b and g next to an annotated held value', async () => {
    const { result, diagnostics } = await consumer(
      'const holder = { a: d, b, c, d }\nconst hidden: { e: number } = { e }\nconsole.log(hidden)',
      '{ a: holder.a, b: holder.b, c: holder.c, d: holder.d, e: hidden.e, f, g, h, i, j, k }'
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})
