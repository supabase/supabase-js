import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
import type { AccountSettings } from '../fixture/supabase.overrides'

// Function claims, as the mapper prints them (fixture/function-overrides.d.ts): a declared shape or a dropped null is the
// printed result of the function, in `Returns` and in the row of the planned call, and so in the data of an rpc and of
// the projection of one. A declared argument type narrows what a call may send, and the variants of a signature
// restrict the key sets a call may carry: a call that matches none of them is refused.
const fno = supabase.schema('fno')
type Fns = SupabaseDatabase['fno']['Functions']

// ---- a scalar declared never null: the value itself, in `Returns` and in the data
const plan = fno.rpc('account_plan', { name_param: 'acme' })
type _50a = Expect<Equal<Data<typeof plan>, string>>
type _50b = Expect<Equal<Fns['account_plan']['Returns'], string>>

// ---- a declared JSON shape is the value, and the claim says nothing about the null of the document
const settings = fno.rpc('settings', { owner: 'ada' })
type _50c = Expect<Equal<Data<typeof settings>, AccountSettings | null>>
// ... and the declared owners are all the argument takes
// @ts-expect-error Argument of type '[{ owner: "carol"; }]' is not assignable to parameter of type
fno.rpc('settings', { owner: 'carol' })

// ---- RETURNS TABLE: the declared column has its value and no null, the one nothing declared keeps what the catalog says
const rows = fno.rpc('plan_of', { name_param: 'acme' })
type _50d = Expect<Equal<Data<typeof rows>, { name: string; plan: 'free' | 'pro' }[]>>
type _50e = Expect<
  Equal<Fns['plan_of']['Returns'], { name: string | null; plan: 'free' | 'pro' }[]>
>
// ... and the projection of the rows of the call has the declared column
const projected = fno.rpc('plan_of', { name_param: 'acme' }).select('plan')
type _50f = Expect<Equal<Data<typeof projected>, { plan: 'free' | 'pro' }[]>>

// ---- a set of a composite: a column declared a value keeps the null the composite attribute may hold
const addresses = fno.rpc('addresses')
type _50g = Expect<
  Equal<Data<typeof addresses>, { street: string; city: 'Lisbon' | 'Porto' | null }[]>
>

// ---- an anonymous record is the declared object
const record = fno.rpc('account_record')
type _50h = Expect<Equal<Data<typeof record>, { id: number; label: string } | null>>

// ---- variants: `search` and `in_plan` go together or are both left out
const v1 = fno.rpc('find_accounts', { search_name: 'a' })
type _50i = Expect<Equal<Data<typeof v1>, { id: number; name: string; plan: string | null }[]>>
const v2 = fno.rpc('find_accounts', { search_name: 'a', search: 'b', in_plan: 'pro' })
type _50j = Expect<Equal<Data<typeof v2>, { id: number; name: string; plan: string | null }[]>>
// ... the argument no variant lists is free with either of them
const v3 = fno.rpc('find_accounts', { search_name: 'a', max_rows: 5 })
type _50m = Expect<Equal<Data<typeof v3>, { id: number; name: string; plan: string | null }[]>>
const v4 = fno.rpc('find_accounts', { search_name: 'a', search: 'b', in_plan: 'pro', max_rows: 5 })
type _50n = Expect<Equal<Data<typeof v4>, { id: number; name: string; plan: string | null }[]>>
// ... one of the two alone is refused, with or without the free one
// @ts-expect-error Argument of type '[{ search_name: string; search: string; }]' is not assignable to parameter of type
fno.rpc('find_accounts', { search_name: 'a', search: 'b' })
// @ts-expect-error Argument of type '[{ search_name: string; in_plan: string; max_rows: number; }]' is not assignable to parameter of type
fno.rpc('find_accounts', { search_name: 'a', in_plan: 'pro', max_rows: 5 })
// ... a variant leaves the required key where it is
// @ts-expect-error Argument of type '[{ search: string; in_plan: string; }]' is not assignable to parameter of type
fno.rpc('find_accounts', { search: 'b', in_plan: 'pro' })

// ---- the same signature without variants: any subset of the optional keys is a call
const p1 = fno.rpc('find_accounts_plain', { search_name: 'a', in_plan: 'pro' })
type _50k = Expect<Equal<Data<typeof p1>, { id: number; name: string; plan: string | null }[]>>
const p2 = fno.rpc('find_accounts_plain', { search_name: 'a', search: 'b', in_plan: 'pro' })
type _50l = Expect<Equal<Data<typeof p2>, { id: number; name: string; plan: string | null }[]>>

// ---- variants hold when the consumer cannot list the key sets: the nine optional keys (`o0` and `o1` are the variants')
type Free = {
  o2?: number
  o3?: number
  o4?: number
  o5?: number
  o6?: number
  o7?: number
  o8?: number
}
// a variable that may send `o0` without `o1` is refused, as the literal is
declare const manyEither: { id: number; o0?: number; o1?: number } & Free
// @ts-expect-error Argument of type '[{ id: number; o0?: number | undefined; o1?: number | undefined; } & Free]' is not assignable to parameter of type
fno.rpc('many_options', manyEither)
// ... one that sends neither, or both, is a call
declare const manyNeither: { id: number } & Free
const m1 = fno.rpc('many_options', manyNeither)
type _50za = Expect<Equal<Data<typeof m1>, number | null>>
declare const manyBoth: { id: number; o0: number; o1: number } & Free
const m2 = fno.rpc('many_options', manyBoth)
type _50zb = Expect<Equal<Data<typeof m2>, number | null>>
// ... as the literals are
// @ts-expect-error Argument of type '[{ id: number; o0: number; }]' is not assignable to parameter of type
fno.rpc('many_options', { id: 1, o0: 1 })
