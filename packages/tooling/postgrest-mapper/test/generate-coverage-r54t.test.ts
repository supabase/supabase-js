import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 54, grading at the generator. An explicit type argument on an SDK call fixes a consumer type independently of the
 * value (the options of a referenced-table method, the object of `match`, the arguments and options of `rpc`, an options
 * type with no options, the options type of a mutation): the request the SDK sends is the value's, so the consumer's type
 * and the request may differ and the call warns, with the candidates the value supplies still planned (no finding, no
 * diagnostic). Calls that name only types the arguments fix (a column, a row, an empty options type with no options) stay
 * quiet.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings, the diagnostics and the warnings of `body`, written in a function of `supabase` (the body starts at line 3) */
async function run(
  body: string
): Promise<{ failures: string[]; diagnostics: readonly unknown[]; warnings: string[] }> {
  const source = `declare const supabase: any
export async function f() {
${body}
}
`
  const { coverage, diagnostics, warnings } = await generateResult(acquired, source)
  return {
    failures: coverage.map((c) => `${c.line} ${c.kind}`),
    diagnostics,
    warnings: warnings.map((w) => w.replace(/^.*app\.ts:/, '').replace(/: .*/, '')),
  }
}

/** the line numbers of `warnings` (`line:column escaped-builder`), each an escaped-builder warning */
const lines = (warnings: string[]): number[] => {
  expect(warnings.every((w) => w.endsWith(' escaped-builder'))).toBe(true)
  return warnings.map((w) => Number(w.split(':')[0]))
}

describe('F2: the options of a referenced-table method and the object of match', () => {
  it('warns at an embedded limit and a match whose type hides what they hold', async () => {
    const { failures, diagnostics, warnings } =
      await run(`  const filters = { id: 1, 'channels.id': -1 }
  await supabase.from('messages').select('id, channels(id)').limit<{}>(0, { referencedTable: 'channels' }).throwOnError()
  await supabase.from('messages').select('id, channels(id)').match<{ id: number }>(filters).throwOnError()`)
    expect(failures).toEqual([])
    expect(diagnostics).toEqual([])
    expect(lines(warnings)).toEqual([4, 5])
  }, 120_000)
})

describe('F3: the arguments and the options of rpc', () => {
  it('warns at an argument type with no argument, and at an argument the types default away', async () => {
    const { failures, diagnostics, warnings } =
      await run(`  await supabase.rpc('s106_pick', { p: 1 })
  await supabase.rpc<'s106_pick', { p: number }>('s106_pick').limit(0).throwOnError()
  await supabase.rpc('s106_pick')
  await supabase.rpc<'s106_pick'>('s106_pick', { p: 1 }).throwOnError()`)
    expect(failures).toEqual([])
    expect(diagnostics).toEqual([])
    expect(lines(warnings)).toEqual([4, 6])
  }, 120_000)
})

describe('F4: an options type with no options, and the options type of a mutation', () => {
  it('warns at the options types the call names', async () => {
    const { failures, diagnostics, warnings } =
      await run(`  await supabase.from('users').select('username').explain<{ format: 'json' }>().throwOnError()
  await supabase.from('users').select<'username', { head: true }>('username').throwOnError()
  await supabase.from('messages').update<{ message: string }, {}>({ message: 'changed' }, { count: 'exact' }).eq('id', 1).throwOnError()`)
    expect(failures).toEqual([])
    expect(diagnostics).toEqual([])
    expect(lines(warnings)).toEqual([3, 4, 5])
  }, 120_000)
})

describe('controls: types the arguments fix, and an empty options type with no options', () => {
  it('stays quiet', async () => {
    const { failures, diagnostics, warnings } =
      await run(`  await supabase.from('users').select<'username'>('username').throwOnError()
  await supabase.from('users').select<'username', {}>('username').throwOnError()
  await supabase.from('users').select('username').explain<{}>().throwOnError()
  await supabase.from('users').insert<{}>({}, { count: 'exact' })
  await supabase.from('messages').select('id, channels(id)').limit<{}>(0).throwOnError()
  await supabase.rpc('s106_pick')
  await supabase.rpc<'s106_pick'>('s106_pick').throwOnError()`)
    expect(failures).toEqual([])
    expect(diagnostics).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})
