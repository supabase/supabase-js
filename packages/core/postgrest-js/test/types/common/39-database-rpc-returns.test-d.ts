import type { PostgrestClient } from '../../../src/index'
import type { Data, Equal, Expect } from '../helpers'

// A Database no planned entry describes (so its functions are read from it) says what a function returns in `Returns`
// and, as `supabase gen types` does, how many in `SetofOptions`: a set is an array with a value per element, which
// `single()` and `maybeSingle()` take one of, while an array of a function that returns one is that value. No
// `SetofOptions` is a Database from before it was there: an array is read as a set, as in v2. This file runs under both
// policies, so none of its calls may be rejected.
type Row = { id: number; name: string }
type SetOf<To extends string> = { from: '*'; to: To; isOneToOne: false; isSetofReturn: true }
type Value = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false }
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      // setof integer
      ints: { Args: Record<string, never>; Returns: (number | null)[]; SetofOptions: SetOf<''> }
      // setof integer[]
      int_arrays: {
        Args: Record<string, never>
        Returns: (number[] | null)[]
        SetofOptions: SetOf<''>
      }
      // setof a table
      rows: { Args: Record<string, never>; Returns: Row[]; SetofOptions: SetOf<'rows'> }
      // a row
      one_row: { Args: { id: number }; Returns: Row }
      // integer[]
      int_array: { Args: { n: number }; Returns: number[] | null; SetofOptions: Value }
      // void
      nothing: { Args: Record<string, never>; Returns: undefined }
      nothing_void: { Args: Record<string, never>; Returns: void }
      // no SetofOptions
      legacy_array: { Args: Record<string, never>; Returns: number[] }
      // the wrap of a Database from before: one row of a set function over a table
      wrapped: {
        Args: Record<string, never>
        Returns: Row
        SetofOptions: { from: '*'; to: 'rows'; isOneToOne: true; isSetofReturn: true }
      }
    }
  }
}
declare const db: PostgrestClient<Db>

// ---- a set is an array of its elements
const s1 = db.rpc('ints')
type _s1 = Expect<Equal<Data<typeof s1>, (number | null)[]>>
const s2 = db.rpc('ints').single()
// PostgREST unwraps the `pgrst_scalar` column of the singular handler for one scalar only: a set answers it
type _s2 = Expect<Equal<Data<typeof s2>, { pgrst_scalar: number | null }>>
const s3 = db.rpc('ints').maybeSingle()
type _s3 = Expect<Equal<Data<typeof s3>, number | null>>
const s4 = db.rpc('int_arrays')
type _s4 = Expect<Equal<Data<typeof s4>, (number[] | null)[]>>
const s5 = db.rpc('int_arrays').single()
type _s5 = Expect<Equal<Data<typeof s5>, { pgrst_scalar: number[] | null }>>
const s6 = db.rpc('rows')
type _s6 = Expect<Equal<Data<typeof s6>, Row[]>>
const s7 = db.rpc('rows').single()
type _s7 = Expect<Equal<Data<typeof s7>, Row>>

// ---- a row is one
const o1 = db.rpc('one_row', { id: 1 })
type _o1 = Expect<Equal<Data<typeof o1>, Row>>
const o2 = db.rpc('wrapped')
type _o2 = Expect<Equal<Data<typeof o2>, Row[]>>

// ---- an array of a function that returns one is its value
const a1 = db.rpc('int_array', { n: 1 })
type _a1 = Expect<Equal<Data<typeof a1>, number[] | null>>
const a2 = db.rpc('int_array', { n: 1 }).maybeSingle()
type _a2 = Expect<Equal<Data<typeof a2>, number | null>>
// ... one that doesn't say is a set, as in v2
const a3 = db.rpc('legacy_array')
type _a3 = Expect<Equal<Data<typeof a3>, number[]>>
const a4 = db.rpc('legacy_array').single()
type _a4 = Expect<Equal<Data<typeof a4>, number>>

// ---- void answers no data
const v1 = db.rpc('nothing')
type _v1 = Expect<Equal<Data<typeof v1>, null>>
const v2 = db.rpc('nothing_void')
type _v2 = Expect<Equal<Data<typeof v2>, null>>
