import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 56 (explicit types).
// - F1: the explicit select type `Q` of a call that passes no columns determines the response (`Selected<Q>`) whatever the
//   SDK sends (the star): the select of `.select<'a:b'>()`, on a table or after a mutation or an rpc, warns at the type.
//   With columns the string is checked against the type, so it stays quiet, as does a type that is the default.
// - F8: the absence of an explain `format` needs a container whose keys are all written (inline strings): a computed key
//   that resolves through a widened member names a string index signature in the consumer's type, not a property.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

/** `call` awaited in a function of `supabase`, written at line `3 + setup.length` */
const read = (call: string, setup: string[] = []) =>
  scan(
    program(
      'declare const supabase: any',
      ...setup,
      'async function load() {',
      `  return await ${call}`,
      '}'
    )
  )

describe('F1: an explicit select type with no columns', () => {
  it.each([
    [
      'a table select (the witness)',
      "supabase.from('messages').select<'message:username'>().throwOnError()",
    ],
    [
      'a select after an insert',
      "supabase.from('messages').insert({ username: 'a' }).select<'message:username'>()",
    ],
    [
      'a select after an update',
      "supabase.from('messages').update({ username: 'a' }).select<'message:username'>()",
    ],
    [
      'a select after an upsert',
      "supabase.from('messages').upsert({ username: 'a' }).select<'message:username'>()",
    ],
    [
      'a select after a delete',
      "supabase.from('messages').delete().eq('id', 1).select<'message:username'>()",
    ],
    [
      'a select after an rpc',
      "supabase.rpc('function_returning_row').select<'message:username'>()",
    ],
    [
      'columns that are undefined',
      "supabase.from('messages').select<'message:username'>(undefined)",
    ],
    [
      'a spread that may hold no columns',
      "supabase.from('messages').select<'message:username'>(...args)",
    ],
  ])('warns at the type of %s', (_what, call) => {
    const r = read(call, ['declare const args: []'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3 + 1])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('type arguments')
  })

  it.each([
    ['no type, no columns', "supabase.from('messages').select()"],
    ['the default type', "supabase.from('messages').select<'*'>()"],
    ['an undefined type', "supabase.from('messages').select<undefined>()"],
    ['columns the type names', "supabase.from('messages').select<'username'>('username')"],
    [
      'columns after an insert',
      "supabase.from('messages').insert({ username: 'a' }).select<'username'>('username')",
    ],
    ['a select with no type', "supabase.from('messages').select('message:username')"],
  ])('stays quiet for %s (control)', (_what, call) => {
    expect(escaped(read(call, ['declare const args: []']))).toEqual([])
  })
})

describe('F8: the explain format of a container with a computed key', () => {
  const explain = (setup: string[], options = 'opts') =>
    read(`supabase.from('users').select('username').explain(${options}).throwOnError()`, setup)

  it('warns at a computed key that a widened member names (the witness)', () => {
    const setup = [
      "const field = { name: 'output' }",
      "const opts = { [field.name]: 'json' } as const",
    ]
    const r = explain(setup)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3 + setup.length])
  })

  it.each([
    ['a key a constant names', ["const key = 'output'", "const opts = { [key]: 'json' }"]],
    ['a key of a conditional', ["const key = flag ? 'a' : 'b'", "const opts = { [key]: 'json' }"]],
    ['a spread of such a container', ['const inner = { [key]: 1 }', 'const opts = { ...inner }']],
  ])('warns at %s', (_what, setup) => {
    expect(
      escaped(explain(['declare const flag: boolean', 'declare const key: string', ...setup]))
    ).toHaveLength(1)
  })

  it.each([
    ['no format', ['const opts = { analyze: true }']],
    ['an inline computed key', ["const opts = { ['analyze']: true }"]],
    ['a format that is written', ["const opts = { ['format']: 'json' }"]],
    [
      'a spread of a written container',
      ['const inner = { analyze: true }', 'const opts = { ...inner }'],
    ],
  ])('stays quiet for %s (control)', (_what, setup) => {
    expect(escaped(explain(setup))).toEqual([])
  })
})
