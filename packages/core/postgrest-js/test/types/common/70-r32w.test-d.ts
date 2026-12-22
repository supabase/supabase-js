import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F3: a function that returns ONE scalar says so (`SetofOptions.isScalar` with `isSetofReturn: false`)
// PostgREST answers a single scalar as the value itself, `coalesce(json_agg(pgrst_scalar)->0, 'null')` for the list and
// for `single()`, and `null` when a limit removes the row. What the value is cannot be read from its TypeScript type,
// which a declaration of a `jsonb` result can set to anything: `[1]` declared `number[]` is one value, not rows, and a
// document declared as an object is no row to project.
type One = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false; isScalar: true }
type NoMarker = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false }
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      // a jsonb function that returns the document `[1]`, declared `number[]`
      json_array: { Args: Record<string, never>; Returns: number[]; SetofOptions: One }
      // fc_settings: a jsonb document declared as an object
      settings: {
        Args: { owner_name: string }
        Returns: { foo: { baz: string } } | null
        SetofOptions: One
      }
      // jsonb as the generator prints it without a declaration
      raw_json: { Args: Record<string, never>; Returns: Json; SetofOptions: One }
      // a scalar that can be NULL
      maybe_int: { Args: Record<string, never>; Returns: number | null; SetofOptions: One }
      // no marker (an older Database, `supabase gen types`): the type decides, as before
      legacy_array: { Args: Record<string, never>; Returns: number[] }
      // `isSetofReturn: false` alone says a scalar array is one value, as before
      array_value: { Args: Record<string, never>; Returns: number[]; SetofOptions: NoMarker }
    }
  }
}
declare const db: PostgrestClient<Db>

// (a) an array is the value
const a0 = db.rpc('json_array')
type _70a = Expect<Equal<Data<typeof a0>, number[]>>
const a1 = db.rpc('json_array').limit(0)
type _70b = Expect<Equal<Data<typeof a1>, number[] | null>>
const a2 = db.rpc('json_array').single()
type _70c = Expect<Equal<Data<typeof a2>, number[]>>
const a3 = db.rpc('json_array').single().limit(0)
type _70d = Expect<Equal<Data<typeof a3>, number[] | null>>
// a document of any shape is one value too (`Json` has array members, which are not rows of it)
const a4 = db.rpc('raw_json').single()
type _70e = Expect<Equal<Data<typeof a4>, Json>>
const a5 = db.rpc('raw_json')
type _70f = Expect<Equal<Data<typeof a5>, Json>>

// (b) a projection of the scalar column is unproven, whatever object the document was declared as
const b0 = db.rpc('settings', { owner_name: 'ada' })
type _70g = Expect<Equal<Data<typeof b0>, { foo: { baz: string } } | null>>
const b1 = db.rpc('settings', { owner_name: 'ada' }).select('pgrst_scalar:pgrst_scalar->foo->>baz')
type _70h = Expect<Equal<Data<typeof b1>, unknown>>
const b2 = db
  .rpc('settings', { owner_name: 'ada' })
  .select('pgrst_scalar:pgrst_scalar->foo->>baz')
  .single()
type _70i = Expect<Equal<Data<typeof b2>, unknown>>
const b3 = db.rpc('settings', { owner_name: 'ada' }).single()
type _70j = Expect<Equal<Data<typeof b3>, { foo: { baz: string } } | null>>

// (c) controls: the NULL of a scalar stays, a Database that does not say reads the type as before
const c0 = db.rpc('maybe_int').select('pgrst_scalar::text')
type _70k = Expect<Equal<Data<typeof c0>, unknown>>
const c1 = db.rpc('legacy_array').single()
type _70l = Expect<Equal<Data<typeof c1>, number>>
const c2 = db.rpc('array_value').single()
type _70m = Expect<Equal<Data<typeof c2>, number[]>>
const c3 = db.rpc('array_value').limit(0)
type _70n = Expect<Equal<Data<typeof c3>, number[] | null>>

// ---- F7: a replacement of the data keeps what the element can be
// (a) the NULL element of a set of scalars is not stripped from the one `maybeSingle()` answers: `returns<number |
// null>()` states that the call may answer null, which `maybeSingle()` does for an empty set and which an element does
// too. `single()` asks for the row of the set, `{ pgrst_scalar: null }` for such an element.
const d0 = supabase.rpc('r32w_null_ints').maybeSingle().returns<number | null>().single()
type _70o = Expect<Equal<Data<typeof d0>, { pgrst_scalar: number | null }>>
const d1 = supabase
  .rpc('r32w_null_ints')
  .maybeSingle()
  .overrideTypes<number | null, { merge: false }>()
  .single()
type _70p = Expect<Equal<Data<typeof d1>, { pgrst_scalar: number | null }>>
const d2 = supabase.rpc('r32w_null_ints').maybeSingle().returns<number | null>()
type _70q = Expect<Equal<Data<typeof d2>, number | null>>
const d3 = supabase.rpc('r32w_null_ints').maybeSingle().cast<number | null>().single()
type _70r = Expect<Equal<Data<typeof d3>, { pgrst_scalar: number | null }>>
// one scalar that can be NULL, and a set of rows whose element can be NULL: no proof of a row either
const d4 = db.rpc('maybe_int').maybeSingle().returns<number | null>().single()
type _70s = Expect<Equal<Data<typeof d4>, number | null>>
// controls: an element that cannot be NULL keeps its proof; so does a call that states no NULL
const d5 = supabase.rpc('r26w_ints').maybeSingle().returns<number | null>().single()
type _70t = Expect<Equal<Data<typeof d5>, { pgrst_scalar: number }>>
const d6 = supabase.rpc('r32w_null_ints').maybeSingle().returns<number>().single()
type _70u = Expect<Equal<Data<typeof d6>, { pgrst_scalar: number }>>
const d7 = supabase.rpc('r32w_null_ints').maybeSingle()
type _70v = Expect<Equal<Data<typeof d7>, number | null>>

// (b) one scalar array: `maybeSingle()` takes the element out of the value, so the data it shows is no array any more,
// and a later `single()` answers the value, which a replacement of that element cannot rebuild. It is `unknown`.
const e0 = supabase.rpc('int_array_upto', { n: 1 }).maybeSingle().returns<number | null>().single()
type _70w = Expect<Equal<Data<typeof e0>, unknown>>
const e1 = supabase
  .rpc('int_array_upto', { n: 1 })
  .maybeSingle()
  .overrideTypes<number | null, { merge: false }>()
  .single()
type _70x = Expect<Equal<Data<typeof e1>, unknown>>
// the data shown is the element, as before
const e2 = supabase.rpc('int_array_upto', { n: 1 }).maybeSingle().returns<number | null>()
type _70y = Expect<Equal<Data<typeof e2>, number | null>>
// controls: the call itself, and a replacement of one value that holds the whole array
const e3 = supabase.rpc('int_array_upto', { n: 1 }).single()
type _70z = Expect<Equal<Data<typeof e3>, number[] | null>>
const e4 = supabase.rpc('int_array_upto', { n: 1 }).single().returns<number[]>().single()
type _70aa = Expect<Equal<Data<typeof e4>, number[]>>
// a document that may be an array: the same
const e5 = db.rpc('raw_json').maybeSingle().returns<number | null>().single()
type _70ab = Expect<Equal<Data<typeof e5>, unknown>>
// rows are not arrays: a row stays proven
const e6 = supabase.from('users').select('username').maybeSingle().returns<{ username: string }>()
type _70ac = Expect<Equal<Data<typeof e6>, { username: string } | null>>
