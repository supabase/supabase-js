import { expect } from 'tstyche'
import type { PostgrestClient } from '../../../src/index'
import type { MaybeKeys, SureKeys } from '../../../src/types/planner/rpc'
import type { Equal, Expect } from '../helpers'

// An argument object typed by an index signature has no listable keys, but its value type still decides what it can
// send. GET and HEAD have no NULL in the query string, so a bag whose values hold NULL is refused whatever its keys
// turn out to be: `f()` and `f(search text)` are told apart by the keys at run time, and a bag of NULLs would send
// `search` and select the second, where the types would take it for the first.
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      f:
        | { Args: Record<string, never>; Returns: number }
        | { Args: { search: string | null }; Returns: string }
      g: { Args: { cid: number; search?: string | null }; Returns: string }
    }
  }
}
declare const db: PostgrestClient<Db>
declare const nulls: Record<string, null>
declare const textOrNull: Record<string, string | null>
declare const textOrNullOrUndefined: Record<string, string | null | undefined>
declare const text: Record<string, string>
declare const textOrUndefined: Record<string, string | undefined>
declare const mixed: { cid: number; [key: string]: number | null }
declare const unknowns: Record<string, unknown>
declare const flag: boolean

// ---- GET and HEAD refuse a bag whose values hold NULL
expect(db.rpc('f', nulls, { get: true })).type.toRaiseError(/GET and HEAD cannot send NULL/)
expect(db.rpc('f', nulls, { head: true })).type.toRaiseError(/GET and HEAD cannot send NULL/)
expect(db.rpc('f', textOrNull, { get: true })).type.toRaiseError(/GET and HEAD cannot send NULL/)
expect(db.rpc('f', textOrNullOrUndefined, { get: true })).type.toRaiseError(
  /GET and HEAD cannot send NULL/
)
expect(db.rpc('f', textOrNull, { get: flag })).type.toRaiseError(/GET and HEAD cannot send NULL/)
expect(db.rpc('g', mixed, { get: true })).type.toRaiseError(/GET and HEAD cannot send NULL/)
// `unknown` holds NULL as well
expect(db.rpc('f', unknowns, { get: true })).type.toRaiseError(/GET and HEAD cannot send NULL/)

// ---- controls: a bag that cannot hold NULL, and POST, which sends NULL in the body
expect(db.rpc('f', text, { get: true })).type.not.toRaiseError()
expect(db.rpc('f', textOrUndefined, { head: true })).type.not.toRaiseError()
expect(db.rpc('g', { cid: 1 }, { get: true })).type.not.toRaiseError()
expect(db.rpc('f', nulls)).type.not.toRaiseError()
expect(db.rpc('f', textOrNull, { get: false })).type.not.toRaiseError()
// a literal key keeps being checked as before
expect(db.rpc('f', { search: null }, { get: true })).type.toRaiseError(
  /GET and HEAD cannot send NULL/
)
expect(db.rpc('f', { search: 'x' }, { get: true })).type.not.toRaiseError()

// ---- an index signature is a key set that cannot be listed, never a known empty one: it may carry any key, so the
// overload that takes none is not the only one the call can reach. A value that is exactly undefined is never sent.
type _56a = Expect<Equal<MaybeKeys<Record<string, string>>, string>>
type _56b = Expect<Equal<MaybeKeys<Record<string, string | undefined>>, string>>
type _56c = Expect<Equal<MaybeKeys<Record<string, undefined>>, never>>
type _56d = Expect<Equal<SureKeys<Record<string, string>>, never>>
// control: a literal key is sure or maybe by its own value type
type _56e = Expect<Equal<MaybeKeys<{ a: string; b?: string }>, 'b'>>
type _56f = Expect<Equal<SureKeys<{ a: string; b?: string }>, 'a'>>
