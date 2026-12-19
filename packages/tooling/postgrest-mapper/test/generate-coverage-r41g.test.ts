import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 41, grading at the generator.
 * - F10: a select with a proven `head` turns the GET of an rpc call into HEAD, which has no body, so a discarded filter
 *   that removes its row is no finding; GET, POST and a head that is not proven literal keep today's grading. A relation
 *   read with a proven head has no body either.
 * - F11: the unresolved select of an initial relation select is graded against what its request warned about before.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings, the warnings and the declarations of `body`, written in a function of `supabase` (the body is line 4) */
async function run(
  body: string,
  params = ''
): Promise<{ findings: string[]; warnings: string[]; text: string }> {
  const source = `declare const supabase: any
export async function f(${params}) {
${body}
}
`
  const { coverage, warnings, text } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings, text }
}

describe('F10: an rpc call whose select sends HEAD', () => {
  const call = (options: string, select: string, args = '{}') =>
    `  const q = supabase.rpc('function_returning_row', ${args}, ${options}).select(${select})
  q.limit(1)
  return await q`

  it('is no finding for a filter that removes its row: it has no body', async () => {
    const out = await run(call('{ get: true }', "'*', { head: true }"))
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)

  it('is a finding for GET without head', async () => {
    const out = await run(call('{ get: true }', "'*'"))
    expect(out.findings).toEqual(['4 discarded-widening'])
  }, 120_000)

  it('is a finding for a head that is false', async () => {
    const out = await run(call('{ get: true }', "'*', { head: false }"))
    expect(out.findings).toEqual(['4 discarded-widening'])
  }, 120_000)

  it('is a finding for POST: the SDK switches only a GET', async () => {
    const out = await run(call('{}', "'*', { head: true }"))
    expect(out.findings).toEqual(['4 discarded-widening'])
  }, 120_000)

  it('is a warning, not a finding, for a head that is not a literal', async () => {
    const out = await run(call('{ get: true }', "'*', { head: flag }"), 'flag: boolean')
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:3:\d+ escaped-builder: .*options of select/),
    ])
  }, 120_000)

  it('keeps the planning error of the call', async () => {
    const out = await run(call('{ get: true }', "'*', { head: true }", '{ nope: 1 }'))
    expect(out.findings).toEqual([])
    expect(out.text).toMatch(/PGRST202/)
  }, 120_000)
})

describe('F10: a relation read with a proven head', () => {
  const read = (
    select: string,
    discard: string
  ) => `  const q = supabase.from('messages').select(${select})
  ${discard}
  return await q`

  it('is no finding for a discarded single: it has no body', async () => {
    const out = await run(read("'*', { head: true }", 'q.single()'))
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)

  it('is a finding for a discarded single without head', async () => {
    const out = await run(read("'*'", 'q.single()'))
    expect(out.findings).toEqual(['4 discarded-widening'])
  }, 120_000)
})

describe('F11: the initial relation select', () => {
  const held = (select: string) => `  const tables = { messages: 'messages' } as const
  console.log(tables)
  return await supabase.from(tables.messages).select(${select})`

  it('is a warning of the held name, no unresolved select', async () => {
    const out = await run(held('columns'), 'columns: string')
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([expect.stringMatching(/:5:\d+ escaped-builder: .*holds/)])
  }, 120_000)

  it('is still an unresolved select that nothing warned about', async () => {
    const out = await run(
      "  return await supabase.from('messages').select(columns)",
      'columns: string'
    )
    expect(out.findings).toEqual(['3 unresolved-select'])
  }, 120_000)
})
