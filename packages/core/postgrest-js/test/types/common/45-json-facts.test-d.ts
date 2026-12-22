import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// JSON paths in a select, over a column the generator shaped: `->` keeps the member, `->>` is its text, and SQL NULL (a
// NULL column, a member that is not there) is `null` in both
const SELECT =
  'username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x' as const
const plain = supabase.from('users').select(SELECT)
type Row = Data<typeof plain>[number]
type _plain = Expect<
  Equal<
    Row,
    {
      username: string
      // the column is NULL, or the member is not there: null
      a: 'light' | 'dark' | null
      t: 'light' | 'dark' | null
      // the member can be a JSON null, which `->` keeps and `->>` makes SQL NULL
      v: string | null
      w: string | null
      // an array element a tuple does not know is its element or missing
      l: string | null
      // a numeric key reads the member of an object
      k: string | null
    }
  >
>

// IS NOT NULL on the `->>` expression removes its null, and no other expression's
const onText = supabase.from('users').select(SELECT).not('data->>theme', 'is', null)
const onTextRow = {} as Data<typeof onText>[number]
type _textT = Expect<Equal<typeof onTextRow.t, 'light' | 'dark'>>
type _textA = Expect<Equal<typeof onTextRow.a, Row['a']>>
type _textV = Expect<Equal<typeof onTextRow.w, Row['w']>>

// on a `->` path whose member is never a JSON null, the only null is the SQL one: the test removes it
const onArrow = supabase.from('users').select(SELECT).not('data->theme', 'is', null)
const onArrowRow = {} as Data<typeof onArrow>[number]
type _arrowA = Expect<Equal<typeof onArrowRow.a, 'light' | 'dark'>>
// the text of the same member is another expression
type _arrowT = Expect<Equal<typeof onArrowRow.t, Row['t']>>

// ... but a member that can be a JSON null keeps its null: IS NOT NULL does not remove a JSON `null`
const onValue = supabase.from('users').select(SELECT).not('data->value', 'is', null)
const onValueRow = {} as Data<typeof onValue>[number]
type _valueV = Expect<Equal<typeof onValueRow.v, string | null>>
// as text it has none
const onValueText = supabase.from('users').select(SELECT).not('data->>value', 'is', null)
const onValueTextRow = {} as Data<typeof onValueText>[number]
type _valueW = Expect<Equal<typeof onValueTextRow.w, string>>
type _valueV2 = Expect<Equal<typeof onValueTextRow.v, string | null>>

// an index and a numeric key are different expressions: the filter on one does not narrow the other
const onIndex = supabase.from('users').select(SELECT).not('data->list->0->>x', 'is', null)
const onIndexRow = {} as Data<typeof onIndex>[number]
type _indexL = Expect<Equal<typeof onIndexRow.l, string>>
type _indexK = Expect<Equal<typeof onIndexRow.k, string | null>>
const onKey = supabase.from('users').select(SELECT).not('data->"0"->>x', 'is', null)
const onKeyRow = {} as Data<typeof onKey>[number]
type _keyK = Expect<Equal<typeof onKeyRow.k, string>>
type _keyL = Expect<Equal<typeof onKeyRow.l, string | null>>
