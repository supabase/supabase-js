import { FAILING_COVERAGE } from '../src'
import { operands, scan, selects } from './helpers'

// Round 62 (the readers), review round 61 F8 and F9, each reproduced from its witness. A planning site reads its operand
// with discovery (`discoverStrings`): every candidate is planned, an incomplete walk is reported, and a site with no
// candidate at all keeps its unresolved failure. A root `order` whose column something else holds warns, as the order
// through a `referencedTable` does.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

// the candidate source the discovery walk understands and the narrow readers do not: elements of a destructured tuple
const TUPLE = program(
  'declare const supabase: any',
  "const [table, column, embedded, path] = ['users', 'username', 'messages', 'data->>theme'] as const"
)

describe('F9: the relation and the rpc name are read with discovery', () => {
  it('plans a relation a destructured tuple element names (the witness)', () => {
    const r = scan(program(TUPLE, "await supabase.from(table).select('username')"))
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(r.coverage).toEqual([])
  })

  it('plans the function a destructured tuple element names (the witness)', () => {
    const r = scan(
      program(TUPLE, "const [fn] = ['s106_pick'] as const", 'await supabase.rpc(fn, {}).select()')
    )
    expect(selects(r).map((s) => s.split('|')[2])).toEqual(['s106_pick():POST'])
    expect(r.coverage).toEqual([])
  })

  it('plans a relation a defaulted parameter names and warns at it, where it failed', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function load(table = 'users') {",
        "  return await supabase.from(table).select('username')",
        '}'
      )
    )
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('plans a function a defaulted parameter names and warns at it, where it failed', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function load(fn = 's106_pick') {",
        '  return await supabase.rpc(fn, {})',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('keeps the failure of a relation and a function with no candidate', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const dyn: string',
        "await supabase.from(dyn).select('a')",
        'await supabase.rpc(dyn, {})'
      )
    )
    expect(failing(r)).toEqual([
      ['unresolved-relation', 3],
      ['unresolved-function', 4],
    ])
  })
})

describe('F9: a match key, an embedded order and an or tree are read with discovery', () => {
  it('plans a match key a destructured tuple element names (the witness)', () => {
    const r = scan(
      program(TUPLE, "await supabase.from('users').select('*').match({ [column]: 'alice' })")
    )
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(r.coverage).toEqual([])
  })

  it('plans every key a computed match key may name, and the plain ones beside it', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "await supabase.from('users').select('*').match({ id: 1, [flag ? 'a' : 'b']: 'x' })"
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|a', 'r|*|users|*|b', 'r|*|users|*|id'])
    expect(r.coverage).toEqual([])
  })

  it('plans a match key a defaulted parameter names, and reports it unresolved as `eq` does', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function load(column = 'username') {",
        "  return await supabase.from('users').select('*').match({ [column]: 'alice' })",
        '}'
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(failing(r)).toEqual([['unresolved-operand', 3]])
  })

  it('keeps the failure of a match key with no candidate', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const dyn: string',
        "await supabase.from('users').select('*').match({ [dyn]: 1 })"
      )
    )
    expect(operands(r)).toEqual([])
    expect(failing(r)).toEqual([['unresolved-operand', 3]])
  })

  it('records the embedded order a destructured tuple element names (the witness)', () => {
    const r = scan(
      program(
        TUPLE,
        "await supabase.from('users').select('username, messages(id)').order('message', { referencedTable: embedded })"
      )
    )
    expect(operands(r)).toEqual([
      'r|*|users|username, messages(id)|messages#message',
      'r|*|users|username, messages(id)|@messages',
    ])
    // the option is not proven (`tableStable`): its warning is the one that was always there
    expect(escaped(r)).toEqual([3])
    expect(failing(r)).toEqual([])
  })

  it('records the embedded order a defaulted parameter names, and reports the table unresolved', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function load(embedded = 'messages') {",
        "  return await supabase.from('users').select('username, messages(id)').order('message', { referencedTable: embedded })",
        '}'
      )
    )
    expect(operands(r)).toEqual([
      'r|*|users|username, messages(id)|messages#message',
      'r|*|users|username, messages(id)|@messages',
    ])
    expect(failing(r)).toEqual([])
  })

  it('keeps a referencedTable with no candidate unresolved: its warning, as before', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const dyn: string',
        "await supabase.from('users').select('username, messages(id)').order('message', { referencedTable: dyn })"
      )
    )
    expect(operands(r)).toEqual([])
    // the option is not proven (`tableStable`), so the request warned at it and the unresolved operand is the warning's
    expect(escaped(r)).toEqual([3])
    expect(failing(r)).toEqual([])
  })

  it('records the column of an or condition a destructured tuple element names (the witness)', () => {
    const r = scan(
      program(
        TUPLE,
        "await supabase.from('users').select('*').or([{ column: path, operator: 'eq', value: 'dark' }])"
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|data->>theme'])
    expect(r.coverage).toEqual([])
  })

  // round 64 (scope4 §3): a partial structured column keeps its candidate and warns at the column
  it('records the column of an or condition a defaulted parameter names, and warns there', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function load(path = 'data->>theme') {",
        "  return await supabase.from('users').select('*').or([{ column: path, operator: 'eq', value: 'dark' }])",
        '}'
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|data->>theme'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })
})

describe('F8: a root order the consumer may look up by another column warns', () => {
  const sorted = (...held: string[]) =>
    program(
      'declare const supabase: any',
      ...held,
      "if (sort.column === 'channels(id)') {",
      "  await supabase.from('messages').select('id, channels(id)').order(sort.column)",
      '}'
    )

  it('warns at a column read out of an object that is written later (the witness)', () => {
    const r = scan(sorted("let sort = { column: 'id' }", "sort.column = 'channels(id)'"))
    // the initializer is still planned: the warning says the guard's literal may be another column
    expect(operands(r)).toEqual(['r|*|messages|id, channels(id)|id'])
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
  })

  it('is quiet for a column nothing holds', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const sort = { column: 'channels(id)' }",
        "await supabase.from('messages').select('id, channels(id)').order(sort.column)",
        "await supabase.from('messages').select('id, channels(id)').order('channels(id)')"
      )
    )
    expect(r.coverage).toEqual([])
  })
})
