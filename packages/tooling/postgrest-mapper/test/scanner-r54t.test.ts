import { FAILING_COVERAGE } from '../src'
import { operands, scan, selects } from './helpers'

// Round 54 (explicit types). An explicit type argument on an SDK call fixes a consumer type independently of the value:
// structural assignability lets `{}` or a narrower type stand for a value that carries more, and a defaulted generic
// stands for an argument that is passed. One check at the call (`checkTypeArguments`) reads every type position that
// feeds the response or the overload, whether or not the value argument is written, and warns at it; the candidates
// the value supplies are kept (a warning withholds no recoverable plan).
// - F2: the options of a referenced-table method and the object of `match`.
// - F3: the argument object and the options of `rpc`.
// - F4: an options type with no options, and the options type of insert, upsert and update.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

const FUNCTION = 'function_returning_row'
const EMBED = "supabase.from('messages').select('id, channels(id)')"

/** `call` awaited in a function of `supabase`; it is written at line `3 + setup.length` */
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
const line = (setup: string[] = []): number => 3 + setup.length

/** the call warns once, at the line it is written, with no finding, and says why */
function expectWarned(r: Result, at = 3): void {
  expect(failing(r)).toEqual([])
  expect(escaped(r)).toEqual([at])
  expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('type arguments')
}

describe('F2: explicit type arguments hide the options of a referenced-table method', () => {
  it.each([
    [
      'limit (the witness)',
      `${EMBED}.limit<{}>(0, { referencedTable: 'channels' }).throwOnError()`,
    ],
    ['range', `${EMBED}.range<{}>(0, 1, { referencedTable: 'channels' }).throwOnError()`],
    [
      'order, the column typed and the options defaulted',
      `${EMBED}.order<'id'>('id', { referencedTable: 'channels' }).throwOnError()`,
    ],
    ['or', `${EMBED}.or<'id.eq.1', {}>('id.eq.1', { referencedTable: 'channels' }).throwOnError()`],
    [
      'filter, the first three types named and the options defaulted',
      `${EMBED}.filter<'id', 'eq', 1>('id', 'eq', 1, { referencedTable: 'channels' }).throwOnError()`,
    ],
  ])('warns at the options of %s', (_what, call) => {
    expectWarned(read(call))
  })

  it('warns at options that are held in a variable', () => {
    const setup = ["const opts = { referencedTable: 'channels' }"]
    expectWarned(read(`${EMBED}.limit<{}>(0, opts).throwOnError()`, setup), line(setup))
  })

  it('warns at the options type of a method with no options', () => {
    expectWarned(read(`${EMBED}.limit<{ referencedTable: 'channels' }>(0).throwOnError()`))
  })

  it('warns at the object of match, which the type names narrower (the witness)', () => {
    const setup = ["const filters = { id: 1, 'channels.id': -1 }"]
    const r = read(`${EMBED}.match<{ id: number }>(filters).throwOnError()`, setup)
    expectWarned(r, line(setup))
    // the keys the object holds are still planned
    expect(operands(r).sort()).toEqual([
      'r|*|messages|id, channels(id)|channels.id',
      'r|*|messages|id, channels(id)|id',
    ])
  })

  it('warns at a match whose object is a literal', () => {
    expectWarned(read(`${EMBED}.match<{ id: number }>({ id: 1, 'channels.id': -1 })`))
  })

  it.each([
    ['limit', `${EMBED}.limit(0, { referencedTable: 'channels' }).throwOnError()`, []],
    [
      'match',
      `${EMBED}.match(filters).throwOnError()`,
      ["const filters = { id: 1, 'channels.id': -1 }"],
    ],
  ])(
    'stays quiet where the types of %s are inferred from the value (control)',
    (_w, call, setup) => {
      expect(escaped(read(call as string, setup as string[]))).toEqual([])
    }
  )

  it.each([
    ['limit, empty options type', `${EMBED}.limit<{}>(0).throwOnError()`],
    ['range, empty options type', `${EMBED}.range<{}>(0, 1).throwOnError()`],
    ['order, the column typed', `${EMBED}.order<'id'>('id').throwOnError()`],
    ['or, the filters typed', `${EMBED}.or<'id.eq.1'>('id.eq.1').throwOnError()`],
    ['filter, the types of the arguments', `${EMBED}.filter<'id', 'eq', 1>('id', 'eq', 1)`],
    ['eq, the column and the value typed', `${EMBED}.eq<'id', 1>('id', 1).throwOnError()`],
    ['limit, options that are undefined', `${EMBED}.limit<{}>(0, undefined).throwOnError()`],
  ])('stays quiet for explicit type arguments and no options: %s (control)', (_what, call) => {
    expect(escaped(read(call))).toEqual([])
  })
})

describe('F3: explicit type arguments fix the argument object and the options of rpc', () => {
  it.each([
    [
      'an argument type with no argument (the witness)',
      `supabase.rpc<'${FUNCTION}', { p: number }>('${FUNCTION}').limit(0).throwOnError()`,
    ],
    [
      'an argument that the type defaults away (the inverse)',
      `supabase.rpc<'${FUNCTION}'>('${FUNCTION}', { p: 1 }).limit(0).throwOnError()`,
    ],
    [
      'an argument object that is empty',
      `supabase.rpc<'${FUNCTION}'>('${FUNCTION}', {}).throwOnError()`,
    ],
    [
      'an options type with no options',
      `supabase.rpc<'${FUNCTION}', {}, { head: true }>('${FUNCTION}').throwOnError()`,
    ],
    [
      'options that the types default away',
      `supabase.rpc<'${FUNCTION}'>('${FUNCTION}', undefined, { head: true }).throwOnError()`,
    ],
  ])('warns at %s', (_what, call) => {
    expectWarned(read(call))
  })

  it('keeps the key set the argument writes (no recoverable candidate is lost)', () => {
    const r = read(`supabase.rpc<'${FUNCTION}'>('${FUNCTION}', { p: 1 }).throwOnError()`)
    expect(selects(r)).toEqual([`f|*|${FUNCTION}(p):POST|*`])
  })

  it.each([
    ['no argument', `supabase.rpc<'${FUNCTION}'>('${FUNCTION}').throwOnError()`],
    ['empty types and no argument', `supabase.rpc<'${FUNCTION}', {}, {}>('${FUNCTION}')`],
    [
      'an argument that is undefined',
      `supabase.rpc<'${FUNCTION}'>('${FUNCTION}', undefined).throwOnError()`,
    ],
    ['no type arguments', `supabase.rpc('${FUNCTION}', { p: 1 }).limit(0).throwOnError()`],
  ])('stays quiet for %s (control)', (_what, call) => {
    expect(escaped(read(call))).toEqual([])
  })
})

describe('F4: explicit options types with no options, and of the mutations', () => {
  it.each([
    [
      'explain (the witness)',
      "supabase.from('users').select('username').explain<{ format: 'json' }>().throwOnError()",
    ],
    [
      'select (the witness)',
      "supabase.from('users').select<'username', { head: true }>('username').throwOnError()",
    ],
    [
      'select, the type arguments of a column list',
      "supabase.from('users').select<readonly ['username'], { head: true }>(['username'])",
    ],
    [
      'select after a mutation',
      "supabase.from('users').insert({}).select<'username', { head: true }>('username')",
    ],
    ['delete', "supabase.from('users').delete<{ count: 'exact' }>().eq('id', 1)"],
  ])('warns at the options type of %s that no value goes with', (_what, call) => {
    expectWarned(read(call))
  })

  it.each([
    [
      'update (the witness)',
      "supabase.from('messages').update<{ message: string }, {}>({ message: 'changed' }, { count: 'exact' }).eq('id', 1).throwOnError()",
    ],
    ['insert', "supabase.from('users').insert<{}, {}>({}, { count: 'exact' })"],
    ['upsert', "supabase.from('users').upsert<{}, {}>({}, { count: 'exact' })"],
    [
      'update, the options held in a variable',
      "supabase.from('messages').update<{ message: string }, {}>({ message: 'changed' }, opts)",
    ],
  ])('warns at the options of %s whose type the call names', (_what, call) => {
    expectWarned(read(call, ['declare const opts: { count?: "exact" }']), 4)
  })

  it.each([
    ['explain, empty options type', "supabase.from('users').select('username').explain<{}>()"],
    ['select, the columns typed', "supabase.from('users').select<'username'>('username')"],
    [
      'select, the columns typed and an empty options type',
      "supabase.from('users').select<'username', {}>('username')",
    ],
    [
      'select, options that are undefined',
      "supabase.from('users').select<'username'>('username', undefined)",
    ],
    [
      'insert, which types its options as any when only the row is named',
      "supabase.from('users').insert<{}>({}, { count: 'exact' })",
    ],
    [
      'upsert, likewise',
      "supabase.from('users').upsert<{}>({}, { count: 'exact', onConflict: 'id' })",
    ],
    [
      'update, likewise',
      "supabase.from('messages').update<{ message: string }>({ message: 'changed' }, { count: 'exact' })",
    ],
    ['delete, empty options type', "supabase.from('users').delete<{}>().eq('id', 1)"],
  ])('stays quiet for %s (control)', (_what, call) => {
    expect(escaped(read(call))).toEqual([])
  })
})
