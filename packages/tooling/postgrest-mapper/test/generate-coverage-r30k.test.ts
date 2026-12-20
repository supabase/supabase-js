import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * A discarded root operation of a held rpc builder is graded against the key sets the SDK can serialize, not the keys
 * written: it drops a key whose value is `undefined` from the request, so the call dispatches to the overload without
 * it. `s106_pick()` answers with one row, `s106_pick(p)` with a set (migration 106): `limit(0)` turns the row of the
 * first into a null response (`GET /rpc/s106_pick?limit=0` answers `null`).
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** `<line> <kind>` of every finding that fails the run for `body`, written in a function of `supabase` */
async function findings(body: string): Promise<string[]> {
  return (await run(body)).findings
}

/** the findings and the warnings of `body`, written in a function of `supabase` */
async function run(body: string): Promise<{ findings: string[]; warnings: string[] }> {
  const source = `declare const supabase: any
export async function f(name: string) {
${body}
}
`
  const { coverage, warnings } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings }
}

const OVERLOADED = 'postgrest_resolvable_with_override_function'

describe('a key whose value is undefined', () => {
  it('is not sent: the call dispatches to the overload without it', async () => {
    expect(
      await findings(`  const q = supabase.rpc('s106_pick', { p: undefined })
  q.limit(0)
  const { data } = await q.throwOnError()
  return data`)
    ).toEqual(['4 discarded-widening'])
  }, 60_000)

  it('is not sent when an unannotated const holds undefined', async () => {
    expect(
      await findings(`  const p = undefined
  const q = supabase.rpc('s106_pick', { p })
  q.limit(0)
  await q`)
    ).toEqual(['5 discarded-widening'])
  }, 60_000)

  it('leaves the other keys: the overload they select is the one graded', async () => {
    expect(
      await findings(`  const q = supabase.rpc('${OVERLOADED}', { profile_id: 1, a: undefined })
  q.limit(1)
  await q`)
    ).toEqual([])
  }, 60_000)
})

describe('a key whose value may be undefined', () => {
  // round 38: the overload without the key answers with a row and the one with it with a set, and which one the
  // request takes depends on a value the scanner does not see: a warning, a finding only when every key set gives it
  it('may be dropped: the overload without it is graded too, as a warning', async () => {
    const out = await run(`  const p = name.length > 0 ? 1 : undefined
  const q = supabase.rpc('s106_pick', { p })
  q.limit(0)
  await q`)
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:5:\d+ escaped-builder: .*unless the call is sent with a key set/),
    ])
  }, 60_000)

  it('is a key set of its own when it is any other expression, as a warning', async () => {
    const out = await run(`  const q = supabase.rpc('s106_pick', { p: Number(name) })
  q.limit(0)
  await q`)
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: .*unless the call is sent with a key set/),
    ])
  }, 60_000)
})

describe('a key written with a literal value', () => {
  it('is always sent: no overload that takes it as optional makes it absent', async () => {
    expect(
      await findings(`  const q = supabase.rpc('s106_pick', { p: 1 })
  q.limit(0)
  await q`)
    ).toEqual([])
  }, 60_000)
})

describe('a call whose key sets cannot be listed', () => {
  // round 36: the spread is not a stable argument, so the request warns at it (`escaped-builder`, a warning, not a
  // finding) and a warned request gets no discarded-widening finding; that the overloads of the function need the key
  // set of the call is covered by test/generate-requests-r36e.test.ts (`canEnumerate` of an unknown key set)
  it('is a warning, not a finding, when the overloads of the function need the key set of the call', async () => {
    expect(
      await findings(`  const q = supabase.rpc('s106_pick', { ...JSON.parse(name) })
  q.limit(0)
  await q`)
    ).toEqual([])
  }, 60_000)

  it('is not one for a function with one overload: whatever it is sent, it answers the same', async () => {
    expect(
      await findings(`  const q = supabase.rpc('function_returning_set_of_rows', JSON.parse(name))
  q.limit(0)
  await q`)
    ).toEqual([])
  }, 60_000)
})
