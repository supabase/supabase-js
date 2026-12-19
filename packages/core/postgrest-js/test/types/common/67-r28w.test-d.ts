import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F7: a replacement of the element type of a set of scalars keeps what the wire does with the set
// `cast<T>()` takes the type of one element (what the list and `maybeSingle()` hold) and keeps the response shape, so
// `single()` still answers the one row as `{ pgrst_scalar: element }`. The deprecated `single<T>()` and
// `maybeSingle<T>()` mean `cast<T>().single()` and `cast<T>().maybeSingle()`; `returns` and `overrideTypes` replace
// the result as the caller sees it: the array before `single()`, which keeps the wire's wrapper, the object after it,
// which is the data already and takes none again.
const cast = supabase.rpc('r26w_ints').cast<number>()
type _67a = Expect<Equal<Data<typeof cast>, number[]>>
const castOne = supabase.rpc('r26w_ints').cast<number>().single()
type _67b = Expect<Equal<Data<typeof castOne>, { pgrst_scalar: number }>>
const castMaybe = supabase.rpc('r26w_ints').cast<number>().maybeSingle()
type _67c = Expect<Equal<Data<typeof castMaybe>, number | null>>
const typedOne = supabase.rpc('r26w_ints').single<number>()
type _67d = Expect<Equal<Data<typeof typedOne>, { pgrst_scalar: number }>>
const typedMaybe = supabase.rpc('r26w_ints').maybeSingle<number>()
type _67e = Expect<Equal<Data<typeof typedMaybe>, number | null>>
const returnsOne = supabase.rpc('r26w_ints').returns<number[]>().single()
type _67f = Expect<Equal<Data<typeof returnsOne>, { pgrst_scalar: number }>>
const overrideOne = supabase.rpc('r26w_ints').overrideTypes<number[], { merge: false }>().single()
type _67g = Expect<Equal<Data<typeof overrideOne>, { pgrst_scalar: number }>>
// the cast of the array of a set of arrays
const castArrays = supabase.rpc('r26w_arrays').cast<string[]>().single()
type _67h = Expect<Equal<Data<typeof castArrays>, { pgrst_scalar: string[] }>>
// a cast to `any` keeps the marker too
const castAny = supabase.rpc('r26w_ints').cast<any>().single()
type _67i = Expect<Equal<Data<typeof castAny>, { pgrst_scalar: any }>>

// ... after `single()` the response is the object the caller sees: replacing it adds no second wrapper
const oneCast = supabase.rpc('r26w_ints').single().cast<{ pgrst_scalar: bigint }>()
type _67j = Expect<Equal<Data<typeof oneCast>, { pgrst_scalar: bigint }>>
const oneReturns = supabase.rpc('r26w_ints').single().returns<{ pgrst_scalar: bigint }>()
type _67k = Expect<Equal<Data<typeof oneReturns>, { pgrst_scalar: bigint }>>
const oneOverride = supabase
  .rpc('r26w_ints')
  .single()
  .overrideTypes<{ pgrst_scalar: bigint }, { merge: false }>()
type _67l = Expect<Equal<Data<typeof oneOverride>, { pgrst_scalar: bigint }>>
// ... and `maybeSingle()` after a cast is still the element, which the list holds
const maybeOverride = supabase
  .rpc('r26w_ints')
  .maybeSingle()
  .overrideTypes<bigint, { merge: false }>()
type _67m = Expect<Equal<Data<typeof maybeOverride>, bigint | null>>
// controls: one scalar and a set of rows have no wrapper to keep
const scalarCast = supabase.rpc('get_status', { name_param: 'x' }).cast<string>().single()
type _67n = Expect<Equal<Data<typeof scalarCast>, string>>
const rowsCast = supabase
  .rpc('get_user_messages', { user_name: 'x' })
  .cast<{ id: number }>()
  .single()
type _67o = Expect<Equal<Data<typeof rowsCast>, { id: number }>>

// ---- F6: the Database fallback reads the wire from what the declaration says of the set
// `SetofOptions.to` is `''` for every set that names no table: a function that returns TABLE or a composite type is
// rows (PostgREST answers `{ username, status }` for `single()`), a set of primitives or of arrays is a set of scalars
// (`{ pgrst_scalar: value }`), and an element that could be either (`Json`, `unknown`, a record) stays rows.
type Status = 'ONLINE' | 'OFFLINE'
type Row = { username: string; status: Status | null }
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]
type SetOf<To extends string> = { from: '*'; to: To; isOneToOne: false; isSetofReturn: true }
type Value = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false }
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      // RETURNS TABLE(username text, status user_status): a set of rows that names no table
      table_set: { Args: Record<string, never>; Returns: Row[]; SetofOptions: SetOf<''> }
      // a set of a composite type, with a nullable element
      composite_set: {
        Args: Record<string, never>
        Returns: (Row | null)[]
        SetofOptions: SetOf<''>
      }
      // setof integer, setof an enum
      ints: { Args: Record<string, never>; Returns: (number | null)[]; SetofOptions: SetOf<''> }
      statuses: { Args: Record<string, never>; Returns: Status[]; SetofOptions: SetOf<''> }
      // setof integer[], setof a table's rows as arrays
      int_arrays: {
        Args: Record<string, never>
        Returns: (number[] | null)[]
        SetofOptions: SetOf<''>
      }
      row_arrays: { Args: Record<string, never>; Returns: Row[][]; SetofOptions: SetOf<''> }
      // setof jsonb, setof record: ambiguous
      jsons: { Args: Record<string, never>; Returns: Json[]; SetofOptions: SetOf<''> }
      records: {
        Args: Record<string, never>
        Returns: Record<string, unknown>[]
        SetofOptions: SetOf<''>
      }
      unknowns: { Args: Record<string, never>; Returns: unknown[]; SetofOptions: SetOf<''> }
      // setof a table
      table_rows: { Args: Record<string, never>; Returns: Row[]; SetofOptions: SetOf<'rows'> }
      // integer[], one scalar array
      int_array: { Args: { n: number }; Returns: number[] | null; SetofOptions: Value }
      // one scalar, one status
      one_int: { Args: Record<string, never>; Returns: number }
    }
  }
}
declare const db: PostgrestClient<Db>

// a set that names no table, of rows: one row, as the list has it
const t1 = db.rpc('table_set')
type _67p = Expect<Equal<Data<typeof t1>, Row[]>>
const t2 = db.rpc('table_set').single()
type _67q = Expect<Equal<Data<typeof t2>, Row>>
const t3 = db.rpc('table_set').maybeSingle()
type _67r = Expect<Equal<Data<typeof t3>, Row | null>>
// ... which a column select reads as the rows of a relation are read
const t4 = db.rpc('table_set').select('username')
type _67s = Expect<Equal<Data<typeof t4>, { username: string }[]>>
const t5 = db.rpc('table_set').select('username').single()
type _67t = Expect<Equal<Data<typeof t5>, { username: string }>>
const c1 = db.rpc('composite_set').single()
type _67u = Expect<Equal<Data<typeof c1>, Row | null>>
// a set of a table is rows as before
const t6 = db.rpc('table_rows').single()
type _67v = Expect<Equal<Data<typeof t6>, Row>>

// a set of primitives or arrays is a set of scalars
const s1 = db.rpc('ints').single()
type _67w = Expect<Equal<Data<typeof s1>, { pgrst_scalar: number | null }>>
const s2 = db.rpc('statuses').single()
type _67x = Expect<Equal<Data<typeof s2>, { pgrst_scalar: Status }>>
const s3 = db.rpc('int_arrays').single()
type _67y = Expect<Equal<Data<typeof s3>, { pgrst_scalar: number[] | null }>>
const s4 = db.rpc('row_arrays').single()
type _67z = Expect<Equal<Data<typeof s4>, { pgrst_scalar: Row[] }>>
const s5 = db.rpc('ints').maybeSingle()
type _67aa = Expect<Equal<Data<typeof s5>, number | null>>

// an element that may be an object (`Json`, a record) or is unknown stays rows: the list is typed as written, and
// `single()` is the element type, which for `jsonb` includes the wrapped `{ pgrst_scalar }` (precision loss: not named)
const j0 = db.rpc('jsons')
type _67ab = Expect<Equal<Data<typeof j0>, Json[]>>
const j1 = db.rpc('jsons').single()
type _67ac = Expect<Equal<Data<typeof j1>, Json>>
const j2 = db.rpc('records').single()
type _67ad = Expect<Equal<Data<typeof j2>, Record<string, unknown>>>
const j3 = db.rpc('unknowns').single()
type _67am = Expect<Equal<Data<typeof j3>, unknown>>

// ---- F13: a projection of a call known to answer a scalar can change its value and its name
// (`pgrst_scalar:pgrst_scalar->>0` of `[1]` answers the text `"1"`, `pgrst_scalar::text` the text of the value)
const p1 = db.rpc('int_array', { n: 1 })
type _67ae = Expect<Equal<Data<typeof p1>, number[] | null>>
const p2 = db.rpc('int_array', { n: 1 }).select('pgrst_scalar:pgrst_scalar->>0')
type _67af = Expect<Equal<Data<typeof p2>, unknown>>
const p3 = db.rpc('int_array', { n: 1 }).select()
type _67ag = Expect<Equal<Data<typeof p3>, number[] | null>>
const p4 = db.rpc('one_int').select('pgrst_scalar::text')
type _67ah = Expect<Equal<Data<typeof p4>, unknown>>
const p5 = db.rpc('one_int').select()
type _67ai = Expect<Equal<Data<typeof p5>, number>>
// a set of scalars
const p6 = db.rpc('ints').select('pgrst_scalar::text')
type _67aj = Expect<Equal<Data<typeof p6>, unknown[]>>
const p7 = db.rpc('ints').select('pgrst_scalar::text').single()
type _67ak = Expect<Equal<Data<typeof p7>, unknown>>
// an array of arrays is a set of scalars too, with no declaration of the kind
type Legacy = {
  public: {
    Tables: {}
    Views: {}
    Functions: { legacy: { Args: Record<string, never>; Returns: number[] } }
  }
}
declare const legacy: PostgrestClient<Legacy>
const l1 = legacy.rpc('legacy').select('pgrst_scalar::text')
type _67al = Expect<Equal<Data<typeof l1>, unknown[]>>
