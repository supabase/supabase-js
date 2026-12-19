import type { GenericDatabase, PostgrestClient } from '../../../src/index'
import type { GenericFunction, GenericTable, GenericView } from '../../../src/types/common/common'
import { supabase } from '../client'
import type { Count, Data, Equal, Expect } from '../helpers'
declare const cols: string
declare const generic: PostgrestClient<GenericDatabase>

// A chain with no generated entry reads the client's Database types: a select of plain columns is exactly those
// columns, and one with an alias or an embed is its plain columns next to `any` keys (see 3-unplanned-rows). An rpc
// answers with the function's `Returns`.
type Note = { id: number; body: string | null; owner: string }
type IdBody = { id: number; body: string | null }
type Fallback<R> = R & { [k: string]: any }

// ---- relations
const n1 = supabase.from('notes').select('id, body, mine:owner, tags(id)')
type _n1 = Expect<Equal<Data<typeof n1>, Fallback<IdBody>[]>>
const n1r = n1.then((x) => (x.error ? undefined : x.data[0]))
type _n1id = Expect<Equal<NonNullable<Awaited<typeof n1r>>['id'], number>>
type _n1body = Expect<Equal<NonNullable<Awaited<typeof n1r>>['body'], string | null>>
type _n1alias = Expect<Equal<NonNullable<Awaited<typeof n1r>>['mine'], any>>
type _n1emb = Expect<Equal<NonNullable<Awaited<typeof n1r>>['tags'], any>>

// an unindexed select on a relation that has other planned selects
const n2 = supabase.from('users').select('username, catchphrase, age_range')
type _n2 = Expect<Equal<Data<typeof n2>[number]['username'], string>>
type _n2b = Expect<Equal<keyof Data<typeof n2>[number], 'username' | 'catchphrase' | 'age_range'>>

// a dynamic select
const n3 = supabase.from('notes').select(cols)
type _n3 = Expect<Equal<Data<typeof n3>, unknown[]>>

// a mutation's select
const n4 = supabase.from('notes').insert({ owner: 'x' }).select('id, body')
type _n4 = Expect<Equal<Data<typeof n4>, IdBody[]>>
const n5 = supabase.from('notes').update({ body: 'x' }).eq('id', 1).select(cols)
type _n5 = Expect<Equal<Data<typeof n5>, unknown[]>>
const n6 = supabase.from('notes').upsert({ owner: 'x' }).select('id')
type _n6 = Expect<Equal<Data<typeof n6>, { id: number }[]>>
const n7 = supabase.from('notes').delete().eq('id', 1).select('id')
type _n7 = Expect<Equal<Data<typeof n7>, { id: number }[]>>

// the response modifiers compose as for a planned entry
const m1 = supabase.from('notes').select('id, body').single()
type _m1 = Expect<Equal<Data<typeof m1>, IdBody>>
const m2 = supabase.from('notes').select('id, body').maybeSingle()
type _m2 = Expect<Equal<Data<typeof m2>, IdBody | null>>
const m3 = supabase.from('notes').select('id, body', { count: 'exact' })
type _m3 = Expect<Equal<Count<typeof m3>, number>>
type _m3d = Expect<Equal<Data<typeof m3>, IdBody[]>>
const m4 = supabase.from('notes').select('id, body', { head: true })
type _m4 = Expect<Equal<Data<typeof m4>, null>>
const m5 = supabase.from('notes').select('id, body').throwOnError()
type _m5 = Expect<Equal<Data<typeof m5>, IdBody[]>>
const m6 = supabase.from('notes').select('id, body').cast<{ id: number }>()
type _m6 = Expect<Equal<Data<typeof m6>, { id: number }[]>>
const m7 = supabase.from('notes').select('id, body').eq('id', 1).order('id').limit(1).single()
type _m7 = Expect<Equal<Data<typeof m7>, IdBody>>
const m8 = supabase.from('notes').select(cols).cast<{ id: number }>().single()
type _m8 = Expect<Equal<Data<typeof m8>, { id: number }>>

// payloads are typed from Insert / Update, whether or not an entry exists
supabase.from('notes').insert({ owner: 'x', body: null })
supabase.from('notes').update({ body: 'x' })
supabase.from('notes').upsert([{ owner: 'x' }])
// @ts-expect-error Type 'number' is not assignable to type 'string'
supabase.from('notes').insert({ owner: 1 })
// @ts-expect-error Type 'number' is not assignable to type 'never'
supabase.from('notes').insert({ owner: 'x', nope: 1 })
// @ts-expect-error Type 'number' is not assignable to type 'string'
supabase.from('notes').update({ body: 1 })
// @ts-expect-error Type 'number' is not assignable to type 'string'
supabase.from('notes').upsert({ owner: 1 })

// a generated entry wins over the fallback
const e1 = supabase.from('users').select('username')
type _e1 = Expect<Equal<Data<typeof e1>, { username: string }[]>>
// ... and a bare `*` is the relation's row, as before
const e2 = supabase.from('notes').select()
type _e2 = Expect<Equal<Data<typeof e2>, Note[]>>
// a planned entry with an error is still rejected
// @ts-expect-error PGRST200
supabase.from('users').select('username, nope(id)')

// no Database (a client that knows no relation): rows stay Record<string, unknown>
const g1 = generic.from('anything').select('a, b(c)')
type _g1 = Expect<Equal<Data<typeof g1>, Record<string, unknown>[]>>
const g2 = generic.from('anything').select(cols).single()
type _g2 = Expect<Equal<Data<typeof g2>, unknown>>
const g3 = generic.rpc('anything')
type _g3 = Expect<Equal<Data<typeof g3>, unknown>>
// ... a bare `*` keeps the index too: the generic shapes declare `ComputedFields?: string`, which names no field
const g4 = generic.from('anything').select()
type _g4 = Expect<Equal<Data<typeof g4>, Record<string, unknown>[]>>
const g5 = generic.from('anything').select('*').single()
type _g5 = Expect<Equal<Data<typeof g5>, Record<string, unknown>>>
type _g5i = Expect<Equal<Data<typeof g5>['username'], unknown>>
// ... also for a Database typed with the generic shapes, whatever its schema is called
type Shaped = {
  app: {
    Tables: { [relation: string]: GenericTable }
    Views: { [relation: string]: GenericView }
    Functions: { [fn: string]: GenericFunction }
  }
}
declare const shaped: PostgrestClient<Shaped>
const g6 = shaped.from('anything').select()
type _g6 = Expect<Equal<Data<typeof g6>, Record<string, unknown>[]>>
const g7 = shaped.from('anything').select('*')
type _g7 = Expect<Equal<Data<typeof g7>, Record<string, unknown>[]>>

// ---- rpc with no planned call and an unnamed json parameter: it takes the whole POST body, whatever the keys
const u1 = supabase.rpc('db_only_body', {})
type _u1 = Expect<Equal<Data<typeof u1>, string>>
supabase.rpc('db_only_body', { any: 'object' })
supabase.rpc('db_only_body')
supabase.rpc('db_only_body', { '': { test: 'value' } })
// a planned one (the planner chose the body overload, printed as the call of any key set) answers with its own call
const u2 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', {})
type _u2 = Expect<Equal<Data<typeof u2>, 'post'>>
const u3 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', { any: 'object' })
type _u3 = Expect<Equal<Data<typeof u3>, 'post'>>

// ---- rpc with no planned call
// a scalar
const r1 = supabase.rpc('db_only_count', { n: 1 })
type _r1 = Expect<Equal<Data<typeof r1>, number>>
// a setof / array return: rows, one row under single()
const r2 = supabase.rpc('db_only_rows', { owner: 'x' })
type _r2 = Expect<Equal<Data<typeof r2>, { id: number; title: string | null }[]>>
const r2s = supabase.rpc('db_only_rows', { owner: 'x' }).single()
type _r2s = Expect<Equal<Data<typeof r2s>, { id: number; title: string | null }>>
const r2m = supabase.rpc('db_only_rows', { owner: 'x' }).maybeSingle()
type _r2m = Expect<Equal<Data<typeof r2m>, { id: number; title: string | null } | null>>
const r2t = supabase.rpc('db_only_rows', { owner: 'x' }).throwOnError()
type _r2t = Expect<Equal<Data<typeof r2t>, { id: number; title: string | null }[]>>
const r2c = supabase.rpc('db_only_rows', { owner: 'x' }, { count: 'exact' })
type _r2c = Expect<Equal<Count<typeof r2c>, number>>
const r2h = supabase.rpc('db_only_rows', { owner: 'x' }, { head: true })
type _r2h = Expect<Equal<Data<typeof r2h>, null>>
const r2x = supabase.rpc('db_only_rows', { owner: 'x' }).cast<{ id: number }>()
type _r2x = Expect<Equal<Data<typeof r2x>, { id: number }[]>>
// no arguments, `undefined` returns
const r3 = supabase.rpc('db_only_nothing')
type _r3 = Expect<Equal<Data<typeof r3>, null>>
// overloads: the union of their returns
const r4 = supabase.rpc('db_only_poly', { a: 'x' })
type _r4 = Expect<Equal<Data<typeof r4>, { a_id: number }[] | string>>
// a call the planner has no entry for, on a function the Database has (`find_partial` is only planned without `search`)
const r5 = supabase.rpc('find_partial', { cid: 1, search: 'x' })
type _r5 = Expect<Equal<Data<typeof r5>[number]['channel_id'], number>>
// a re-select keeps the fallback: a bare select() is the `Returns` rows as the call has them, single() one row
const r2a = supabase.rpc('db_only_rows', { owner: 'x' }).select()
type _r2a = Expect<Equal<Data<typeof r2a>, { id: number; title: string | null }[]>>
const r2as = supabase.rpc('db_only_rows', { owner: 'x' }).select().single()
type _r2as = Expect<Equal<Data<typeof r2as>, { id: number; title: string | null }>>
const r2am = supabase.rpc('db_only_rows', { owner: 'x' }).select().maybeSingle()
type _r2am = Expect<Equal<Data<typeof r2am>, { id: number; title: string | null } | null>>
// ... a narrowing select reads the rows as a relation's are read: plain columns keep their types, any other key is `any`
const r2n = supabase.rpc('db_only_rows', { owner: 'x' }).select('id, mine:title')
type _r2n = Expect<Equal<Data<typeof r2n>, Fallback<{ id: number }>[]>>
const r2ns = supabase.rpc('db_only_rows', { owner: 'x' }).select('id').single()
type _r2ns = Expect<Equal<Data<typeof r2ns>, { id: number }>>
// ... a scalar stays the scalar
const r1a = supabase.rpc('db_only_count', { n: 1 }).select()
type _r1a = Expect<Equal<Data<typeof r1a>, number>>
// ... and an entry still wins: the planned rows, projected
const r6a = supabase.rpc('get_user_messages', { user_name: 'x' }).select('id')
type _r6a = Expect<Equal<Data<typeof r6a>, { id: number }[]>>
// ... a dynamic re-select (`select(cols)`: `cols` is a `string`) has rows of unknown shape, in the call's form
const r2d = supabase.rpc('db_only_rows', { owner: 'x' }).select(cols)
type _r2d = Expect<Equal<Data<typeof r2d>, unknown[]>>
const r2ds = supabase.rpc('db_only_rows', { owner: 'x' }).select(cols).single()
type _r2ds = Expect<Equal<Data<typeof r2ds>, unknown>>
const r2dm = supabase.rpc('db_only_rows', { owner: 'x' }).select(cols).maybeSingle()
type _r2dm = Expect<Equal<Data<typeof r2dm>, unknown>>
// ... a scalar stays the scalar, a single-object `Returns` is the one row. A projection may remove the one row of a call
// that answers with one (`null`): the scalar's too, which a column select of it would refuse (precision loss)
const r1d = supabase.rpc('db_only_count', { n: 1 }).select(cols)
type _r1d = Expect<Equal<Data<typeof r1d>, number | null>>
// (`get_address` is planned only for `*`, so a column select of it is unplanned)
const r7 = supabase.rpc('get_address', { id: 1 }).select('street')
type _r7 = Expect<Equal<Data<typeof r7>, { street: string | null } | null>>
const r7d = supabase.rpc('get_address', { id: 1 }).select(cols)
type _r7d = Expect<Equal<Data<typeof r7d>, unknown>>
// ... and a call with no known `Returns` stays unknown
// @ts-expect-error Argument of type
const r8d = supabase.rpc('no_such_function').select(cols)
type _r8d = Expect<Equal<Data<typeof r8d>, unknown>>
// arguments are checked against Args
// @ts-expect-error Type 'string' is not assignable to type 'number'
supabase.rpc('db_only_count', { n: 'x' })
// @ts-expect-error Argument of type
supabase.rpc('db_only_rows', { nope: 'x' })
// a function the Database doesn't have is rejected, and its data stays unknown
// @ts-expect-error Argument of type
const r8 = supabase.rpc('no_such_function')
type _r8 = Expect<Equal<Data<typeof r8>, unknown>>
// a call with an entry is unchanged
const r6 = supabase.rpc('get_status', { name_param: 'x' })
type _r6 = Expect<Equal<Data<typeof r6>, 'ONLINE' | 'OFFLINE' | null>>
// a union of names is held to each name's own overloads: `probe_opt` takes a number `a`, `db_only_poly` takes no `v`
declare const polyOrOpt: 'db_only_poly' | 'probe_opt'
declare const mixedArgs: { a: string; v: number } | { a: number; v: number }
// @ts-expect-error Property 'b' is missing in type
supabase.rpc(polyOrOpt, mixedArgs)
export {}
