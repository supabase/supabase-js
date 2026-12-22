import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 45, key sets of an rpc call that a strict consumer looks up exactly (`PickCall`). The fixture of round 43 F3
 * (`generate-coverage-r43e`) varies eight keys, and the consumer's key set when `b` and `g` are absent is
 * {a, c, d, e, f, h}: `a`, `c`, `d`, `e`, `f` and `h` are typed `number`, `b` and `g` `number | undefined`.
 * - F6: the key sets that the earlier treatment planned stay planned where the value of `a` is held (`holder.a`) and
 *   where a serialization hook (`toJSON`) or an annotated source makes another key uncertain;
 * - F7: the same sets are planned for a select the scanner reaches only through a helper (the fallback projections);
 * - F11: a colon-form `__proto__` is a key the consumer's types name, and no own key: both key sets are planned.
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
const holder = { a: c }
console.log(holder)
`

/** The eight-key call with `a` and `b` as written, and what follows it */
const call = (a: string, b: string, tail: string, before = ''): string => `${PRELUDE}${before}
const r = supabase.rpc('${FUNCTION}', { a: ${a}, b: ${b}, c, d, e, f, g, h })
${tail}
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

describe('F6: the key sets of the earlier treatment stay planned', () => {
  it('plans them for a value with a toJSON method (a fixed key before)', async () => {
    const { result, db, app } = await consumer(call('{ toJSON() { return 1 } }', 'b', DATA))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('plans them for a value with a toJSON data property', async () => {
    const { result, db, app } = await consumer(call('{ toJSON: 1 }', 'b', DATA))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('plans them when another key is read out of an annotated held source', async () => {
    const { result, db, app } = await consumer(
      call(
        'holder.a',
        'hidden.b',
        DATA,
        'const hidden: { b: number | undefined } = { b }\nconsole.log(hidden)'
      )
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F7: a select the scanner reaches through a helper', () => {
  it('is planned for the key sets of the call', async () => {
    const { result, db, app } = await consumer(
      call(
        'holder.a',
        'b',
        `function project(builder: typeof r) {
  return builder.select('pgrst_scalar')
}
export const projected = project(r)
${DATA}`
      )
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toContainEqual(expect.stringMatching(/unconnected-select: /))
  }, 240_000)
})

describe('F11: a colon-form __proto__ among the keys', () => {
  const proto = (value: string): string => `${PRELUDE}
const args = { __proto__: ${value}, n: 1, extra: 2 }
const r = supabase.rpc('${FUNCTION}', args)
${DATA}
`

  it('plans the key set the consumer reads, and the own keys the runtime sends', async () => {
    const { result, db, app } = await consumer(proto('null'))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    // round 48 (F5): the types name `__proto__` and the request sends none, the use warns whether or not the overloads agree
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
    // the own keys: the request is `{"n":1,"extra":2}`, the unnamed jsonb overload
    expect(result.text).toMatch(/keys: 'extra' \| 'n'\n/)
    expect(result.text).toMatch(/keys: '__proto__' \| 'extra' \| 'n'\n/)
  }, 240_000)

  it('warns for a prototype that may carry a serialization hook', async () => {
    const { result, db, app } = await consumer(proto('{ toJSON() { return {} } }'))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})
