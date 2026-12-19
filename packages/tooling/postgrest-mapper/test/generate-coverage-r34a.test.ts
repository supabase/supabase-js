import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 34, the evidence of an argument object. The keys of an rpc `args` object are planned as the literal writes them
 * even where something may change the object before the request sends it, and a `match` object that may have changed
 * is not an empty filter.
 * - F1: `match(filters)` of an object that was filled in first changes the request, like any other filter.
 * - F3: an object that is read again is still the call the strict consumer asks for.
 * - F4: a harmless read of an argument object is a warning at the argument, never a finding that fails the run.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** The generated result for `body`, written in a function of `supabase` whose body starts on line 3 */
async function generate(body: string, params = 'name: string') {
  const source = `declare const supabase: any
export async function f(${params}) {
${body}
}
`
  const result = await generateResult(acquired, source)
  return {
    findings: result.coverage.map((c) => `${c.line} ${c.kind}`),
    warnings: result.warnings,
  }
}

describe('F1: a match object that may have changed before the call', () => {
  it('is a warning (round 36, no longer a finding) when a property is added to it first', async () => {
    const { findings, warnings } = await generate(`  const filters = {}
  Object.assign(filters, { username: 'missing' })
  const q = supabase.rpc('function_returning_row')
  q.match(filters)
  await q.throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:6:\d+ escaped-builder: /)])
  }, 120_000)

  it('is no change while it is the empty literal, nothing else reads it', async () => {
    const { findings, warnings } = await generate(`  const filters = {}
  const q = supabase.rpc('function_returning_row')
  q.match(filters)
  await q.throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

describe('F3: an argument object that is read again', () => {
  // the project's only call of the function: `{ n, extra }` selects the unnamed jsonb overload, and the strict consumer
  // asks for that key set, which no declared parameter name generates
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare function use(value: unknown): void
const args = { n: 1, extra: 2 }
const result = supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', args)
use(args.extra)
export type W = Expect<Equal<Data<typeof result>, number>>
`

  it('is planned for its keys, with a warning at the argument', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    expect(result.text).toMatch(/keys: 'extra' \| 'n'\n\s+method: 'POST'/)
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
    expect(result.coverage).toEqual([])
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /app\.ts:6:\d+ escaped-builder: the argument object of polymorphic_function_with_named_and_unnamed_jsonb may change/
      ),
    ])
  }, 240_000)
})

describe('F4: a harmless read of an argument object', () => {
  it('is a warning for a GET request that sent it before the read', async () => {
    const { findings, warnings } = await generate(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args, { get: true })
  q.limit(1)
  await q
  console.log(args.p)`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: the argument object of s106_pick may change/),
    ])
  }, 120_000)

  it('is a warning for a POST request that ran before the read', async () => {
    const { findings, warnings } = await generate(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args)
  q.limit(1)
  await q
  console.log(args.p)`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: the argument object of s106_pick may change/),
    ])
  }, 120_000)

  it('is not even a warning for a name that another function reuses', async () => {
    const { findings, warnings } = await generate(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args)
  q.limit(1)
  await q
  const other = (args: { p: number }) => args.p
  return other`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})

describe('F8: an argument object that is changed before the request runs', () => {
  it('is a warning, with or without an operation that is discarded', async () => {
    const { findings, warnings } = await generate(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args).limit(0)
  Object.assign(args, { p: undefined })
  const { data } = await q.throwOnError()
  return data`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: the argument object of s106_pick may change/),
    ])
  }, 120_000)
})
