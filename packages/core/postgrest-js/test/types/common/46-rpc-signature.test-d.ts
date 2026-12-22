import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const maybeNum: number | undefined
declare const maybeStr: string | undefined
declare const flag: boolean

// A function with one overload is dispatched by its signature, not by the key set: `sig_fn` takes the required `id` and
// any subset of eight optional keys, and has one call per method. Its calls are not listed by subset, so the
// number of optional keys costs nothing and nothing stops at six.

// ---- every subset is a call of the signature
const s1 = supabase.rpc('sig_fn', { id: 1 })
type _46a = Expect<Equal<Data<typeof s1>, 'post'>>
const s2 = supabase.rpc('sig_fn', { id: 1, a: 2 })
type _46b = Expect<Equal<Data<typeof s2>, 'post'>>
const s3 = supabase.rpc('sig_fn', { id: 1, b: 'x', g: 3, v: { any: ['json'] } })
type _46c = Expect<Equal<Data<typeof s3>, 'post'>>
const s4 = supabase.rpc('sig_fn', { id: 1, a: 1, b: 'x', c: true, d: 1, e: 2, f: 3, g: 4, v: null })
type _46d = Expect<Equal<Data<typeof s4>, 'post'>>

// ---- a key outside the signature, a missing required key and a wrong value are refused
// @ts-expect-error Argument of type '[{ id: number; nope: number; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, nope: 1 })
// @ts-expect-error Argument of type '[{ a: number; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { a: 1 })
// @ts-expect-error Argument of type '"sig_fn"' is not assignable to parameter of type
supabase.rpc('sig_fn', {})
// @ts-expect-error Argument of type '[{ id: number; b: number; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, b: 2 })
// @ts-expect-error Argument of type '[{ id: string; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 'x' })
// the value of every key is checked, whichever others are sent
// @ts-expect-error Argument of type '[{ id: number; a: number; c: string; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, a: 1, c: 'x' })

// ---- undefined is the omission of a key, null is a value the signature has to take
const u1 = supabase.rpc('sig_fn', { id: 1, a: undefined })
type _46e = Expect<Equal<Data<typeof u1>, 'post'>>
const u2 = supabase.rpc('sig_fn', { id: 1, a: maybeNum, b: maybeStr })
type _46f = Expect<Equal<Data<typeof u2>, 'post'>>
// @ts-expect-error Argument of type '[{ id: number; a: null; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, a: null })
// a Json parameter takes null
const u3 = supabase.rpc('sig_fn', { id: 1, v: null })
type _46g = Expect<Equal<Data<typeof u3>, 'post'>>
// a key whose value may be undefined is still checked for the value it may have
// @ts-expect-error Argument of type '[{ id: number; a: string | undefined; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, a: 'x' as string | undefined })
// a required key that may be undefined may be left out: the request has no id
// @ts-expect-error Argument of type '[{ id: number | undefined; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: maybeNum })

// ---- an object of a declared type has the keys it declares
declare const declared: { id: number; a?: number; b?: string }
const t1 = supabase.rpc('sig_fn', declared)
type _46h = Expect<Equal<Data<typeof t1>, 'post'>>
declare const declaredBad: { id: number; a?: string }
// @ts-expect-error Argument of type '[{ id: number; a?: string | undefined; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', declaredBad)
declare const declaredNoId: { id?: number; a?: number }
// @ts-expect-error Argument of type '[{ id?: number | undefined; a?: number | undefined; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', declaredNoId)

// ---- a union of argument objects: each member is checked on its own
declare const members: { id: number } | { id: number; a: number }
const m1 = supabase.rpc('sig_fn', members)
type _46i = Expect<Equal<Data<typeof m1>, 'post'>>
declare const badMember: { id: number } | { a: number }
// @ts-expect-error Argument of type '[{ id: number; } | { a: number; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', badMember)
declare const badValue: { id: number } | { id: number; a: string }
// @ts-expect-error Argument of type '[{ id: number; } | { id: number; a: string; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', badValue)

// ---- the method is one call of the signature, and GET and HEAD keep their refusals
const g1 = supabase.rpc('sig_fn', { id: 1, a: 2 }, { get: true })
type _46j = Expect<Equal<Data<typeof g1>, 'get'>>
const g2 = supabase.rpc('sig_fn', { id: 1 }, { head: true })
type _46k = Expect<Equal<Data<typeof g2>, null>>
const g3 = supabase.rpc('sig_fn', { id: 1 }, { get: flag })
type _46l = Expect<Equal<Data<typeof g3>, 'get' | 'post'>>
// an operator-looking string is refused in the query string of a GET and a HEAD, not in a POST body
// @ts-expect-error Argument of type '[{ id: number; v: string; }, { get: true; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, v: 'eq.1' }, { get: true })
// @ts-expect-error Argument of type '[{ id: number; v: string; }, { head: true; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, v: 'eq.1' }, { head: true })
const g4 = supabase.rpc('sig_fn', { id: 1, v: 'eq.1' })
type _46m = Expect<Equal<Data<typeof g4>, 'post'>>
// an object is encoded into the query string
const g5 = supabase.rpc('sig_fn', { id: 1, v: { x: 1 } }, { get: true })
type _46n = Expect<Equal<Data<typeof g5>, 'get'>>
// a key left out or `undefined` is not sent, whatever its value would have been
const g6 = supabase.rpc('sig_fn', { id: 1, v: undefined }, { get: true })
type _46o = Expect<Equal<Data<typeof g6>, 'get'>>
// the refusal of the signature applies to the GET call as it does to the POST one
// @ts-expect-error Argument of type '[{ id: number; nope: number; }, { get: true; }]' is not assignable to parameter of type
supabase.rpc('sig_fn', { id: 1, nope: 1 }, { get: true })

// ---- overloads are told apart by the key set, so each overload is its own signature call
const o1 = supabase.rpc('by_optional', { c: 1 })
type _46p = Expect<Equal<Data<typeof o1>, 'c'>>
const o2 = supabase.rpc('by_optional', { e: 'x' })
type _46q = Expect<Equal<Data<typeof o2>, 'e'>>
// an ambiguous overload is the planner's error, whatever the argument
// @ts-expect-error Argument of type '[{ a: string; }]' is not assignable to parameter of type
supabase.rpc('postgrest_unresolvable_function', { a: 'x' })

// ---- a client over a Database the generator did not plan checks the same signature
type Plain = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      plain_fn: {
        Args: {
          id: number
          a?: number
          b?: string
          c?: boolean
          d?: number
          e?: number
          f?: number
          g?: number
        }
        Returns: string
      }
    }
  }
}
declare const plain: PostgrestClient<Plain>
const p1 = plain.rpc('plain_fn', { id: 1, g: 2 })
type _46r = Expect<Equal<Data<typeof p1>, string>>
const p2 = plain.rpc('plain_fn', { id: 1, a: undefined, b: maybeStr })
type _46s = Expect<Equal<Data<typeof p2>, string>>
// @ts-expect-error Argument of type '[{ id: number; nope: number; }]' is not assignable to parameter of type
plain.rpc('plain_fn', { id: 1, nope: 1 })
// @ts-expect-error Argument of type '[{ id: number; b: number; }]' is not assignable to parameter of type
plain.rpc('plain_fn', { id: 1, b: 2 })
// @ts-expect-error Argument of type '[{ a: number; }]' is not assignable to parameter of type
plain.rpc('plain_fn', { a: 1 })
