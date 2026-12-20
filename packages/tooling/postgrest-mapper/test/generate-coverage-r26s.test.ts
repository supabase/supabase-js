import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * A discarded root operation of a held rpc builder may remove the one row of a call that answers with one, which the
 * builder's type does not say. The scanner cannot know what a function returns, so the generator grades it with the
 * planned calls: a function that always answers with a set keeps its array and row type through a root filter,
 * `limit`, `range` or `order`.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** `<line> <kind>` of every finding that fails the run for `body`, written in a function that holds `q` */
async function findings(rpc: string, body: string): Promise<string[]> {
  const source = `declare const supabase: any
export async function f(name: string, flag: boolean) {
  const q = supabase.rpc('${rpc}')
${body}
}
`
  const { coverage } = await generateResult(acquired, source)
  return coverage.map((c) => `${c.line} ${c.kind}`)
}

describe('a discarded root operation on an rpc builder', () => {
  it('is dropped for a function that always answers with a set', async () => {
    expect(
      await findings(
        'function_returning_set_of_rows',
        `  if (name) q.eq('username', name)
  q.limit(1)
  q.range(0, 1)
  q.order('username')
  await q`
      )
    ).toEqual([])
  }, 60_000)

  it('is dropped for the use of the builder after a call that changed it', async () => {
    expect(
      await findings(
        'function_returning_set_of_rows',
        `  const a = q.eq('username', name)
  await q
  return a`
      )
    ).toEqual([])
  }, 60_000)

  it('fails for a function that answers with one row', async () => {
    expect(
      await findings(
        'function_returning_row',
        `  if (name) q.eq('username', name)
  await q`
      )
    ).toEqual(['4 discarded-widening'])
  }, 60_000)

  it('fails for a function that is not planned', async () => {
    expect(
      await findings(
        'function_that_does_not_exist',
        `  if (name) q.eq('username', name)
  await q`
      )
    ).toEqual(['4 discarded-widening'])
  }, 60_000)

  it('fails for what can change the shape of a set, whatever the function', async () => {
    expect(
      await findings(
        'function_returning_set_of_rows',
        `  q.maybeSingle()
  q.select('username')
  q.limit(1, { referencedTable: 'best_friends' })
  await q`
      )
    ).toEqual(['4 discarded-widening', '5 discarded-widening', '6 discarded-widening'])
  }, 60_000)
})
