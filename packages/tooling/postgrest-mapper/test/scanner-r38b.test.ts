import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 38, the proof contract (`classify`, `resolve.ts`): what the scanner takes for proof of a value, its presence,
// absence, stability or harmlessness is a closed grammar, and every other shape is planned conservatively and warns where
// it can matter.
// - (a) a primitive literal, inline or through unannotated, unexported, same-file consts (read any number of times);
// - (b) a plain object literal, inline or through such consts that the use is the only read of;
// - (c) one direct member of such an object, written as a primitive literal.
// Candidate keys, methods and operands are still collected from every source the scanner can follow; only the proof is
// bounded.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

const targetOf = (r: Result, index = 0) => {
  const target = r.selects[index]?.target
  if (target?.kind !== 'f') throw new Error('expected a function target')
  return target
}

describe('(c): at most one direct member', () => {
  it('proves a direct member of an object nothing else reads', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    expect(targetOf(r).maybe).toBeUndefined()
    expect(escaped(r)).toEqual([])
    // the key is sure: every key set gives the finding
    expect(failing(r)).toEqual([['discarded-widening', 4]])
  })

  it('does not prove a member two levels down: a maybe-key, planned both ways and quiet', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const config = { opts: { p: 1 } }',
        "  const q = supabase.rpc('s106_pick', { p: config.opts.p })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
    expect(escaped(r)).toEqual([])
    // not a proof of presence: the generator grades the finding by the key sets (`answerOf`)
    expect(r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind))[0]?.rpc?.[0]).toMatchObject({
      maybe: ['p'],
    })
  })

  it('warns at a two-level member of an object something else reads: it may have changed', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const config = { opts: { p: 1 } }',
        '  Object.assign(config.opts, { p: undefined })',
        "  const q = supabase.rpc('s106_pick', { p: config.opts.p })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
    // the candidate the static type gives is still planned
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
  })

  it('does not prove a member whose value is an object: quiet, a maybe-key', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: { v: 1 } }',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
    expect(escaped(r)).toEqual([])
  })

  it('does not prove an array, and plans its key as sent', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const list = [1]',
        "  const q = supabase.rpc('s106_pick', { p: list })",
        '  await q',
        '}'
      )
    )
    // round 39 (F11): a key written with an array is present whether or not the array is proven
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    expect(targetOf(r).maybe).toBeUndefined()
    expect(escaped(r)).toEqual([])
  })

  it('does not prove a member of an annotated const: a maybe-key', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts: { p: number } = { p: 1 }',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
    expect(escaped(r)).toEqual([])
  })
})

describe('(a): a primitive alias is proof however often it is read', () => {
  it('proves a const read twice', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const id = -1',
        "  const a = supabase.from('messages').select('id, channels(id)')",
        "  a.match({ 'channels.id': id })",
        "  const b = supabase.from('messages').select('id, channels(id)')",
        "  b.match({ 'channels.id': id })",
        '  await a',
        '  await b',
        '}'
      )
    )
    expect(failing(r)).toEqual([
      ['discarded-widening', 4],
      ['discarded-widening', 6],
    ])
    expect(escaped(r)).toEqual([])
  })

  it('proves a chain of aliases and a primitive undefined: the match sends nothing', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const a = undefined',
        '  const b = a',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.match({ 'channels.id': b })",
        "  q.match({ 'channels.id': a })",
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('(b): an object literal is proof where nothing else reads it', () => {
  it('proves a once-read object: its keys are what the match sends', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const filters = { 'channels.id': 1 }",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match(filters)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([['discarded-widening', 4]])
    expect(escaped(r)).toEqual([])
  })

  it('warns where a reused object matters, and still plans its keys (the strict consumer)', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const args = { n: 1, extra: 2 }',
        "  const a = supabase.rpc('s106_pick', args)",
        "  const b = supabase.rpc('s106_pick', args)",
        '  await a',
        '  await b',
        '}'
      )
    )
    // the keys of a held object are the candidate the static type gives, not proof that they are what is sent
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'] })
    expect(escaped(r)).toEqual([3, 4])
  })

  it('plans GET and POST for a once-read options object: TypeScript widens the boolean, quiet', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const options = { get: true }',
        "  const a = supabase.rpc('s106_pick', {}, options)",
        '  await a',
        '}'
      )
    )
    expect(r.selects.map((s) => s.target.kind === 'f' && s.target.method)).toEqual(['GET', 'POST'])
    expect(escaped(r)).toEqual([])
  })

  it('plans every method of a reused options object and warns', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const options = { get: true }',
        "  const a = supabase.rpc('s106_pick', {}, options)",
        '  console.log(options)',
        '  await a',
        '}'
      )
    )
    expect(r.selects.map((s) => s.target.kind === 'f' && s.target.method)).toEqual([
      'GET',
      'HEAD',
      'POST',
    ])
    expect(escaped(r)).toEqual([3])
  })
})

describe('a match whose every property may be undefined', () => {
  it('is a warning on an embed, a finding for the property that is sure', () => {
    const r = scan(
      program(
        'async function f(maybe: number | undefined) {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.match({ 'channels.id': 1 })",
        "  q.match({ 'channels.id': maybe })",
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([['discarded-widening', 3]])
    expect(escaped(r)).toEqual([4])
  })

  it('is a finding only when every key set gives it: partial on an rpc root', () => {
    const r = scan(
      program(
        'async function f(maybe: number | undefined) {',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match({ username: maybe })',
        '  q.match({ username: 1 })',
        '  await q',
        '}'
      )
    )
    const entries = r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind))
    expect(entries.map((c) => [c.location.line, c.partial ?? false])).toEqual([
      [3, true],
      [4, false],
    ])
  })
})
