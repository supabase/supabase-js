import { representativesOf } from '../src/generate/requests'

// Round 58 (r58r): a range whose two ends are both ambiguous is planned at one more key set, an interior one that only
// the range's overload takes by its names, so the planner can say what the range answers (`representativesOf`).

const sig = (id: string, required: string[], optional: string[], body = false) => ({
  id,
  required,
  optional,
  body,
})
const KS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8']
const WIDE = ['a', ...KS]
// `s119_amb`: the integer overload, `(a text)` and the text overload that requires every key
const INT = sig('f(int)', ['a'], KS)
const ONE = sig('f(a)', ['a'], [])
const ALL = sig('f(all)', WIDE, [])
const range = (overload: string, bodyFallback = false) => ({
  lo: ['a'],
  hi: WIDE,
  overload,
  bodyFallback,
})

describe('the interior key set of a range', () => {
  it('is the one more key that an overload taking the lower end does not allow', () => {
    // `{a}` is `(a text)`'s too: its one more key `k1` is not allowed, and no other overload takes `{a, k1}`
    expect(representativesOf(range('f(int)'), [INT, ONE, ALL])).toEqual([['a', 'k1']])
  })

  it('is the upper end without one key that an overload taking it requires, when climbing runs out of keys', () => {
    // each overload that requires the keys up to `ki` takes the set the climb reaches next: it ends at the upper end
    const chain = KS.map((_, i) => sig(`f(k1..k${i + 1})`, ['a', ...KS.slice(0, i + 1)], []))
    const rivals = [INT, ONE, ...chain]
    // `{a, k2..k8}` is nobody else's: removing `k1`, which the upper end's own rival `f(k1..k8)` requires
    expect(representativesOf(range('f(int)'), rivals)).toEqual([['a', ...KS.slice(1)]])
  })

  it('is none when an end is taken by no other overload: the planner dispatches that end to the range', () => {
    expect(representativesOf(range('f(int)'), [INT, ALL])).toEqual([])
    expect(representativesOf(range('f(int)'), [INT, ONE])).toEqual([])
  })

  it('is none when another overload takes every key set of the range', () => {
    // the same names under other types: every key set of either is ambiguous
    const text = sig('f(text)', ['a'], KS)
    expect(representativesOf(range('f(int)'), [INT, text])).toEqual([])
  })

  it('is none when the keys that tell the overloads apart are all taken, climbing up or down', () => {
    const chain = KS.map((_, i) => sig(`f(k1..k${i + 1})`, ['a', ...KS.slice(0, i + 1)], []))
    const tail = KS.map((_, i) => sig(`f(k${i + 1}..k8)`, ['a', ...KS.slice(i)], []))
    expect(representativesOf(range('f(int)'), [INT, ONE, ...chain, ...tail])).toEqual([])
  })

  it('is a set no overload takes by its names, for the body fallback of a POST', () => {
    const body = sig('f(jsonb)', [''], [], true)
    expect(representativesOf(range('f(jsonb)', true), [ONE, ALL, body])).toEqual([['a', 'k1']])
    // the overload that takes the whole range by its names leaves nothing for the fallback
    expect(representativesOf(range('f(jsonb)', true), [INT, body])).toEqual([])
  })
})
