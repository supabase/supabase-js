import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: ReturnType<typeof scan>): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// `q` is an rpc call that answers with one row: a `limit` on it may remove the row, which the type does not say. The
// code under test starts at line 7.
const flow = (code: string) =>
  scan(`
  declare const onOne: ((row: unknown) => void) | undefined
  declare const holder: { run?: { call(x: unknown): void } } | undefined
  declare function register(q: unknown): void
  async function f(single: boolean, items: string[]) {
    const q = supabase.rpc('function_returning_row')
    ${code}
  }
`)

describe('a discard of a request that warned at or before it', () => {
  it('is a finding for a request that has not warned (positive control)', () => {
    expect(failing(flow('q.limit(0)\n    await q'))).toEqual(widening(7))
  })

  it.each([
    ['escaped to a function', 'register(q)'],
    ['given a header that changes the response', "q.setHeader('Accept', 'text/csv')"],
    ['used in a function that did not make it', 'items.forEach(() => q)'],
    ['used in a branch after a change', 'single && (await q.maybeSingle())\n    await q'],
  ])('is a warning, not a finding, once the request was %s', (_, before) => {
    const r = flow(`${before}\n    q.limit(0)\n    await q`)
    const line = before.split('\n').length + 7
    expect(failing(r).filter(([, l]) => l >= line)).toEqual([])
    expect(escaped(r).length).toBeGreaterThan(0)
  })

  it('is still a finding made before the request warned', () => {
    const r = flow('q.limit(0)\n    register(q)')
    expect(failing(r)).toEqual(widening(7))
    expect(escaped(r)).toEqual([8])
  })

  it.each([
    ['a sequence', 'register(q), q.limit(0), 0'],
    ['a logical and', 'single && (register(q), q.limit(0), 0)'],
    ['a void', 'void (register(q), q.limit(0), 0)'],
  ])('is graded after the warnings of the same expression (%s)', (_, code) => {
    const r = flow(code)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('keeps a finding that comes first in the same expression', () => {
    const r = flow('q.limit(0), register(q), 0')
    expect(failing(r)).toEqual(widening(7))
  })

  it('is a warning after a request was passed, whichever receiver of the chain discards', () => {
    const r = flow('register(q)\n    q.eq("id", 1).limit(0)')
    expect(failing(r)).toEqual([])
  })
})

describe('a use after a change that may be skipped', () => {
  // The change is on line 7, the use after it.
  it.each([
    ['an optional call', 'onOne?.(await q.maybeSingle())\n    if (!onOne) return await q'],
    [
      'an optional method call',
      'holder?.run?.call(await q.maybeSingle())\n    if (!holder) return await q',
    ],
    [
      'an argument after an optional link',
      'holder?.run!.call(await q.maybeSingle())\n    if (!holder) return await q',
    ],
    [
      'a computed key after an optional link',
      'const k = holder?.[await q.maybeSingle()]\n    if (!holder) return await q',
    ],
    [
      'a computed key below an optional link',
      'const k = holder?.run![await q.limit(0)]\n    if (!holder) return await q',
    ],
    [
      'a computed key of a call after an optional link',
      'holder?.run!.call[await q.maybeSingle()]()\n    if (!holder) return await q',
    ],
    [
      'a destructuring default',
      'const { row = await q.maybeSingle() } = { row: undefined }\n    return await q',
    ],
    [
      'a default value of an array pattern',
      'const [row = await q.maybeSingle()] = items\n    return await q',
    ],
    [
      'the block of a try, used in its catch',
      'try {\n      await q.maybeSingle()\n    } catch {\n      return await q\n    }',
    ],
    [
      'the block of a try, used in its finally',
      'try {\n      await q.maybeSingle()\n    } finally {\n      await q\n    }',
    ],
    [
      'the block of a try, used after it',
      'try {\n      await q.maybeSingle()\n    } catch {}\n    return await q',
    ],
  ])('is a warning at the use for %s', (_, code) => {
    const r = flow(code)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toHaveLength(1)
  })

  it.each([
    [
      'a computed key before the optional link',
      'const k = items[await q.maybeSingle()]?.length\n    return await q',
    ],
    [
      'a computed key of a parenthesized chain',
      'const k = (holder?.run)![await q.maybeSingle()]\n    return await q',
    ],
    ['a plain call', 'onOne(await q.maybeSingle())\n    return await q'],
    ['a call that is not optional', 'holder.run.call(await q.maybeSingle())\n    return await q'],
    [
      'the argument of a call on a parenthesized chain',
      ';(holder?.run)!.call(await q.maybeSingle())\n    return await q',
    ],
    ['a straight line', 'await q.maybeSingle()\n    return await q'],
    [
      'a change and a use in the same try block',
      'try {\n      await q.maybeSingle()\n      await q\n    } catch {}',
    ],
    ['a change before the try', 'await q.maybeSingle()\n    try {\n      await q\n    } catch {}'],
  ])('keeps the finding for %s (positive control)', (_, code) => {
    const r = flow(code)
    const found = failing(r)
    expect(found.length).toBeGreaterThan(0)
    expect(found.every(([kind]) => kind === 'discarded-widening')).toBe(true)
  })

  it('is a warning for a use after a change in the try, with a change before it too', () => {
    const r = flow(
      'await q.eq("id", 1).maybeSingle()\n    try {\n      await q.csv()\n    } catch {}\n    await q'
    )
    // the first change dominates both later uses: findings; the one in the try is only a warning at the last use
    expect(failing(r)).toEqual(widening(9, 11))
    expect(escaped(r)).toEqual([11])
  })
})
