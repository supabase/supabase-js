import { canEnumerate, variantsOf } from '../src/generate/requests'
import { scan } from './helpers'

const sig = (required: string[], optional: string[], body = false) => ({
  id: JSON.stringify([required, optional, body]),
  required,
  optional,
  body,
})
const keysOf = (
  keys: string[] | null,
  signatures: ReturnType<typeof sig>[],
  maybe: string[] = []
) => variantsOf(keys, signatures, maybe).map((v) => v.keys)

const SIX = ['a', 'b', 'c', 'd', 'e', 'f']

describe('F4: the key sets a call can serialize that select an overload', () => {
  const overloads = [sig(SIX, ['z']), sig(['term'], [])]

  it('plans the six-key and the seven-key calls of seven maybe-keys', () => {
    const all = [...SIX, 'z']
    expect(keysOf(all, overloads, all)).toEqual([all, SIX])
    expect(canEnumerate(all, all, overloads)).toBe(true)
  })

  it('leaves out a key set no overload takes, and plans the written one to say why', () => {
    expect(keysOf(['a', 'x'], overloads, ['a', 'x'])).toEqual([['a', 'x']])
  })

  it('plans a key an overload takes as required only with it', () => {
    // `a` may be dropped only for an overload that has no use for it: here none
    expect(keysOf(['a', 'b'], [sig(['a', 'b'], [])], ['a', 'b'])).toEqual([['a', 'b']])
    // the sure key `b` is not the overload's: it selects only the other one
    expect(keysOf(['a', 'b'], [sig(['a'], []), sig(['b'], ['a'])], ['a'])).toEqual([
      ['a', 'b'],
      ['b'],
    ])
  })

  it('keeps the dispatch incomplete when one overload has more than seven optional maybe-keys', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const many = [sig([], optional), sig(['x'], [])]
    // seven varying keys leave one tail key, which is fully enumerated (generate-requests-r38e); eight do not
    expect(canEnumerate(optional, optional, many)).toBe(true)
    const eight = [...optional, 'h']
    expect(canEnumerate(eight, eight, [sig([], eight), sig(['x'], [])])).toBe(false)
    // the first six vary with the last one sent or absent, and each key that is the one left out (see
    // generate-requests-r34e and generate-requests-r36e)
    const sets = keysOf(optional, many, optional)
    expect(sets).toContainEqual(optional)
    expect(sets).toContainEqual(['g'])
    expect(sets).toContainEqual(['b', 'c', 'd', 'e', 'f', 'g'])
    expect(sets).toContainEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(sets).toContainEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('treats an unnamed json overload as one any key set selects', () => {
    expect(keysOf(['a'], [sig([], [], true)], ['a'])).toEqual([['a'], []])
  })
})

describe('F5: an unknown key set', () => {
  it('is listed when every overload can be: each overload at its required keys and any optional ones', () => {
    const overloads = [sig(['user_row'], []), sig(['active_user_row'], [])]
    expect(canEnumerate(null, [], overloads)).toBe(true)
    expect(keysOf(null, overloads)).toEqual([['active_user_row'], ['user_row']])
  })

  it('is not when an overload has more than six optional keys', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(canEnumerate(null, [], [sig(['id'], optional), sig(['x'], [])])).toBe(false)
  })
})

describe('F12: a POST request keeps the argument object it is given', () => {
  // the keys the scanner takes from `args` of `rpc('function_returning_row', args)`; `rest` follows it in the function
  const scanned = (declaration: string, rest = '') =>
    scan(`
      ${declaration}
      async function f() {
        const q = supabase.rpc('function_returning_row', args)
        ${rest}
        q.limit(1)
        await q
      }
    `)
  // round 36: an argument that warns leaves no discarded-widening finding, so the keys come from the recorded target
  const keysOf = (declaration: string, rest = '') => {
    const target = scanned(declaration, rest).selects[0]?.target
    return target?.kind === 'f' ? target.keys : undefined
  }
  const warned = (declaration: string, rest = '') =>
    scanned(declaration, rest).coverage.some(
      (c) => c.kind === 'escaped-builder' && c.reason.includes('argument object')
    )

  it('is evidence while the call is the only use of it', () => {
    expect(keysOf('const args = { p: 1 }')).toEqual(['p'])
    expect(warned('const args = { p: 1 }')).toBe(false)
    expect(keysOf('const base = { p: 1 }; const args = base')).toEqual(['p'])
    expect(warned('const base = { p: 1 }; const args = base')).toBe(false)
  })

  // round 34: the keys are the plan, the warning says they are not proof of what the request sends
  it.each([
    ['const args = { p: 1 }', 'Object.assign(args, { p: undefined })'],
    ['const args = { p: 1 }', 'args.p = undefined'],
    ['const args = { p: 1 }; const other = args', ''],
    ['const base = { p: 1 }; const args = base', 'base.p = 2'],
  ])('keeps its keys with a warning once the program reads it anywhere else: %s %s', (d, rest) => {
    expect(keysOf(d, rest)).toEqual(['p'])
    expect(warned(d, rest)).toBe(true)
  })

  it('keeps its keys with a warning when another module can change it', () => {
    expect(keysOf('export const args = { p: 1 }')).toEqual(['p'])
    expect(warned('export const args = { p: 1 }')).toBe(true)
  })

  it('does not apply to an object written in the call', () => {
    expect(
      scan(`
        async function f() {
          const q = supabase.rpc('function_returning_row', { p: 1 })
          q.limit(1)
          await q
        }
      `).coverage.find((c) => c.rpc)?.rpc?.[0]?.keys
    ).toEqual(['p'])
  })
})
