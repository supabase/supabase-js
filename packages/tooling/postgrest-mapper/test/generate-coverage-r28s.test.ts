import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * A discarded root operation of a held rpc builder is graded against the planned calls of its own rpc root: the
 * schema, the method and the argument-key set it was written with. Another call of the same function name, or of the
 * same name in another schema, says nothing about it, and a root nothing is planned for has no evidence to drop it.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** `<line> <kind>` of every finding that fails the run for `body`, written in a function of `supabase` */
async function findings(body: string): Promise<string[]> {
  const source = `declare const supabase: any
export async function f(name: string) {
${body}
}
`
  const { coverage } = await generateResult(acquired, source)
  return coverage.map((c) => `${c.line} ${c.kind}`)
}

const OVERLOADED = 'postgrest_resolvable_with_override_function'

describe('the overloads of one function', () => {
  it('are graded apart: a call that answers with a set is not failed by one that answers with an integer', async () => {
    expect(
      await findings(`  const q = supabase.rpc('${OVERLOADED}', { profile_id: 1 })
  q.limit(1)
  await q
  await supabase.rpc('${OVERLOADED}', { a: 'x' })`)
    ).toEqual([])
  }, 60_000)

  it('are graded apart: a call that answers with an integer does not borrow the set of another', async () => {
    expect(
      await findings(`  await supabase.rpc('${OVERLOADED}', { profile_id: 1 })
  const q = supabase.rpc('${OVERLOADED}', { a: 'x' }).cast<number>()
  q.limit(0)
  await q`)
    ).toEqual(['5 discarded-widening'])
  }, 60_000)

  it('are graded by the call of the builder an alias holds', async () => {
    expect(
      await findings(`  await supabase.rpc('${OVERLOADED}', { a: 'x' })
  const q = supabase.rpc('${OVERLOADED}', { profile_id: 1 })
  const alias = q
  await alias.limit(1)
  await q`)
    ).toEqual([])
    expect(
      await findings(`  await supabase.rpc('${OVERLOADED}', { profile_id: 1 })
  const q = supabase.rpc('${OVERLOADED}', { a: 'x' })
  const alias = q
  await alias.limit(1)
  await q`)
    ).toEqual(['7 discarded-widening'])
  }, 120_000)
})

describe('a root nothing is planned for', () => {
  it('is not graded by the same function of another schema', async () => {
    expect(
      await findings(`  await supabase.rpc('function_returning_set_of_rows')
  const q = supabase.schema('personal').rpc('function_returning_set_of_rows')
  q.limit(1)
  await q`)
    ).toEqual(['5 discarded-widening'])
  }, 60_000)

  it('is a root of a method the builder follows: retry is a builder method', async () => {
    expect(
      await findings(`  const q = supabase.rpc('function_returning_set_of_rows').retry(false)
  q.limit(1)
  await q`)
    ).toEqual([])
  }, 60_000)
})
