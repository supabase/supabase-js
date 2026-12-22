import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F6: a set of scalars is stated by the Database, not read from the TypeScript type of its elements
// The generator prints `SetofOptions.isScalar` (true for a set of scalars, false for a set of rows) from the routine
// descriptor. A function-result declaration can give a scalar set any value type (`jsonb` declared `{ a: number }`),
// which would pass for rows if the type were all there is: PostgREST answers `{"pgrst_scalar":{"a":1}}` for `single()`.
type Status = 'ONLINE' | 'OFFLINE'
type Row = { username: string; status: Status | null }
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]
type Scalar = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true; isScalar: true }
type Rows = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true; isScalar: false }
type NoMarker = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true }
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      // setof jsonb declared as `{ a: number }`
      jsons: { Args: Record<string, never>; Returns: { a: number }[]; SetofOptions: Scalar }
      // setof jsonb as the generator prints it without a declaration
      raw_jsons: { Args: Record<string, never>; Returns: Json[]; SetofOptions: Scalar }
      // setof record
      records: {
        Args: Record<string, never>
        Returns: Record<string, unknown>[]
        SetofOptions: Scalar
      }
      ints: { Args: Record<string, never>; Returns: (number | null)[]; SetofOptions: Scalar }
      // setof of an array of rows
      row_arrays: { Args: Record<string, never>; Returns: Row[][]; SetofOptions: Scalar }
      // RETURNS TABLE, a set of a composite type: rows
      table_set: { Args: Record<string, never>; Returns: Row[]; SetofOptions: Rows }
      composite_set: {
        Args: Record<string, never>
        Returns: (Row | null)[]
        SetofOptions: Rows
      }
      // no marker (an older Database, `supabase gen types`): the type decides, as before
      legacy_rows: { Args: Record<string, never>; Returns: { a: number }[]; SetofOptions: NoMarker }
      legacy_ints: { Args: Record<string, never>; Returns: number[]; SetofOptions: NoMarker }
      // one composite value that can be NULL, one nullable scalar
      maybe_row: { Args: Record<string, never>; Returns: Row | null }
      maybe_int: { Args: Record<string, never>; Returns: number | null }
    }
  }
}
declare const db: PostgrestClient<Db>

const j0 = db.rpc('jsons')
type _69a = Expect<Equal<Data<typeof j0>, { a: number }[]>>
const j1 = db.rpc('jsons').single()
type _69b = Expect<Equal<Data<typeof j1>, { pgrst_scalar: { a: number } }>>
const j2 = db.rpc('jsons').maybeSingle()
type _69c = Expect<Equal<Data<typeof j2>, { a: number } | null>>
// a projection of the scalar column is unproven, the one row of it too
const j3 = db.rpc('jsons').select('pgrst_scalar:pgrst_scalar->>missing')
type _69d = Expect<Equal<Data<typeof j3>, unknown[]>>
const j4 = db.rpc('jsons').select('pgrst_scalar:pgrst_scalar->>missing').single()
type _69e = Expect<Equal<Data<typeof j4>, unknown>>
// a cast of the element keeps the wrapper
const j5 = db.rpc('jsons').cast<{ b: string }>().single()
type _69f = Expect<Equal<Data<typeof j5>, { pgrst_scalar: { b: string } }>>
const j6 = db.rpc('raw_jsons').single()
type _69g = Expect<Equal<Data<typeof j6>, { pgrst_scalar: Json }>>
const j7 = db.rpc('records').single()
type _69h = Expect<Equal<Data<typeof j7>, { pgrst_scalar: Record<string, unknown> }>>
// controls: scalars and arrays of rows are as before
const j8 = db.rpc('ints').single()
type _69i = Expect<Equal<Data<typeof j8>, { pgrst_scalar: number | null }>>
const j9 = db.rpc('row_arrays').single()
type _69j = Expect<Equal<Data<typeof j9>, { pgrst_scalar: Row[] }>>
// a set of rows says so too, whatever the declaration holds
const r0 = db.rpc('table_set').single()
type _69k = Expect<Equal<Data<typeof r0>, Row>>
const r1 = db.rpc('composite_set').single()
type _69l = Expect<Equal<Data<typeof r1>, Row | null>>
// no marker: the element type decides (precision loss, kept for a Database that says nothing)
const l0 = db.rpc('legacy_rows').single()
type _69m = Expect<Equal<Data<typeof l0>, { a: number }>>
const l1 = db.rpc('legacy_ints').single()
type _69n = Expect<Equal<Data<typeof l1>, { pgrst_scalar: number }>>

// ---- F7: the response form is kept apart from a replacement of the displayed data
// (a) `single()` replaces the response with the object the caller states, which holds the element; a later
// `maybeSingle()` fetches the list again and takes the element, so the set of scalars is still one
const a1 = supabase.rpc('r26w_ints').single().cast<{ pgrst_scalar: number }>().maybeSingle()
type _69o = Expect<Equal<Data<typeof a1>, number | null>>
const a2 = supabase.rpc('r26w_ints').single().returns<{ pgrst_scalar: number }>().maybeSingle()
type _69p = Expect<Equal<Data<typeof a2>, number | null>>
const a3 = supabase
  .rpc('r26w_ints')
  .single()
  .overrideTypes<{ pgrst_scalar: number }, { merge: false }>()
  .maybeSingle()
type _69q = Expect<Equal<Data<typeof a3>, number | null>>
const a4 = supabase.rpc('r26w_ints').single().maybeSingle<{ pgrst_scalar: number }>()
type _69r = Expect<Equal<Data<typeof a4>, number | null>>
// ... and `single()` again answers the object that was stated
const a5 = supabase.rpc('r26w_ints').single().cast<{ pgrst_scalar: number }>().single()
type _69s = Expect<Equal<Data<typeof a5>, { pgrst_scalar: number }>>
const a6 = supabase.rpc('r26w_ints').single().cast<{ pgrst_scalar: number }>()
type _69t = Expect<Equal<Data<typeof a6>, { pgrst_scalar: number }>>
// the same for a Database that states the set
const a7 = db.rpc('jsons').single().cast<{ pgrst_scalar: { b: string } }>().maybeSingle()
type _69u = Expect<Equal<Data<typeof a7>, { b: string } | null>>

// (b) an element that is an array: `returns` takes the whole data, which `maybeSingle()` makes `Element | null`
const b1 = supabase.rpc('r26w_arrays').maybeSingle().returns<number[]>()
type _69v = Expect<Equal<Data<typeof b1>, number[] | null>>
const b2 = supabase.rpc('r26w_arrays').maybeSingle().overrideTypes<number[], { merge: false }>()
type _69w = Expect<Equal<Data<typeof b2>, number[] | null>>
const b3 = db.rpc('row_arrays').maybeSingle().returns<Row[]>()
type _69x = Expect<Equal<Data<typeof b3>, Row[] | null>>
// controls: the list and `single()` of the same set
const b4 = supabase.rpc('r26w_arrays').returns<number[][]>()
type _69y = Expect<Equal<Data<typeof b4>, number[][]>>
const b5 = supabase.rpc('r26w_arrays').single().returns<{ pgrst_scalar: number[] }>()
type _69z = Expect<Equal<Data<typeof b5>, { pgrst_scalar: number[] }>>
// a set of rows: `maybeSingle()` is one row, as before
const b6 = db.rpc('table_set').maybeSingle().returns<{ username: string }>()
type _69aa = Expect<Equal<Data<typeof b6>, { username: string } | null>>

// (c) a projection that is not the scalar stays opaque whatever the element is cast to
const c1 = supabase.rpc('r26w_ints').select('pgrst_scalar').cast<number>().single()
type _69ab = Expect<Equal<Data<typeof c1>, unknown>>
const c2 = supabase.rpc('r26w_ints').select('pgrst_scalar').cast<number>()
type _69ac = Expect<Equal<Data<typeof c2>, number[]>>
const c3 = supabase.rpc('r26w_ints').select('pgrst_scalar').cast<number>().maybeSingle()
type _69ad = Expect<Equal<Data<typeof c3>, number | null>>
const c4 = db.rpc('ints').select('pgrst_scalar::text').cast<number>().single()
type _69ae = Expect<Equal<Data<typeof c4>, unknown>>
const c5 = db.rpc('ints').select('pgrst_scalar::text').single()
type _69af = Expect<Equal<Data<typeof c5>, unknown>>

// ---- F10: the NULL alternative of a row is kept by a projection of it
const n1 = db.rpc('composite_set').select('username')
type _69ag = Expect<Equal<Data<typeof n1>, ({ username: string } | null)[]>>
const n2 = db.rpc('composite_set').select('username').single()
type _69ah = Expect<Equal<Data<typeof n2>, { username: string } | null>>
const n3 = db.rpc('maybe_row').select('username')
type _69ai = Expect<Equal<Data<typeof n3>, { username: string } | null>>
const n4 = db.rpc('maybe_row').select('*')
type _69aj = Expect<Equal<Data<typeof n4>, Row | null>>
// a scalar is no row: its projection is unknown, the NULL included
const n5 = db.rpc('maybe_int').select('pgrst_scalar::text')
type _69ak = Expect<Equal<Data<typeof n5>, unknown>>
const n6 = db.rpc('ints').select('pgrst_scalar::text')
type _69al = Expect<Equal<Data<typeof n6>, unknown[]>>
