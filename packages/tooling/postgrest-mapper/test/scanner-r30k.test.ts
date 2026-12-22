import { scan } from './helpers'

// The SDK drops a key whose value is `undefined` from the request, so the scanner records the keys a call can carry
// (`keys`) and the ones of them that may be absent (`maybe`).
const scanOf = (args: string) =>
  scan(`
    async function f(name: string, other: number | undefined) {
      const absent = undefined
      const present = 1
      const q = supabase.rpc('function_returning_row', ${args})
      q.limit(1)
      await q
    }
  `)

// An argument that is not a stable literal warns at the argument (round 36: the warned-request rule), so the keys
// are read from the target the scanner records, not from a discarded-widening finding.
const targetOf = (args: string) => {
  const target = scanOf(args).selects[0]?.target
  return target?.kind === 'f' ? target : undefined
}

describe('the keys an rpc call can carry', () => {
  it('leaves out a key that is undefined itself, or through an unannotated const', () => {
    expect(targetOf('{ a: undefined, b: 1, absent }')).toMatchObject({ keys: ['b'] })
    expect(targetOf('{ a: undefined }')).toMatchObject({ keys: [] })
  })

  it('keeps a key written with a literal value, or an unannotated const that holds one', () => {
    const target = targetOf("{ a: 1, b: 'x', c: null, d: [1], e: { f: 1 }, present }")
    expect(target).toMatchObject({ keys: ['a', 'b', 'c', 'd', 'e', 'present'] })
    // round 39 (F11): an array is outside the proof grammar, but a key written with one is present, as it always was
    expect(target?.maybe).toBeUndefined()
  })

  it('lists a key whose value may be undefined as a maybe', () => {
    expect(
      targetOf('{ a: 1, other, b: name.length, c: g(), d: name ? 1 : undefined }')
    ).toMatchObject({
      keys: ['a', 'b', 'c', 'd', 'other'],
      maybe: ['b', 'c', 'd', 'other'],
    })
  })

  it('does not know the keys of a spread', () => {
    expect(targetOf('{ ...name }')).toMatchObject({ keys: null })
  })
})
