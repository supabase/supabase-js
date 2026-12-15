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
export {}
