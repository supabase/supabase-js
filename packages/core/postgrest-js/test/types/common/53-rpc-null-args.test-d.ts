import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const nullableText: string | null
declare const maybeText: string | undefined
declare const json: import('../../../src/index').JsonIn
declare const flag: boolean

// An argument takes NULL (`p: T | null`, and an optional `p?: T | null`). A NULL a call sends is a key it sends:
// omitting the argument selects the default, so `{ search: null }` is the overload with `search` and `{}` is not. GET
// and HEAD carry the arguments in the query string, where `String(null)` is the text 'null': their argument types
// exclude NULL, so a call that can send either refuses a value that holds it.

// ---- POST: a required and an optional argument take NULL
const p1 = supabase.rpc('null_sig', { a: null, c: 'x' })
type _53a = Expect<Equal<Data<typeof p1>, 'post'>>
const p2 = supabase.rpc('null_sig', { a: 1, b: null, c: 'x' })
type _53b = Expect<Equal<Data<typeof p2>, 'post'>>
const p3 = supabase.rpc('null_sig', { a: 1, c: 'x' })
type _53c = Expect<Equal<Data<typeof p3>, 'post'>>
const p4 = supabase.rpc('null_sig', {
  a: nullableText === null ? null : 1,
  b: nullableText,
  c: 'x',
})
type _53d = Expect<Equal<Data<typeof p4>, 'post'>>
// NULL is no value for a key the function does not take, or for a type that is not the argument's
// @ts-expect-error Argument of type '[{ a: null; c: string; d: null; }]' is not assignable to parameter of type
supabase.rpc('null_sig', { a: null, c: 'x', d: null })
// @ts-expect-error Argument of type '[{ a: null; b: number; c: string; }]' is not assignable to parameter of type
supabase.rpc('null_sig', { a: null, b: 1, c: 'x' })

// ---- the NULL a call sends is a key it sends: it selects the overload that has the key
const o1 = supabase.rpc('null_search', { cid: 1, search: null })
type _53e = Expect<Equal<Data<typeof o1>, { id: number; rank: number }[]>>
const o2 = supabase.rpc('null_search', { cid: null })
type _53f = Expect<Equal<Data<typeof o2>, { id: number }[]>>
// control: left out, or undefined (the runtime drops it), the key is not sent
const o3 = supabase.rpc('null_search', { cid: 1 })
type _53g = Expect<Equal<Data<typeof o3>, { id: number }[]>>
const o4 = supabase.rpc('null_search', { cid: 1, search: undefined })
type _53h = Expect<Equal<Data<typeof o4>, { id: number }[]>>
// a value that may be undefined is a maybe-key: either key set may be sent
const o5 = supabase.rpc('null_search', { cid: 1, search: nullableText ?? maybeText })
type _53i = Expect<Equal<Data<typeof o5>, ({ id: number } | { id: number; rank: number })[]>>
// a value that is a string or NULL is a key that is sent
const o6 = supabase.rpc('null_search', { cid: 1, search: nullableText })
type _53j = Expect<Equal<Data<typeof o6>, { id: number; rank: number }[]>>

// ---- GET and HEAD: the query string has no NULL
// control: a value that holds none
const g1 = supabase.rpc('null_search', { cid: 1, search: 'x' }, { get: true })
type _53k = Expect<Equal<Data<typeof g1>, { id: number; rank: number }[]>>
const g2 = supabase.rpc('null_search', { cid: 1 }, { get: true })
type _53l = Expect<Equal<Data<typeof g2>, { id: number }[]>>
// a key that is not sent, and the method POST, are free to hold NULL
supabase.rpc('null_search', { cid: 1, search: undefined }, { get: true })
supabase.rpc('null_search', { cid: 1, search: null }, { get: false })
// @ts-expect-error GET and HEAD cannot send NULL for 'search'
supabase.rpc('null_search', { cid: 1, search: null }, { get: true })
// @ts-expect-error GET and HEAD cannot send NULL for 'cid'
supabase.rpc('null_search', { cid: null }, { head: true })
// a value whose type holds NULL is refused, a flag that may ask for GET asks for the refusal too
// @ts-expect-error GET and HEAD cannot send NULL for 'search'
supabase.rpc('null_search', { cid: 1, search: nullableText }, { get: true })
// @ts-expect-error GET and HEAD cannot send NULL for 'search'
supabase.rpc('null_search', { cid: 1, search: null }, { get: flag })
// `Json` holds NULL
// @ts-expect-error GET and HEAD cannot send NULL for 'v'
supabase.rpc('probe', { v: json }, { get: true })
// a maybe-key is refused on the value without `undefined`
// @ts-expect-error GET and HEAD cannot send NULL for 'search'
supabase.rpc('null_search', { cid: 1, search: null as string | null | undefined }, { get: true })
