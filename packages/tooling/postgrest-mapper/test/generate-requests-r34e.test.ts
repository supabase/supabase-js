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
const without = (keys: string[], ...out: string[]) => keys.filter((k) => !out.includes(k))

describe('F5: an overload with more varying keys than the planner enumerates', () => {
  const overloads = [sig([], SEVEN), sig(['x'], [])]

  it('keeps the tail keys present, and every single omission', () => {
    const sets = keysOf(SEVEN, overloads, SEVEN)
    // exactly one tail key (round 38): both six-key power sets are every key set, so the list is complete
    expect(canEnumerate(SEVEN, SEVEN, overloads)).toBe(true)
    // the seven-key call, and the six-key call of each key being the one that is `undefined`
    expect(sets).toContainEqual(SEVEN)
    for (const k of SEVEN) expect(sets).toContainEqual(without(SEVEN, k))
    // `a..f` varied with `g` kept: the previous bound's sets, whatever the other keys are
    expect(sets).toContainEqual(['b', 'c', 'd', 'e', 'f', 'g'])
    expect(sets).toContainEqual(['g'])
    expect(sets).toContainEqual(['a', 'g'])
    // with `g` sent, or (generate-requests-r36e) absent: the first six vary
    expect(sets).toHaveLength(2 ** 6 + 2 ** 6)
  })

  it('does not change what fits the bound', () => {
    const six = SEVEN.slice(0, 6)
    const fits = keysOf(six, [sig([], six), sig(['x'], [])], six)
    expect(canEnumerate(six, six, [sig([], six), sig(['x'], [])])).toBe(true)
    expect(fits).toHaveLength(2 ** 6)
  })

  it('keeps the keys the call carries for sure and the overload requires', () => {
    // `r` is required and carried for sure, `a..g` vary
    const sets = keysOf(['r', ...SEVEN], [sig(['r'], SEVEN), sig(['x'], [])], SEVEN)
    expect(sets).toContainEqual(['b', 'c', 'd', 'e', 'f', 'g', 'r'])
    expect(sets).toContainEqual(['a', 'b', 'c', 'd', 'e', 'f', 'r'])
    for (const set of sets) expect(set).toContain('r')
  })
})
