import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 50, key sets of an rpc call that a strict consumer looks up exactly (`PickCall`), with the eight-key application of
 * rounds 43 to 48 (the consumer's key set when `b` and `g` are absent is {a, c, d, e, f, h}: `a`, `c`, `d`, `e`, `f` and
 * `h` are typed `number`, `b` and `g` `number | undefined`).
 * - F2: the key sets the earlier treatments planned stay planned: two optional fields read out of one annotated holder
 *   (one of three held keys sent), a getter and a prototype setter, whose proof is withheld and whose fixed data properties
 *   stay fixed for planning;
 * - F7: those treatments are bounded: an ordinary-sized payload (six parameters and fifteen fields of one reused object)
 *   needs the consumer's lookup of the whole call, whose tuple stays under TypeScript's limit of a thousand steps;
 * - F6: a numeric own key is a key of the request that the consumer's types do not name: both key sets are planned and the
 *   use warns, so a consumer that does not name it finds a plan;
 * - F9: a serialization hook behind a prototype setter, and a function among the alternatives of a conditional, warn.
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

/** How many calls the generated module lists (one line `keys:` each), the length of the tuple the consumer walks */
const calls = (text: string): number => text.match(/\n\s+keys: /g)?.length ?? 0

describe('F2: the key sets a strict consumer reads that an earlier treatment planned', () => {
  it('plans the set that sends one of three held keys (two optional fields of one holder)', async () => {
    const app = `${PRELUDE}const holder = { a: c }
console.log(holder)
const hidden: { b: number | undefined; g: number | undefined } = { b, g }
const r = supabase.rpc('${FUNCTION}', { a: holder.a, b: hidden.b, c, d, e, f, g: hidden.g, h })
${DATA}
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('plans it for an object with a getter', async () => {
    const app = `${PRELUDE}const r = supabase.rpc('${FUNCTION}', { a: 1, b, c, d, e, f, g, get h() { return 1 } })
${DATA}
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    // the getter may add a key (round 52, F2)
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('plans it for an object with a prototype setter', async () => {
    const app = `${PRELUDE}const r = supabase.rpc('${FUNCTION}', { __proto__: null, a: 1, b, c, d, e: 1, f, g, h })
${DATA}
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F7: the treatments are bounded', () => {
  // six parameters and fifteen fields of one reused object, all typed `number`: the consumer sends all twenty-one keys
  const FIELDS = 'ghijklmnopqrstu'.split('')
  const ALL = ['a', 'b', 'c', 'd', 'e', 'f', ...FIELDS]

  it('looks up the whole call without exceeding the limit of the consumer', async () => {
    const app = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
export function run(${ALL.map((k) => `${k}: number`).join(', ')}) {
  const holder = { ${FIELDS.join(', ')} }
  console.log(holder)
  return supabase.rpc('${FUNCTION}', { a, b, c, d, e, f, ${FIELDS.map((k) => `${k}: holder.${k}`).join(', ')} })
}
export type W = Expect<Equal<Data<ReturnType<typeof run>>, number>>
`
    const { result, db, app: used } = await consumer(app)
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    // the builder is returned from an exported function, and the reused object may change before the request is sent
    expect(result.warnings).toEqual([
      expect.stringMatching(/escaped-builder: /),
      expect.stringMatching(/escaped-builder: .*may change/),
    ])
    // the base listed about 150 calls
    expect(calls(result.text)).toBeLessThan(330)
  }, 240_000)
})

describe('F6: a numeric own key', () => {
  const app = (before: string) => `${PRELUDE}${before}
const args = { n: 1, 0: 2 }
const r = supabase.rpc('${FUNCTION}', args)
`

  it('plans the key sets the consumer reads and the request sends, and warns (both calls present)', async () => {
    const {
      result,
      db,
      app: used,
    } = await consumer(app(`const first = supabase.rpc('${FUNCTION}', { n: 1 })`))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    // the request sends `{"0":2,"n":1}`, the unnamed overload; the types name `n` only, the named one
    expect(result.text).toMatch(/keys: '0' \| 'n'\n/)
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)

  it('finds a plan for the key set the consumer reads where nothing else plans it', async () => {
    const { result, db, app: used } = await consumer(app(''))
    expect(result.diagnostics).toEqual([])
    expect(db).toEqual([])
    expect(used).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})

describe('F9: a serialization hook or a function that a value may hold', () => {
  it.each([
    ['a prototype setter that holds a toJSON', '{ __proto__: { toJSON() { return undefined } } }'],
    ['a function among the alternatives of a conditional', 'enabled ? () => 1 : 2'],
  ])(
    'warns for %s',
    async (_what, value) => {
      const app = `${PRELUDE}declare const enabled: boolean
const r = supabase.rpc('${FUNCTION}', { n: 1, extra: ${value} })
`
      const result = await generateResult(acquired, app)
      expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
    },
    240_000
  )
})
