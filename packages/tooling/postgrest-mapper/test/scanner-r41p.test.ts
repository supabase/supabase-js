import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 41, positions whose value the consumer's types rely on. Each calls `classify`, and a `changed` one warns at its
// node (`escaped-builder`, never a finding): the operands of a narrowing filter that establish the consumer's fact
// (F2), the column of an order through a `referencedTable` (F6), the count options of a mutation (F7). An ordinary
// value that establishes no such fact stays quiet.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

/** `body` in an async function whose body starts on line 2 */
const inFunction = (body: string[], params = ''): Result =>
  scan(program(`async function f(${params}) {`, ...body.map((l) => `  ${l}`), '}'))

/** a `cfg` object that something else changes: every member read out of it is `changed` */
const HELD = (init: string): string[] => [`const cfg = ${init} as const`, 'Object.assign(cfg, {})']

describe('F2: the operands that establish the consumer narrowing', () => {
  const messages = "supabase.from('messages').select('id, actual:message')"

  it('warns at the value of `not` the consumer reads as null (the witness)', () => {
    const r = inFunction([
      ...HELD('{ value: null }'),
      `await ${messages}.not('message', 'is', cfg.value).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('warns at the operator of `not`', () => {
    const r = inFunction([
      ...HELD("{ op: 'is' }"),
      `await ${messages}.not('message', cfg.op, null).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at the value of `is`', () => {
    const r = inFunction([
      ...HELD('{ value: null }'),
      `await ${messages}.is('message', cfg.value).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at the value of `eq`', () => {
    const r = inFunction([
      ...HELD("{ value: 'ONLINE' }"),
      "await supabase.from('users').select('username').eq('status', cfg.value).throwOnError()",
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at the values of `in`, a held list or a held member of an inline one', () => {
    const list = inFunction([
      ...HELD("{ values: ['ONLINE'] }"),
      "await supabase.from('users').select('username').in('status', cfg.values).throwOnError()",
    ])
    expect(escaped(list)).toEqual([4])
    const member = inFunction([
      ...HELD("{ value: 'ONLINE' }"),
      "await supabase.from('users').select('username').in('status', [cfg.value]).throwOnError()",
    ])
    expect(escaped(member)).toEqual([4])
  })

  it('stays quiet for literal and parameter operands (control)', () => {
    const r = inFunction(
      [
        `await ${messages}.not('message', 'is', null).throwOnError()`,
        `await ${messages}.not('message', op, v).throwOnError()`,
        `await ${messages}.is('message', null).throwOnError()`,
        "await supabase.from('users').select('username').eq('status', 'ONLINE').throwOnError()",
        "await supabase.from('users').select('username').eq('status', v).throwOnError()",
        "await supabase.from('users').select('username').in('status', ['ONLINE', v]).throwOnError()",
        "await supabase.from('users').select('username').in('status', vs).throwOnError()",
      ],
      'op: string, v: any, vs: any[]'
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a held value of a filter that establishes no fact (control)', () => {
    const r = inFunction([
      ...HELD('{ value: 1 }'),
      `await ${messages}.neq('id', cfg.value).gt('id', cfg.value).like('message', cfg.value).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([])
  })

  it('stays quiet for a member of an object nothing else reads (control)', () => {
    const r = inFunction([
      'const cfg = { value: null } as const',
      `await ${messages}.not('message', 'is', cfg.value).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([])
  })
})

describe('F6: the column of an order through a referencedTable', () => {
  const friends = "supabase.from('best_friends').select('id,friend:users!second_user(username)')"
  const held = HELD("{ col: 'username' }")

  it('warns at a held column ordering an embed (the witness)', () => {
    const r = inFunction([
      ...held,
      `await ${friends}.order(cfg.col, { referencedTable: 'friend' }).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('warns for the deprecated alias of the option too', () => {
    const r = inFunction([
      ...held,
      `await ${friends}.order(cfg.col, { foreignTable: 'friend' }).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4])
  })

  // Round 62 F8: changed from quiet. The consumer looks up the order entry of the column it sees (`channels(id)` is an
  // embed's column even on a root order), and the one planned is the one written, which a held object may have changed.
  it('warns for a plain root order with a held column too', () => {
    const r = inFunction([
      ...held,
      `await ${friends}.order(cfg.col).order(cfg.col, { ascending: false }).throwOnError()`,
      `await ${friends}.order(cfg.col, { referencedTable: undefined }).throwOnError()`,
    ])
    expect(escaped(r)).toEqual([4, 4, 5])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a literal or parameter column through the option (control)', () => {
    const r = inFunction(
      [
        `await ${friends}.order('username', { referencedTable: 'friend' }).throwOnError()`,
        `await ${friends}.order(col, { referencedTable: 'friend' }).throwOnError()`,
      ],
      'col: string'
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F7: the count options of a mutation', () => {
  const held = HELD("{ count: 'exact' }")

  it('warns at the options of update (the witness)', () => {
    const r = inFunction([
      ...held,
      "await supabase.from('messages').update({ message: 'x' }, cfg).eq('id', 1).throwOnError()",
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('warns at the options of insert, upsert and delete, where each takes them', () => {
    const r = inFunction([
      ...held,
      "await supabase.from('messages').insert({ message: 'x' }, cfg).throwOnError()",
      "await supabase.from('messages').upsert({ message: 'x' }, cfg).throwOnError()",
      "await supabase.from('messages').delete(cfg).eq('id', 1).throwOnError()",
    ])
    expect(escaped(r)).toEqual([4, 5, 6])
  })

  it('warns at options whose count is not a literal', () => {
    const r = inFunction(
      ["await supabase.from('messages').update({ message: 'x' }, { count }).throwOnError()"],
      "count: 'exact' | 'planned'"
    )
    expect(escaped(r)).toEqual([2])
  })

  it('stays quiet for literal options and none (control)', () => {
    const r = inFunction([
      "await supabase.from('messages').update({ message: 'x' }, { count: 'exact' }).eq('id', 1).throwOnError()",
      "await supabase.from('messages').insert({ message: 'x' }, { count: 'exact' }).throwOnError()",
      "await supabase.from('messages').delete({ count: 'exact' }).eq('id', 1).throwOnError()",
      "await supabase.from('messages').delete().eq('id', 1).throwOnError()",
      "await supabase.from('messages').update({ message: 'x' }).eq('id', 1).throwOnError()",
    ])
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('does not read the payload (control)', () => {
    const r = inFunction([
      ...HELD("{ message: 'x' }"),
      "await supabase.from('messages').insert(cfg, { count: 'exact' }).throwOnError()",
    ])
    expect(escaped(r)).toEqual([])
  })
})
