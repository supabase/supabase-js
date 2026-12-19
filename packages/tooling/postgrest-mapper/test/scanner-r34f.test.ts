import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: ReturnType<typeof scan>): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// `q` is an rpc call that answers with one row: a `limit` on it may remove the row, which the type does not say. The
// code under test starts at line 4.
const flow = (code: string) =>
  scan(`
  async function f(single: boolean, items: string[]) {
    const q = supabase.rpc('function_returning_row')
    ${code}
  }
`)

// A finding the generator may drop (a `limit` of a function that answers with a set) must not stand for what else runs
// while the request is held: the warning is made from the window alone. No `await` in the window of a touch, which
// would warn by itself. The held builder `q.throwOnError()` is on line 5.
describe('a request held while a touch that no finding reports runs', () => {
  const held = (...inputs: string[]) =>
    flow(`await Promise.all([\n      q.throwOnError(),\n      ${inputs.join(',\n      ')},\n    ])`)

  it.each([
    ['a conditional change', ['void q.limit(0)', 'void (single && q.maybeSingle())']],
    ['a call that changes nothing', ['void q.limit(0)', 'void q.retry(false)']],
    ['a suspension', ['q.limit(0)', 'await Promise.resolve(items)']],
  ])('warns for %s next to a reported change', (_, inputs) => {
    const r = held(...inputs)
    expect(failing(r)).toContainEqual(['discarded-widening', 6])
    expect(escaped(r)).toContain(5)
  })

  it('does not warn when the change is the only thing that runs meanwhile', () => {
    const r = held('void q.limit(0)')
    expect(failing(r)).toEqual(widening(6))
    expect(escaped(r)).toEqual([])
  })
})

describe('a use after a change that does not come before it on every path', () => {
  it.each([
    ['the alternatives of a conditional', 'return single ? await q.maybeSingle() : await q'],
    ['an if and what follows it', 'if (single) return await q.maybeSingle()\n    return await q'],
    ['the right of a logical and', 'single && (await q.maybeSingle())\n    await q'],
    [
      'the right of a nullish coalescing',
      'const a = single ?? (await q.maybeSingle())\n    await q',
    ],
    [
      'the case of a switch',
      'switch (items.length) {\n      case 1:\n        await q.maybeSingle()\n        break\n      default:\n        await q\n    }',
    ],
    [
      'a catch block',
      'try {\n      await work()\n    } catch (e) {\n      await q.maybeSingle()\n    }\n    await q',
    ],
    [
      'a finally block',
      'try {\n      await work()\n    } finally {\n      await q.maybeSingle()\n    }\n    await q',
    ],
    [
      'the else of an if',
      'if (single) {\n      log()\n    } else {\n      await q.maybeSingle()\n    }\n    await q',
    ],
  ])('is a warning, not a failure, for %s', (_, code) => {
    const r = flow(code)
    expect(failing(r)).toEqual([])
    expect(escaped(r).length).toBeGreaterThan(0)
  })

  it('warns at the use, naming the branch', () => {
    const r = flow('if (single) return await q.maybeSingle()\n    return await q')
    expect(escaped(r)).toEqual([5])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')!.reason).toMatch(/branch/)
  })

  it('is a warning for a change in a loop that the use follows', () => {
    const r = flow('for (const item of items) {\n      await q.maybeSingle()\n    }\n    await q')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toContain(5)
  })

  it('is a warning for a change in a callback that the use follows', () => {
    const r = flow('const run = async () => await q.maybeSingle()\n    await q')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toContain(4)
  })

  it('stays a failure where the change comes first on every path', () => {
    expect(failing(flow('const a = q.limit(0)\n    await q.throwOnError()'))).toEqual(widening(5))
    expect(failing(flow('await q.maybeSingle()\n    await q'))).toEqual(widening(5))
    expect(failing(flow('const a = q.limit(0)\n    if (single) {\n      await q\n    }'))).toEqual(
      widening(6)
    )
    expect(
      failing(flow('if (single) {\n      await q.maybeSingle()\n      await q\n    }'))
    ).toEqual(widening(6))
    // r36f: a change in the block of a `try` may be skipped by an earlier throw, so a use after it only warns
    const tried = flow(
      'try {\n      await q.maybeSingle()\n    } catch (e) {\n      log(e)\n    }\n    await q'
    )
    expect(failing(tried)).toEqual([])
    expect(escaped(tried)).toEqual([9])
    expect(failing(flow('const a = (await q.maybeSingle()) && single\n    await q'))).toEqual(
      widening(5)
    )
    expect(
      failing(flow('const a = single ? 1 : 2\n    await q.maybeSingle()\n    await q'))
    ).toEqual(widening(6))
  })

  it('does not report the same request again once it warned', () => {
    const r = flow(
      'if (single) await q.maybeSingle()\n    await q\n    const a = q.limit(0)\n    await q.throwOnError()'
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })
})

describe('a use that already warned', () => {
  it('contributes no failure when it is in a callback', () => {
    const r = flow(
      'const first = async () => await q.maybeSingle()\n    const second = async () => await q'
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 5])
  })

  it('is not compared with a later use once the request escaped', () => {
    const r = flow('register(q)\n    const a = q.limit(0)\n    await q.throwOnError()')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('keeps the findings made before the request escaped', () => {
    const r = flow('const a = q.limit(0)\n    await q.throwOnError()\n    register(q)')
    expect(failing(r)).toEqual(widening(5))
    expect(escaped(r)).toEqual([6])
  })

  it('does not report a change made while a warned request is held', () => {
    const r = flow('register(q)\n    await Promise.all([q.throwOnError(), await q.limit(0)])')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toContain(4)
  })
})

describe('the header a builder is given', () => {
  const header = (call: string, declarations = ''): number[] =>
    escaped(
      scan(`
        async function f(name: string, id: string, other: { name: string }) {
          ${declarations}
          const q = supabase.from('users').select('username')
          ${call}
          return await q.throwOnError()
        }
      `)
    )

  it.each([
    "q.setHeader('Prefer', 'return=minimal')",
    "q.setHeader('prefer', 'return=minimal')",
    "q.setHeader('Range', '1-1')",
    "q.setHeader('range-unit', 'items')",
    "q.setHeader('Accept-Profile', 'other')",
    "q.setHeader('Content-Profile', 'other')",
    "q.setHeader(`Prefer`, 'return=minimal')",
    'q.setHeader(other.name, id)',
    "q.setHeader(['x-id'][0], id)",
    "q.setHeader('x-' + 'id', id)",
  ])('warns for %s', (call) => {
    expect(header(call)).toEqual([5])
  })

  it.each([
    ['q.setHeader(h.name, id)', "const h = { name: 'x-id' }\n          h.name = 'Accept'"],
    ['q.setHeader(PREFER, id)', "const PREFER = 'prefer'"],
    ['q.setHeader(ALIAS, id)', "const PREFER = 'Prefer'\n          const ALIAS = PREFER"],
    ['q.setHeader(NAME, id)', "const NAME: string = 'x-id'"],
    ['q.setHeader(NAME, id)', "let NAME = 'x-id'"],
  ])('warns for %s where the name is not a constant string', (call, declarations) => {
    expect(header(call, declarations).length).toBeGreaterThan(0)
  })

  it.each([
    ["q.setHeader('x-request-id', id)", ''],
    ['q.setHeader(`x-request-id`, id)', ''],
    ['q.setHeader(TRACE, id)', "const TRACE = 'x-trace-id'"],
    ['q.setHeader(ALIAS, id)', "const TRACE = 'x-trace-id'\n          const ALIAS = TRACE"],
    // a member of a const object literal nothing else reads is the string written there
    ['q.setHeader(H.name, id)', "const H = { name: 'x-id' }"],
    ['q.setHeader(H.name, id)', "const H = { name: 'x-id' } as const"],
    ["q.setHeader('Content-Type', 'application/json')", ''],
  ])('does not warn for %s', (call, declarations) => {
    expect(header(call, declarations)).toEqual([])
  })

  it('keeps tracing a request given a header that does not change the response', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        q.setHeader('x-request-id', 'a')
        await q.limit(0)
        return await q.throwOnError()
      }
    `)
    expect(failing(r)).toEqual(widening(6))
    expect(escaped(r)).toEqual([])
  })

  it('stops comparing a request that was given a header that changes the response', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        q.setHeader('Prefer', 'return=minimal')
        await q.limit(0)
        return await q.throwOnError()
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })
})

describe('the promise chain of a combinator', () => {
  const q = "const q = supabase.rpc('function_returning_row')"
  const chain = (expression: string) =>
    scan(`
      async function f() {
        ${q}
        ${expression}
      }
    `)

  it.each([
    [
      'a non-null assertion',
      'await Promise.all([q.throwOnError()])!.then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'a parenthesis',
      'await (Promise.all([q.throwOnError()])).then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'an assertion',
      'await (Promise.all([q.throwOnError()]) as Promise<unknown>).then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'a satisfies',
      'await (Promise.all([q.throwOnError()]) satisfies Promise<unknown>).then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'an angle assertion',
      'await (<Promise<unknown>>Promise.all([q.throwOnError()])).then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'an optional chain',
      'await Promise.all([q.throwOnError()])?.then((rows) => rows, (await q.limit(0), undefined))',
    ],
    [
      'a wrapper between two result methods',
      'await Promise.all([q.throwOnError()]).then((rows) => rows)!.catch((await q.limit(0), undefined))',
    ],
    [
      'a wrapper before a finally',
      'await Promise.all([q.throwOnError()]).catch((e) => e)!.finally((await q.limit(0), undefined))',
    ],
  ])('is read through %s', (_, expression) => {
    const r = chain(expression)
    expect(failing(r)).toEqual(widening(4))
    expect(escaped(r)).toEqual([4])
  })

  it('still reads the plain chain', () => {
    const r = chain(
      'await Promise.all([q.throwOnError()]).then((rows) => rows, (await q.limit(0), undefined))'
    )
    expect(failing(r)).toEqual(widening(4))
  })
})
