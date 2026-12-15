import type { PostgrestClient } from '../../../src/index'

// A function of a Database no planned entry describes is checked against its overloads when called with no arguments
// as it is with some: PostgREST picks the overload that takes none, so one of them has to. This file runs under both
// policies, so what it accepts is accepted by both.
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      required: { Args: { n: number }; Returns: number }
      optional: { Args: { n?: number }; Returns: number }
      // the two spellings of no arguments
      none: { Args: Record<string, never>; Returns: number }
      none_index: { Args: Record<PropertyKey, never>; Returns: number }
      // what `supabase gen types` gives a function whose arguments it can't name
      unnamed: { Args: never; Returns: number }
      // every overload takes some
      all_required:
        | { Args: { a: string }; Returns: number }
        | { Args: { b: number }; Returns: number }
      // one takes none
      some_none:
        | { Args: { a: string }; Returns: number }
        | { Args: Record<string, never>; Returns: number }
      some_optional:
        | { Args: { a: string }; Returns: number }
        | { Args: { b?: number }; Returns: number }
    }
  }
}
declare const db: PostgrestClient<Db>
declare const flag: boolean

// ---- every overload takes arguments: none is rejected, however it is spelled
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc('required')
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc('required', {})
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc('required', undefined)
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc('required', {}, { count: 'exact' })
// @ts-expect-error no overload of 'all_required' takes no arguments
db.rpc('all_required')
// @ts-expect-error no overload of 'all_required' takes no arguments
db.rpc('all_required', {})
db.rpc('required', { n: 1 })

// ---- a function name that is one of a finite few is checked as each is
// @ts-expect-error no overload of 'all_required' takes no arguments: pass the required ones
db.rpc(flag ? 'required' : 'all_required')
// @ts-expect-error no overload of 'all_required' takes no arguments: pass the required ones
db.rpc(flag ? 'required' : 'all_required', {})
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc(flag ? 'required' : 'optional')
// @ts-expect-error no overload of 'required' takes no arguments
db.rpc(flag ? 'none' : 'required', {}, { count: 'exact' })
db.rpc(flag ? 'optional' : 'none')
db.rpc(flag ? 'some_none' : 'unnamed', {})
db.rpc(flag ? 'required' : 'optional', { n: 1 })

// ---- one takes none (or all optional): it is accepted
db.rpc('optional')
db.rpc('optional', {})
db.rpc('none')
db.rpc('none', {})
db.rpc('none', undefined, { head: true })
db.rpc('none_index')
db.rpc('none_index', {})
db.rpc('unnamed')
db.rpc('some_none')
db.rpc('some_none', {})
db.rpc('some_optional')
db.rpc('some_optional', {})
