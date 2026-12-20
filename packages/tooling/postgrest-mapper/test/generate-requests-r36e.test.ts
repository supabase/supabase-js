import { canEnumerate, variantsOf } from '../src/generate/requests'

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

const SEVEN = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
// migration 114: `s114_search(a..g)` (every argument defaults) and `s114_search(x)`
const SEARCH = [sig([], SEVEN), sig(['x'], [])]

describe('F6: an unknown key set and a whole-body overload', () => {
  // migration 116: `s116_body(jsonb)` and `s116_body(text DEFAULT ...)`, both unnamed
  it('is never listed for an unknown key set, whatever the other overloads', () => {
    expect(canEnumerate(null, [], [sig([], [], true), sig([], ['q'])])).toBe(false)
    expect(canEnumerate(null, [], [sig([], ['q']), sig(['x'], [])])).toBe(true)
  })
})

describe('F5: more varying keys than the planner enumerates', () => {
  it('plans the call that omits the last two keys, whatever order the maybe-keys come in', () => {
    // five keys that are sure in practice (read from a const literal) and two declared `undefined`-able ones
    for (const maybe of [
      SEVEN,
      ['f', 'g', 'a', 'b', 'c', 'd', 'e'],
      ['a', 'b', 'c', 'd', 'e', 'g', 'f'],
    ]) {
      // exactly seven varying keys are fully enumerated (round 38)
      expect(canEnumerate(SEVEN, maybe, SEARCH)).toBe(true)
      expect(keysOf(SEVEN, SEARCH, maybe)).toContainEqual(['a', 'b', 'c', 'd', 'e'])
    }
  })

  it('keeps the previous bound (tail present) and every single omission next to it', () => {
    const sets = keysOf(SEVEN, SEARCH, SEVEN)
    expect(sets).toContainEqual(['b', 'c', 'd', 'e', 'f', 'g'])
    expect(sets).toContainEqual(['g'])
    for (const k of SEVEN) expect(sets).toContainEqual(SEVEN.filter((v) => v !== k))
    // the round-33 bound: the first six vary and the last one is absent
    expect(sets).toContainEqual([])
    expect(sets).toContainEqual(['a', 'c', 'e'])
  })

  it('does not change what fits the bound', () => {
    const six = SEVEN.slice(0, 6)
    expect(keysOf(six, [sig([], six), sig(['x'], [])], six)).toHaveLength(2 ** 6)
  })
})
