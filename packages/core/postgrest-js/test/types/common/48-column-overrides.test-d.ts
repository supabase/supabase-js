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
