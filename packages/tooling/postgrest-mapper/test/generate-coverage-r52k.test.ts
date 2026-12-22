import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 52, key sets of an rpc call that a strict consumer looks up exactly (`PickCall`), with the application of rounds 43
 * to 50 (`a`, `c`, `d`, `e`, `f`, `h` and `i` are typed `number`, `b` and `g` `number | undefined`). Each planning
 * treatment carries its own decision per key (sent, absent or varying):
 * - F4: a numeric key written `undefined` (A), a primitive copied out of an object with a method (B) and a key written
 *   `undefined` in an object with a getter (C) are planned as written, so the sets the earlier treatments planned stay;
 * - F5: each held key is planned absent next to the keys that vary, charged for the sets it adds only: the nine-field
 *   holder read three times keeps {a, c, d, e, f, h, i};
 * - F2: an argument object with an accessor keeps its planned sets and warns (the accessor may add a key).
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
`
const DATA = 'export type W = Expect<Equal<Data<typeof r>, number>>'

async function consumer(before: string, args: string) {
  const app = `${PRELUDE}${before}
const r = supabase.rpc('${FUNCTION}', ${args})
${DATA}
`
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

describe('F4: each planning treatment keeps its fixed and absent keys', () => {
  it('A: plans a numeric key written undefined as absent, and warns for it', async () => {
    const { result, db, app } = await consumer('', '{ 0: undefined, b, c, d, e, f, g, h }')
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('B: plans a primitive copied out of an object with a method as sent', async () => {
    const { result, db, app } = await consumer(
      "const config = { a: 1, describe() { return 'configuration' } }",
      '{ a: config.a, b, c, d, e, f, g, h }'
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([])
  }, 240_000)

  it('C: plans a key written undefined in an object with a getter as absent', async () => {
    const { result, db, app } = await consumer(
      '',
      '{ a: undefined, b, c, d, e, f, g, get h() { return 1 } }'
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    // the getter may add a key (F2)
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F5: each held key absent next to the keys that vary', () => {
  it('plans the set of the nine-field holder read three times', async () => {
    const { result, db, app } = await consumer(
      'const holder = { a: d, b, c }',
      '{ a: holder.a, b: holder.b, c: holder.c, d, e, f, g, h, i }'
    )
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(app).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})
