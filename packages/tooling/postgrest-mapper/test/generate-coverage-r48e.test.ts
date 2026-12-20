import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 48, key sets of an rpc call that a strict consumer looks up exactly (`PickCall`), with the eight-key application of
 * rounds 43 and 45 (the consumer's key set when `b` and `g` are absent is {a, c, d, e, f, h}: `a`, `c`, `d`, `e`, `f` and
 * `h` are typed `number`, `b` and `g` `number | undefined`).
 * - F4: which keys the key sets of the earlier treatment fix does not depend on the syntax that reaches the held source: an
 *   annotated holder (`holder.a`), and a value read through an alias (`const value = hidden.b`) plan the set;
 * - F5: a colon-form `__proto__` is a key the consumer's types name and no own key: both key sets are planned and the use
 *   warns, where the consumer's types and the request may select different overloads, also at the enumeration bound.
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
`
const DATA = 'export type W = Expect<Equal<Data<typeof r>, number>>'

async function consumer(app: string) {
  const result = await generateResult(acquired, app)
  const checked = typecheckConsumer({
    files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': app },
  })
  return {
    result,
    db: checked.byFile.get('db.d.ts') ?? [],
    app: checked.byFile.get('app.ts') ?? [],
  }
}

describe('F4: the held keys do not depend on the syntax that reaches the source', () => {
  const call = (before: string, a: string, b: string): string => `${PRELUDE}${before}
const r = supabase.rpc('${FUNCTION}', { a: ${a}, b: ${b}, c, d, e, f, g, h })
${DATA}
`

  it.each([
    [
      'an annotated holder',
      'const holder: { a: number } = { a: c }\nconsole.log(holder)',
      'holder.a',
    ],
    ['an unannotated holder', 'const holder = { a: c }\nconsole.log(holder)', 'holder.a'],
  ])(
    'plans the key set of the strict consumer for %s',
    async (_what, before, a) => {
      const { result, db, app } = await consumer(call(before, a, 'b'))
      expect(result.diagnostics).toEqual([])
      expect(db).toEqual([])
      expect(app).toEqual([])
      expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
    },
    240_000
  )

  it('plans it when another key is read out of an annotated source through an alias', async () => {
    const { result, db, app } = await consumer(
      call(
        `const holder = { a: c }
console.log(holder)
const hidden: { b: number | undefined } = { b }
console.log(hidden)
const value = hidden.b`,
        'holder.a',
        'value'
      )
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('plans it when both keys are read out of annotated sources', async () => {
    const { result, db, app } = await consumer(
      call(
        `const holder: { a: number } = { a: c }
console.log(holder)
const hidden: { b: number | undefined } = { b }
console.log(hidden)
const value = hidden.b`,
        'holder.a',
        'value'
      )
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F5: a colon-form __proto__ among the keys', () => {
  it('plans both key sets and warns where they select different overloads', async () => {
    const app = `${PRELUDE}
const args = { __proto__: null, n: 1 }
const r = supabase.rpc('${FUNCTION}', args)
export type W = Expect<Equal<Data<typeof r>, number>>
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    // the own keys: the request is `{"n":1}`, the named overload; the types read `__proto__` too, the unnamed one
    expect(result.text).toMatch(/keys: 'n'\n/)
    expect(result.text).toMatch(/keys: '__proto__' \| 'n'\n/)
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('keeps the fixed key at the enumeration bound', async () => {
    const app = `${PRELUDE}
const r = supabase.rpc('${FUNCTION}', { __proto__: null, b, c, d, e, f, g, h })
${DATA}
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})
