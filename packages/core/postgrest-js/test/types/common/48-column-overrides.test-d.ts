import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
import type { CaseConfig } from '../fixture/supabase.overrides'

// Column overrides, as the mapper prints them (fixture/overrides.d.ts, declared in fixture/supabase.overrides.ts): a
// declared `value` replaces the type of the column in the rows and the payloads it is declared for, `required` moves a
// key between required and optional, and `nullable: false` drops the null the database cannot prove away.
const ovr = supabase.schema('ovr')

// ---- reads: the declared shape, the database enum untouched
const rows = ovr.from('cases').select('id, kind, note, config')
type _rows = Expect<
  Equal<
    Data<typeof rows>,
    {
      id: number
      // a database enum read keeps every label
      kind: 'open' | 'closed' | null
      // narrowed to the declared union, the null stays: nothing said the column is not null
      note: 'gift' | 'rush' | null
      config: CaseConfig | null
    }[]
  >
>

// a view column declared non-null loses its null, its sibling keeps it
const view = ovr.from('cases_view').select('label, label_raw')
type _view = Expect<Equal<Data<typeof view>, { label: string; label_raw: string | null }[]>>

// the view takes writes and does not enforce its query: a write can hand back a row the query rejects, so the answer of
// a write has no null removed. The row of a write is the `WriteRow` the Database lists, in a planned select and in `*`
const written = ovr.from('cases_view').insert({ id: 1 }).select('label, label_raw')
type _written = Expect<
  Equal<Data<typeof written>, { label: string | null; label_raw: string | null }[]>
>
const writtenStar = ovr.from('cases_view').insert({ id: 1 }).select()
type _writtenStar = Expect<
  Equal<Data<typeof writtenStar>, { id: number; label: string | null; label_raw: string | null }[]>
>
const updatedStar = ovr.from('cases_view').update({ label: null }).eq('id', 1).select()
type _updatedStar = Expect<
  Equal<Data<typeof updatedStar>, { id: number; label: string | null; label_raw: string | null }[]>
>
// the read of the same view keeps the declaration
const readStar = ovr.from('cases_view').select()
type _readStar = Expect<
  Equal<Data<typeof readStar>, { id: number; label: string; label_raw: string | null }[]>
>

// a filter of a write tests the rows as they are before the write, so its operand is typed by what the reads hold
// (`tier` is declared `'free' | 'pro'`), and the answer of the write is still the row of a write
ovr.from('tiers_view').update({ id: 2 }).eq('tier', 'pro')
ovr.from('tiers_view').update({ id: 2 }).in('tier', ['free', 'pro'])
ovr.from('tiers_view').delete().neq('tier', 'free')
// @ts-expect-error Argument of type '"enterprise"' is not assignable to parameter of type
ovr.from('tiers_view').update({ id: 2 }).eq('tier', 'enterprise')
// @ts-expect-error Type '"enterprise"' is not assignable to type '"free" | "pro"'
ovr.from('tiers_view').update({ id: 2 }).in('tier', ['enterprise'])
// @ts-expect-error Argument of type '"enterprise"' is not assignable to parameter of type
ovr.from('tiers_view').delete().neq('tier', 'enterprise')
// @ts-expect-error Argument of type '"enterprise"' is not assignable to parameter of type
ovr.from('tiers_view').select().eq('tier', 'enterprise')
// the row a write hands back keeps the tier of a write, filtered or not
const tiered = ovr
  .from('tiers_view')
  .update({ tier: 'enterprise' })
  .eq('tier', 'pro')
  .select('tier')
type _tiered = Expect<Equal<Data<typeof tiered>, { tier: string | null }[]>>

// ---- JSON paths walk the declared shape: `->` keeps the member, `->>` reads its text (a string member keeps its
// literals, a number is `string`), and the column's own null stays in front of every path
const paths = ovr
  .from('cases')
  .select('a:config->theme, t:config->>theme, s:config->>size, g:config->tags->0')
type _paths = Expect<
  Equal<
    Data<typeof paths>,
    {
      a: 'light' | 'dark' | null
      t: 'light' | 'dark' | null
      s: string | null
      g: string | null
    }[]
  >
>

// ---- example B: a required member of a declared shape is present, an optional one can be absent
const settings = ovr.from('cases').select('url:settings->>endpoint, settings->realtime_enabled')
type _settings = Expect<
  Equal<Data<typeof settings>, { url: string; realtime_enabled: boolean | null }[]>
>

// ---- inserts: a requirement the database does not make, a read declaration that constrains nothing
ovr.from('cases').insert({ quantity: 1 })
// an insert needs the quantity: the declaration made it required
// @ts-expect-error Property 'quantity' is missing in type '{}'
ovr.from('cases').insert({})
// and it is not null: the column is NOT NULL
// @ts-expect-error Type 'null' is not assignable to type 'number'.
ovr.from('cases').insert({ quantity: null })
// the shape and the union are declared for the read: a write takes any JSON document and any text
ovr.from('cases').insert({ quantity: 1, note: 'anything at all', config: { free: [1, 'form'] } })

// ---- updates: the key one table requires and the same key of another table does not
ovr.from('cases').update({ priority: 1 })
// an update of cases restates the priority: the declaration made it required
// @ts-expect-error Property 'priority' is missing in type '{ quantity: number; }'
ovr.from('cases').update({ quantity: 2 })
// the quantity stays optional, and non-null, in an update
ovr.from('cases').update({ priority: 1, quantity: 2 })
// not null
// @ts-expect-error Type 'null' is not assignable to type 'number | undefined'.
ovr.from('cases').update({ priority: 1, quantity: null })
// nothing declared on the other table: every key optional
ovr.from('cases_b').update({})
ovr.from('cases_b').update({ priority: 2 })
