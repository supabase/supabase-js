import { canEnumerate, rangesOf, variantsOf } from '../src/generate/requests'

const sig = (required: string[], optional: string[], body = false) => ({
  id: JSON.stringify([required, optional, body]),
  required,
  optional,
  body,
})
const keysOf = (keys: string[], signatures: ReturnType<typeof sig>[], maybe: string[]) =>
  variantsOf(keys, signatures, maybe).map((v) => v.keys)

describe('F10: the tail of the varying keys', () => {
  const SEVEN = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const EIGHT = [...SEVEN, 'h']

  it('is fully enumerated with one key, and every one of the 128 key sets is planned', () => {
    const overloads = [sig([], SEVEN), sig(['x'], [])]
    expect(canEnumerate(SEVEN, SEVEN, overloads)).toBe(true)
    const sets = new Set(keysOf(SEVEN, overloads, SEVEN).map((k) => k.join(',')))
    expect(sets.size).toBe(2 ** 7)
    // the maybe-keys may come in any order: the tail is the last of them
    expect(canEnumerate(SEVEN, [...SEVEN].reverse(), overloads)).toBe(true)
  })

  it('is incomplete with more than one key', () => {
    const overloads = [sig([], EIGHT), sig(['x'], [])]
    expect(canEnumerate(EIGHT, EIGHT, overloads)).toBe(false)
    // five keys sure, three maybe keys fit the head: no tail
    expect(canEnumerate(EIGHT, ['f', 'g', 'h'], overloads)).toBe(true)
    // round 56: no head and tail past the bound, the interval is one range and only the set as written is listed
    expect(keysOf(EIGHT, overloads, EIGHT)).toEqual([EIGHT])
    expect(rangesOf(EIGHT, overloads, EIGHT, 'POST')).toEqual([
      { lo: [], hi: EIGHT, overload: sig([], EIGHT).id, bodyFallback: false },
    ])
  })
})
