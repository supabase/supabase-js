import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const cols: string
declare const part: string

// What the loose policy reads for a select no generated entry covers, from the Database's Row (`notes`, which no entry
// plans): a bare `*` is the Row, a literal of plain columns is exactly them, a mixed literal is its plain columns next to
// `any` keys, and a select that isn't a literal is unknown.
type Note = { id: number; body: string | null; owner: string }

// ---- `*`
const a1 = supabase.from('notes').select()
type _a1 = Expect<Equal<Data<typeof a1>, Note[]>>
const a2 = supabase.from('notes').select('*')
type _a2 = Expect<Equal<Data<typeof a2>, Note[]>>
// ... also with whitespace around it, which isn't the literal `*`
const a3 = supabase.from('notes').select(' * ')
type _a3 = Expect<Equal<Data<typeof a3>, Note[]>>

// ---- plain columns: exactly those
const b1 = supabase.from('notes').select('id,body')
type _b1 = Expect<Equal<Data<typeof b1>, { id: number; body: string | null }[]>>
const b2 = supabase.from('notes').select('  owner ,\n body\t')
type _b2 = Expect<Equal<Data<typeof b2>, { owner: string; body: string | null }[]>>
const b3 = supabase.from('notes').select('id')
type _b3 = Expect<Equal<keyof Data<typeof b3>[number], 'id'>>
// ... a repeated column is one key
const b4 = supabase.from('notes').select('id, id, body')
type _b4 = Expect<Equal<Data<typeof b4>, { id: number; body: string | null }[]>>
// ... `*` next to a column is the Row
const b5 = supabase.from('notes').select('*, id')
type _b5 = Expect<Equal<Data<typeof b5>, Note[]>>

// ---- mixed: the plain columns are typed, any other key is `any`
type Mixed<R> = R & { [k: string]: any }
const c1 = supabase.from('notes').select('id, mine:owner, tags(id)')
type _c1 = Expect<Equal<Data<typeof c1>, Mixed<{ id: number }>[]>>
type _c1a = Expect<Equal<Data<typeof c1>[number]['mine'], any>>
type _c1b = Expect<Equal<Data<typeof c1>[number]['tags'], any>>
// ... a column named next to an embed is not an embed's: the commas inside the parentheses don't split the select
const c2 = supabase.from('notes').select('id, tags(id, name, owner(a,b)), body')
type _c2 = Expect<Equal<Data<typeof c2>, Mixed<{ id: number; body: string | null }>[]>>
type _c2o = Expect<Equal<Data<typeof c2>[number]['owner'], any>>
// ... a column some later item outputs again isn't the column's value
const c3 = supabase.from('notes').select('id,id:owner')
type _c3 = Expect<Equal<keyof Data<typeof c3>[number], string | number>>
type _c3a = Expect<Equal<Data<typeof c3>[number]['id'], any>>
const c3b = supabase.from('notes').select('id:owner,id')
type _c3b = Expect<Equal<Data<typeof c3b>, Mixed<{ id: number }>[]>>
const c4 = supabase.from('notes').select('id, body, id::text')
type _c4 = Expect<Equal<Data<typeof c4>, Mixed<{ body: string | null }>[]>>
const c5 = supabase.from('notes').select('id, body, ...tags(id)')
type _c5 = Expect<Equal<keyof Data<typeof c5>[number], string | number>>
const c5b = supabase.from('notes').select('...tags(id), id')
type _c5b = Expect<Equal<Data<typeof c5b>, Mixed<{ id: number }>[]>>
const c6 = supabase.from('notes').select('id, tags!inner(id), body')
type _c6 = Expect<Equal<Data<typeof c6>, Mixed<{ id: number; body: string | null }>[]>>
const c7 = supabase.from('notes').select('id, tags(x), id.count()')
type _c7 = Expect<Equal<Data<typeof c7>, Mixed<{ id: number }>[]>>
const c8 = supabase.from('notes').select('body, tags(x), body.count()')
// ... an aggregate outputs its function's name, so it doesn't replace the column
type _c8 = Expect<Equal<Data<typeof c8>[number]['body'], string | null>>
// ... a name that isn't a column isn't typed
const c9 = supabase.from('notes').select('id, nope')
type _c9 = Expect<Equal<Data<typeof c9>, Mixed<{ id: number }>[]>>
// ... `*` next to an embed is the Row
const c10 = supabase.from('notes').select('*, tags(id)')
type _c10 = Expect<Equal<Data<typeof c10>, Mixed<Note>[]>>
// ... a json path outputs its last segment
const c11 = supabase.from('notes').select('id, body->>id')
type _c11 = Expect<Equal<Data<typeof c11>[number]['id'], any>>

// ---- the name an item outputs is the one the request sends: whitespace outside quotes is gone, quotes are not part of it
// ... a json path keeps its key next to the arrow, and the key replaces the column it names
const f1 = supabase.from('notes').select('id, body ->> id')
type _f1 = Expect<Equal<Data<typeof f1>[number]['id'], any>>
const f2 = supabase.from('notes').select('id, body -> id ->> id')
type _f2 = Expect<Equal<Data<typeof f2>[number]['id'], any>>
// ... a quoted alias is the name it quotes
const f3 = supabase.from('notes').select('id,"id":owner')
type _f3 = Expect<Equal<Data<typeof f3>[number]['id'], any>>
const f4 = supabase.from('notes').select('id, "id"::text')
type _f4 = Expect<Equal<Data<typeof f4>[number]['id'], any>>
// ... an alias spelled with a space is the name without it
const f5 = supabase.from('notes').select('id, i d:owner')
type _f5 = Expect<Equal<Data<typeof f5>[number]['id'], any>>
// ... a spaced embed is named as the unspaced one
const f6 = supabase.from('notes').select('id, id (x)')
type _f6 = Expect<Equal<Data<typeof f6>[number]['id'], any>>
// ... a name no one can establish (a quote that doesn't wrap it) drops every column before it
const f7 = supabase.from('notes').select('id, body, "a"b:owner')
type _f7 = Expect<Equal<keyof Data<typeof f7>[number], string | number>>
type _f7i = Expect<Equal<Data<typeof f7>[number]['id'], any>>
// ... a name that differs from the column keeps it
const f8 = supabase.from('notes').select('id, body ->> other, "other":owner')
type _f8 = Expect<Equal<Data<typeof f8>, Mixed<{ id: number }>[]>>

// ... a json path that ends in an index outputs the last key before it, else the column: the index names nothing
const f9 = supabase.from('notes').select('id, body, body->>0')
type _f9 = Expect<Equal<Data<typeof f9>, Mixed<{ id: number }>[]>>
const f10 = supabase.from('notes').select('id, body, body->0')
type _f10 = Expect<Equal<Data<typeof f10>, Mixed<{ id: number }>[]>>
const f11 = supabase.from('notes').select('id, owner, body->id->>0')
type _f11 = Expect<Equal<Data<typeof f11>, Mixed<{ owner: string }>[]>>
const f12 = supabase.from('notes').select('id, body, body->0->0')
type _f12 = Expect<Equal<Data<typeof f12>, Mixed<{ id: number }>[]>>
const f13 = supabase.from('notes').select('id, owner, body->id->0->>-1')
type _f13 = Expect<Equal<Data<typeof f13>, Mixed<{ owner: string }>[]>>
// ... an index before a key doesn't name it
const f14 = supabase.from('notes').select('id, body, body->0->>owner')
type _f14 = Expect<Equal<Data<typeof f14>, Mixed<{ id: number; body: string | null }>[]>>
// ... a quoted number is a key
const f15 = supabase.from('notes').select('id, body, body->>"0"')
type _f15 = Expect<Equal<Data<typeof f15>, Mixed<{ id: number; body: string | null }>[]>>
// ... the whitespace around an index is dropped from the request, so it's still an index
const f16 = supabase.from('notes').select('id, body, body ->> 0')
type _f16 = Expect<Equal<Data<typeof f16>, Mixed<{ id: number }>[]>>
const f17 = supabase.from('notes').select('id, body, body->>0 ')
type _f17 = Expect<Equal<Data<typeof f17>, Mixed<{ id: number }>[]>>
const f18 = supabase.from('notes').select('id, body, body ->>0')
type _f18 = Expect<Equal<Data<typeof f18>, Mixed<{ id: number }>[]>>
const f19 = supabase.from('notes').select('id, body, body->>0::text')
type _f19 = Expect<Equal<Data<typeof f19>, Mixed<{ id: number }>[]>>

// ---- a select that isn't a literal: unknown
const d1 = supabase.from('notes').select(cols)
type _d1 = Expect<Equal<Data<typeof d1>, unknown[]>>
const d2 = supabase.from('notes').select(`id, ${part}`)
type _d2 = Expect<Equal<Data<typeof d2>, unknown[]>>
const d3 = supabase.from('notes').select(cols).single()
type _d3 = Expect<Equal<Data<typeof d3>, unknown>>

// ---- a union of literals: each is read on its own
declare const either: boolean
const e1 = supabase.from('notes').select(either ? 'id' : 'id, tags(id)')
type _e1 = Expect<Equal<Data<typeof e1>, ({ id: number } | Mixed<{ id: number }>)[]>>

// ---- a write through a view that does not enforce its query: the row of the write is the Database's `WriteRow` when the
// view lists one, so a declaration made for the reads (`ovr.cases_view.label` is never null) does not reach it
const w1 = supabase.schema('ovr').from('cases_view').insert({ id: 1 }).select('id, label')
type _w1 = Expect<Equal<Data<typeof w1>, { id: number; label: string | null }[]>>
const w2 = supabase.schema('ovr').from('cases_view').select('id, label')
type _w2 = Expect<Equal<Data<typeof w2>, { id: number; label: string }[]>>

// ---- a write of a statement an INSTEAD OF trigger takes (`trig_things` takes the update): the row of the trigger, where no
// entry plans the select, and the row of the view for the statements it does not take
const w3 = supabase.from('trig_things').update({ name: 'b' }).eq('id', 1).select('name')
type _w3 = Expect<Equal<Data<typeof w3>, { name: string | null }[]>>
const w4 = supabase.from('trig_things').insert({ name: 'a' }).select('name')
type _w4 = Expect<Equal<Data<typeof w4>, { name: string }[]>>

export {}
