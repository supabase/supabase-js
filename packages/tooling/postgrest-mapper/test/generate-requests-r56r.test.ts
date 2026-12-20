import { canEnumerate, rangesOf, variantsOf } from '../src/generate/requests'

// Round 56 (r56r): the key sets past the enumeration bound are planned as one range per overload that takes them
// (`rangesOf`), the ones within it are listed (`variantsOf`), and whether a call is graded does not depend on ranges.

const sig = (id: string, required: string[], optional: string[], body = false) => ({
  id,
  required,
  optional,
  body,
})
const EIGHT = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const WIDE = sig('f(a..h)', [], EIGHT)
const BODY = sig('f(jsonb)', [''], [], true)

describe('the ranges of a call', () => {
  it('is one range per overload past the bound, none within it', () => {
    expect(rangesOf(EIGHT, [WIDE, BODY], EIGHT, 'POST')).toEqual([
      { lo: [], hi: EIGHT, overload: 'f(a..h)', bodyFallback: false },
      { lo: [], hi: EIGHT, overload: 'f(jsonb)', bodyFallback: true },
    ])
    // one key sure: seven vary, which the generator lists one by one
    expect(rangesOf(EIGHT, [WIDE, BODY], EIGHT.slice(1), 'GET')).toEqual([])
  })

  it('keeps the body fallback to a POST', () => {
    expect(rangesOf(EIGHT, [WIDE, BODY], EIGHT, 'GET')).toEqual([
      { lo: [], hi: EIGHT, overload: 'f(a..h)', bodyFallback: false },
    ])
  })

  it('skips an overload whose required keys the call cannot send', () => {
    const needsZ = sig('f(z, a..h)', ['z'], EIGHT)
    expect(rangesOf(EIGHT, [needsZ, WIDE], EIGHT, 'POST')).toEqual([
      { lo: [], hi: EIGHT, overload: 'f(a..h)', bodyFallback: false },
    ])
  })

  it('is none for an unknown key set or a function with one overload', () => {
    expect(rangesOf(null, [WIDE, BODY], [], 'POST')).toEqual([])
    expect(rangesOf(EIGHT, [WIDE], EIGHT, 'POST')).toEqual([])
  })

  it('lists only the set as written past the bound, and every set within it', () => {
    expect(variantsOf(EIGHT, [WIDE, BODY], EIGHT).map((v) => v.keys)).toEqual([EIGHT])
    expect(variantsOf(EIGHT, [WIDE, BODY], EIGHT.slice(1))).toHaveLength(2 ** 7)
  })

  it('leaves the grading to the listed key sets', () => {
    expect(canEnumerate(EIGHT, EIGHT, [WIDE, BODY])).toBe(false)
    expect(canEnumerate(EIGHT, EIGHT.slice(1), [WIDE, BODY])).toBe(true)
  })
})
