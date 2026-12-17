import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// A claim on a view column (fixture/view-claims.d.ts, declared in fixture/supabase.overrides.ts) is the type of the
// column wherever a select reads it, not only at the top level: nested under embeds, in the rows of a computed
// relationship, in an rpc, and as the operand of a filter. A column nobody declared keeps what the database proves, and
// the null a query adds itself (a left spread with no parent match) is not a claim's to remove.
const vcl = supabase.schema('vcl')

type Tier = 'free' | 'pro'
type Note = string | null

// ---- nested two embeds deep: the declared value, no null, and the sibling nobody declared keeps its null
const nested = vcl.from('accounts').select('id, orgs(id, subscriptions(tier, note))')
type _52a = Expect<
  Equal<
    Data<typeof nested>,
    { id: number; orgs: { id: number; subscriptions: { tier: Tier; note: Note }[] }[] }[]
  >
>

// ---- the rows of a computed relationship that reads the view
const computed = vcl.from('orgs').select('id, org_subscriptions(tier, note)')
type _52b = Expect<
  Equal<Data<typeof computed>, { id: number; org_subscriptions: { tier: Tier; note: Note }[] }[]>
>

// ---- the rows of an rpc that returns the view
const rpc = vcl.rpc('all_subscriptions').select('id, tier, note')
type _52c = Expect<Equal<Data<typeof rpc>, { id: number; tier: Tier; note: Note }[]>>

// ---- a spread: the inner one takes the claim, the left one keeps the null the query adds when no row matches
const inner = vcl.from('invoices').select('id, ...subscriptions!inner(tier, note)')
type _52d = Expect<Equal<Data<typeof inner>, { id: number; tier: Tier; note: Note }[]>>
const left = vcl.from('invoices').select('id, ...subscriptions(tier, note)')
type _52e = Expect<Equal<Data<typeof left>, { id: number; tier: Tier | null; note: Note }[]>>

// ---- the operand of a filter on the nested path is the declared value
const filtered = vcl
  .from('accounts')
  .select('id, orgs(id, subscriptions(tier, note))')
  .eq('orgs.subscriptions.tier', 'pro')
const rejected = vcl
  .from('accounts')
  .select('id, orgs(id, subscriptions(tier, note))')
  // @ts-expect-error is not assignable to parameter of type
  .eq('orgs.subscriptions.tier', 'gold')
void filtered
void rejected
