import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 39: a relation name of `from()`, a schema name of `schema()` and a select string read out of an object that
// something else holds warn (`escaped-builder`), as the function name of `rpc()` does. The written candidates are still
// planned; a request that warned gives way to later findings.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const inFunction = (body: string[], params = ''): Result =>
  scan(['async function f(' + params + ') {', ...body.map((l) => `  ${l}`), '}'].join('\n'))

describe('a held relation name', () => {
  it('warns (the witness)', () => {
    const r = inFunction([
      "const cfg = { t: 'users' } as const",
      "Object.assign(cfg, { t: 'posts' })",
      "return await supabase.from(cfg.t).select('*')",
    ])
    expect(escaped(r)).toEqual([4])
    expect(r.selects.map((s) => (s.target.kind === 'r' ? s.target.relation : ''))).toEqual([
      'users',
    ])
  })

  it('warns for a mutation that starts the request', () => {
    const r = inFunction([
      "const cfg = { t: 'users' } as const",
      "Object.assign(cfg, { t: 'posts' })",
      'return await supabase.from(cfg.t).insert({ a: 1 })',
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('gives way a later finding of the request it starts', () => {
    const r = inFunction([
      "const cfg = { t: 'users' } as const",
      "Object.assign(cfg, { t: 'posts' })",
      "const q = supabase.from(cfg.t).select('id, channels(id)')",
      "q.match({ 'channels.id': -1 }).eq('id', 1)",
      'return await q',
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a literal, a once-read const and a parameter', () => {
    expect(escaped(inFunction(["return await supabase.from('users').select('*')"]))).toEqual([])
    expect(
      escaped(inFunction(["const t = 'users'", "return await supabase.from(t).select('*')"]))
    ).toEqual([])
    expect(escaped(inFunction(["return await supabase.from(t).select('*')"], 't: string'))).toEqual(
      []
    )
  })
})

describe('a held schema name', () => {
  it('gives way a later finding of the rpc request it starts', () => {
    const body = (s: string): string[] => [
      ...(s === 'cfg.s'
        ? ["const cfg = { s: 'public' } as const", "Object.assign(cfg, { s: 'other' })"]
        : []),
      `const q = supabase.schema(${s}).rpc('function_returning_row')`,
      'q.limit(0)',
      'return await q',
    ]
    // the control: the same discard on a literal schema is a finding
    expect(failing(inFunction(body("'public'"))).length).toBeGreaterThan(0)
    const r = inFunction(body('cfg.s'))
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('warns (the witness)', () => {
    const r = inFunction([
      "const cfg = { s: 'public' } as const",
      "Object.assign(cfg, { s: 'other' })",
      "return await supabase.schema(cfg.s).from('users').select('*')",
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('gives way a later finding of the request it starts', () => {
    const r = inFunction([
      "const cfg = { s: 'public' } as const",
      "Object.assign(cfg, { s: 'other' })",
      "const q = supabase.schema(cfg.s).from('users').select('id, channels(id)')",
      "q.match({ 'channels.id': -1 }).eq('id', 1)",
      'return await q',
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a literal and a parameter', () => {
    expect(
      escaped(inFunction(["return await supabase.schema('public').from('users').select('*')"]))
    ).toEqual([])
    expect(
      escaped(
        inFunction(["return await supabase.schema(s).from('users').select('*')"], 's: string')
      )
    ).toEqual([])
  })
})

describe('a held select string', () => {
  it('is a finding without the held string (control)', () => {
    const r = inFunction([
      "const q = supabase.from('users').select('id, channels(id)')",
      "q.match({ 'channels.id': -1 }).eq('id', 1)",
      'return await q',
    ])
    expect(failing(r)).toEqual([['discarded-widening', 3]])
  })

  it('warns (the witness)', () => {
    const r = inFunction([
      "const s = { cols: 'id' }",
      'mutate(s)',
      "return await supabase.from('users').select(s.cols)",
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('gives way a later finding of its request', () => {
    const r = inFunction([
      "const s = { cols: 'id, channels(id)' }",
      'mutate(s)',
      "const q = supabase.from('users').select(s.cols)",
      "q.match({ 'channels.id': -1 }).eq('id', 1)",
      'return await q',
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a literal, a column list, no argument, undefined, an unexported const and a parameter', () => {
    const quiet = (select: string, pre: string[] = [], params = ''): number[] =>
      escaped(inFunction([...pre, `return await supabase.from('users').select(${select})`], params))
    expect(quiet("'id'")).toEqual([])
    expect(quiet("['id'] as const")).toEqual([])
    expect(quiet('')).toEqual([])
    expect(quiet('undefined')).toEqual([])
    expect(quiet('c', ["const c = 'id'"])).toEqual([])
    expect(quiet('c', [], 'c: string')).toEqual([])
  })
})
