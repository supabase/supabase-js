import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Json } from '../fixture/db'
import type { Data, Equal, Expect } from '../helpers'

// Round 36, the response replacements of one value that may be an array, and of a scalar array element
// (test/types/common/71-r34t.test-d.ts holds the round-34 transitions; the generated declarations of migration 115 are
// checked against them in packages/tooling/postgrest-mapper/test/generate-consumer-r36t.test.ts).

// the database the generator prints for `s115_nested` (one jsonb document, `[[1]]`): its `Returns` is the `Json` type,
// which admits arrays and values that are none
type One = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false; isScalar: true }
type Db = {
  public: {
    Tables: {
      arr: {
        Row: { id: number; tags: (number[] | null)[] }
        Insert: {}
        Update: {}
        Relationships: []
      }
    }
    Views: {}
    Functions: {
      nested: { Args: Record<string, never>; Returns: Json; SetofOptions: One }
      nothing: { Args: Record<string, never>; Returns: number | null; SetofOptions: One }
    }
  }
}
declare const db: PostgrestClient<Db>

// ---- F7: a result that admits arrays and other values contradicts no declaration
// the wire value `[[1]]` is unwrapped to `[1]` by `maybeSingle()`: the replacement states it
const a0 = db.rpc('nested').maybeSingle().returns<number[] | null>()
type _72a = Expect<Equal<Data<typeof a0>, number[] | null>>
const a1 = db.rpc('nested').maybeSingle().overrideTypes<number[] | null, { merge: false }>()
type _72b = Expect<Equal<Data<typeof a1>, number[] | null>>
const a2 = db.rpc('nested').maybeSingle().overrideTypes<number[] | null>()
type _72c = Expect<Equal<Data<typeof a2>, number[] | null>>
const a3 = db.rpc('nested').maybeSingle().cast<number[]>()
type _72d = Expect<Equal<Data<typeof a3>, number[] | null>>
// the declaration is the caller's, kept whole: its array alternative is not stripped (`[1]` is still `number[]`)
const a4 = db.rpc('nested').maybeSingle().returns<number[] | number | null>()
type _72e = Expect<Equal<Data<typeof a4>, number[] | number | null>>
// a readonly array is an array
const a5 = db.rpc('nested').maybeSingle().returns<readonly number[] | null>()
type _72f = Expect<Equal<Data<typeof a5>, readonly number[] | null>>
// the same without `maybeSingle()`: the document itself
const a6 = db.rpc('nested').returns<number[][]>()
type _72g = Expect<Equal<Data<typeof a6>, number[][]>>
const a7 = db.rpc('nested').returns<{ a: number } | number[][]>()
type _72h = Expect<Equal<Data<typeof a7>, { a: number } | number[][]>>
// controls: a result that is known still refuses the other shape
const a8 = supabase.rpc('int_array_upto', { n: 2 }).returns<{ id: number }>()
type _72i = Expect<
  Equal<
    typeof a8,
    {
      Error: 'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> for array results or .single() to convert the result to a single object'
    }
  >
>
// a readonly array is the array a known array result takes
const r0 = supabase.from('users').select('username').returns<readonly { username: string }[]>()
type _72j = Expect<Equal<Data<typeof r0>, { username: string }[]>>
const r1 = supabase
  .from('users')
  .select('username')
  .overrideTypes<readonly { username: string }[]>()
type _72k = Expect<Equal<Data<typeof r1>, { username: string }[]>>
// `null` states no shape: it is taken as written whatever the result is
const n0 = supabase.rpc('s115_mixed', { b: 1 }).returns<null>()
type _72l = Expect<Equal<Data<typeof n0>, null>>
const n1 = db.rpc('nothing').returns<null>()
type _72m = Expect<Equal<Data<typeof n1>, null>>
const n2 = supabase.rpc('int_array_upto', { n: 2 }).returns<null>()
type _72n = Expect<Equal<Data<typeof n2>, null>>

// ---- F8: the default merge takes a scalar element whole
// `r26w_arrays` is a set of `int[]` that can hold one NULL element (`s115_null_arrays`): the element stays nullable
const m0 = supabase.rpc('r26w_arrays').overrideTypes<(number[] | null)[]>()
type _72o = Expect<Equal<Data<typeof m0>, (number[] | null)[]>>
const m1 = supabase.rpc('r26w_arrays').overrideTypes<(number[] | null)[]>().single()
type _72p = Expect<Equal<Data<typeof m1>, { pgrst_scalar: number[] | null }>>
const m2 = supabase.rpc('r26w_arrays').overrideTypes<(number[] | null)[]>().maybeSingle()
type _72q = Expect<Equal<Data<typeof m2>, number[] | null>>
// the nested array of an embedded or array-valued field is taken whole too
const m3 = db
  .from('arr')
  .select('id, tags')
  .overrideTypes<{ id: number; tags: (number[] | null)[] }[]>()
type _72r = Expect<Equal<Data<typeof m3>, { id: number; tags: (number[] | null)[] }[]>>
const m4 = db
  .from('arr')
  .select('id, tags')
  .overrideTypes<{ id: number; tags: (number | null)[] }[]>()
type _72s = Expect<Equal<Data<typeof m4>, { id: number; tags: (number | null)[] }[]>>
// controls: an object element still merges with the result's, a null it admits stays
const m5 = supabase
  .from('users')
  .select('username, status')
  .overrideTypes<{ status: 'A' | 'B' }[]>()
type _72t = Expect<Equal<Data<typeof m5>, { username: string; status: 'A' | 'B' }[]>>

// ---- F10: a replacement after `maybeSingle()` repeated, and a call whose forms differ in cardinality
// the first replacement lists the element (`s115_nested`'s document is `[[1]]`, `maybeSingle()` takes `[1]`): the
// descriptor it makes is no set of scalars, so an accurate second one keeps the first result
declare const nested: 's115_nested'
declare const mixedNames: 's115_nested' | 'r26w_arrays'
const c0 = supabase.rpc(nested).maybeSingle().cast<number[]>().cast<number[]>()
type _72u = Expect<Equal<Data<typeof c0>, number[] | null>>
const c1 = supabase.rpc(nested).maybeSingle().returns<number[] | null>().returns<number[] | null>()
type _72v = Expect<Equal<Data<typeof c1>, number[] | null>>
const c2 = supabase
  .rpc(nested)
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
  .cast<number[]>()
type _72w = Expect<Equal<Data<typeof c2>, number[] | null>>
// and what a later `single()` answers is still the document, which the element does not rebuild
const c3 = supabase.rpc(nested).maybeSingle().cast<number[]>().cast<number[]>().single()
type _72x = Expect<Equal<Data<typeof c3>, unknown>>
// an untyped call keeps its `any` after the repeat, as after the first replacement
declare const untyped: PostgrestClient<any>
const c4 = untyped.rpc('f').maybeSingle().cast<number[]>().cast<number[]>()
type _72y = Expect<Equal<Data<typeof c4>, number[] | null>>
const c5 = untyped.rpc('f').maybeSingle().cast<number[]>().cast<number[]>().single()
type _72z = Expect<Equal<Data<typeof c5>, any>>
// controls: a set of scalars is still a set of scalars (the element, wrapped by `single()`), once or twice
const c6 = supabase.rpc('r26w_arrays').cast<number[] | null>().cast<number[] | null>().single()
type _72aa = Expect<Equal<Data<typeof c6>, { pgrst_scalar: number[] | null }>>
// a dispatch between a document and a set takes one element row for both: the document may be an array that the
// element is no part of, so what the one value answers is `unknown` (precision loss)
const d0 = supabase.rpc(mixedNames).returns<(number[] | null)[]>().single()
type _72ab = Expect<Equal<Data<typeof d0>, unknown>>
const d1 = supabase.rpc(mixedNames).overrideTypes<(number[] | null)[], { merge: false }>()
type _72ac = Expect<Equal<Data<typeof d1>, unknown>>
// controls: a dispatch whose one value is no array keeps its types (71-r34t.test-d.ts), and so does each member alone
const d2 = supabase.rpc('s115_nested').returns<number[][]>()
type _72ad = Expect<Equal<Data<typeof d2>, number[][]>>
const d3 = supabase.rpc('r26w_arrays').returns<(number[] | null)[]>().single()
type _72ae = Expect<Equal<Data<typeof d3>, { pgrst_scalar: number[] | null }>>
