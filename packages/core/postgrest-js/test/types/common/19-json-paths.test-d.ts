import type { PgrstJson, PgrstJsonNull, PgrstJsonText } from '../../../src/index'
import type { Equal, Expect } from '../helpers'

// the steps of a path as the generator prints them
type Arrow<K extends string> = { op: '->'; key: K }
type Text<K extends string> = { op: '->>'; key: K }
type At<I extends number> = { op: '->'; index: I }
type TextAt<I extends number> = { op: '->>'; index: I }

type Doc = {
  region: string
  provider: 'AWS' | 'FLY'
  count: number
  enabled: boolean
  config: { region: string }
  size?: number
  note?: string
  value: string | null
  gone: null
  tags: string[]
  pair: [string, number]
  rest: [string, ...number[]]
  maybe: [string, number?]
  servers: { region: string; zone?: string }[]
  opened: { [k: string]: number }
  mixed: { kind: string; [k: string]: string }
  '0': string
  ui?: { theme: 'light' | 'dark'; size: number }
}
// a column that is NOT NULL: the walk starts at the document
type D = Doc

// ---- `->` keeps the member's type, `->>` converts it to text (the P6 table)
type _a1 = Expect<Equal<PgrstJson<D, [Arrow<'region'>]>, string>>
type _a2 = Expect<Equal<PgrstJsonText<D, [Text<'region'>]>, string>>
type _a3 = Expect<Equal<PgrstJson<D, [Arrow<'provider'>]>, 'AWS' | 'FLY'>>
type _a4 = Expect<Equal<PgrstJsonText<D, [Text<'provider'>]>, 'AWS' | 'FLY'>>
type _a5 = Expect<Equal<PgrstJson<D, [Arrow<'count'>]>, number>>
type _a6 = Expect<Equal<PgrstJsonText<D, [Text<'count'>]>, string>>
type _a7 = Expect<Equal<PgrstJson<D, [Arrow<'enabled'>]>, boolean>>
type _a8 = Expect<Equal<PgrstJsonText<D, [Text<'enabled'>]>, string>>
type _a9 = Expect<Equal<PgrstJson<D, [Arrow<'config'>]>, { region: string }>>
type _a10 = Expect<Equal<PgrstJsonText<D, [Text<'config'>]>, string>>
type _a11 = Expect<Equal<PgrstJson<D, [Arrow<'size'>]>, number | null>>
type _a12 = Expect<Equal<PgrstJsonText<D, [Text<'size'>]>, string | null>>
type _a13 = Expect<Equal<PgrstJson<D, [Arrow<'value'>]>, string | null>>
type _a14 = Expect<Equal<PgrstJsonText<D, [Text<'value'>]>, string | null>>
type _a15 = Expect<Equal<PgrstJson<D, [Arrow<'gone'>]>, null>>
type _a16 = Expect<Equal<PgrstJsonText<D, [Text<'gone'>]>, null>>

// ---- a nested path: a required member under required members stays required
type _b1 = Expect<Equal<PgrstJsonText<D, [Arrow<'config'>, Text<'region'>]>, string>>
type _b2 = Expect<Equal<PgrstJson<D, [Arrow<'ui'>, Arrow<'theme'>]>, 'light' | 'dark' | null>>
type _b3 = Expect<Equal<PgrstJsonText<D, [Arrow<'ui'>, Text<'size'>]>, string | null>>
// the nullable ancestor (a NULL column, an optional object) makes the whole path nullable
type _b4 = Expect<Equal<PgrstJsonText<D | null, [Text<'region'>]>, string | null>>
type _b5 = Expect<Equal<PgrstJson<D | null, [Arrow<'count'>]>, number | null>>
type _b6 = Expect<Equal<PgrstJson<D | null, [Arrow<'config'>, Arrow<'region'>]>, string | null>>

// ---- a member the type does not declare, and open objects
type _c1 = Expect<Equal<PgrstJson<D, [Arrow<'nope'>]>, null>>
type _c2 = Expect<Equal<PgrstJsonText<D, [Text<'nope'>]>, null>>
// an index signature: its value or missing
type _c3 = Expect<Equal<PgrstJson<D, [Arrow<'opened'>, Arrow<'x'>]>, number | null>>
type _c4 = Expect<Equal<PgrstJsonText<D, [Arrow<'opened'>, Text<'x'>]>, string | null>>
// a declared member next to an index signature is not missing
type _c5 = Expect<Equal<PgrstJson<D, [Arrow<'mixed'>, Arrow<'kind'>]>, string>>
type _c6 = Expect<Equal<PgrstJson<D, [Arrow<'mixed'>, Arrow<'other'>]>, string | null>>
// any step through a scalar is NULL
type _c7 = Expect<Equal<PgrstJson<D, [Arrow<'region'>, Arrow<'x'>]>, null>>
type _c8 = Expect<Equal<PgrstJson<D, [Arrow<'gone'>, Arrow<'x'>]>, null>>

// ---- keys and indexes: `->'0'` is a member of an object, `->0` an element of an array, and neither reads the other
type _d1 = Expect<Equal<PgrstJson<D, [Arrow<'0'>]>, string>>
type _d2 = Expect<Equal<PgrstJson<D, [At<0>]>, null>>
type _d3 = Expect<Equal<PgrstJson<D, [Arrow<'tags'>, Arrow<'0'>]>, null>>
type _d4 = Expect<Equal<PgrstJson<D, [Arrow<'tags'>, At<0>]>, string | null>>
type _d5 = Expect<Equal<PgrstJson<D, [Arrow<'servers'>, At<0>, Arrow<'region'>]>, string | null>>
type _d6 = Expect<Equal<PgrstJsonText<D, [Arrow<'servers'>, At<0>, Text<'region'>]>, string | null>>
type _d7 = Expect<Equal<PgrstJsonText<D, [Arrow<'servers'>, At<0>, Text<'zone'>]>, string | null>>
type _d8 = Expect<Equal<PgrstJsonText<D, [Arrow<'tags'>, TextAt<1>]>, string | null>>
type _d9 = Expect<Equal<PgrstJson<D, [Arrow<'config'>, At<0>]>, null>>

// ---- a tuple knows its positions
type _e1 = Expect<Equal<PgrstJson<D, [Arrow<'pair'>, At<0>]>, string>>
type _e2 = Expect<Equal<PgrstJson<D, [Arrow<'pair'>, At<1>]>, number>>
type _e3 = Expect<Equal<PgrstJsonText<D, [Arrow<'pair'>, TextAt<1>]>, string>>
type _e4 = Expect<Equal<PgrstJson<D, [Arrow<'pair'>, At<2>]>, null>>
type _e5 = Expect<Equal<PgrstJson<D, [Arrow<'pair'>, At<-1>]>, string | number | null>>
type _e6 = Expect<Equal<PgrstJson<D, [Arrow<'rest'>, At<0>]>, string>>
// past the fixed head the element type is the union of the head and the rest
type _e7 = Expect<Equal<PgrstJson<D, [Arrow<'rest'>, At<1>]>, string | number | null>>
type _e8 = Expect<Equal<PgrstJson<D, [Arrow<'maybe'>, At<1>]>, number | null>>
// a key on a tuple is NULL: its positions are indexes, not members
type _e9 = Expect<Equal<PgrstJson<D, [Arrow<'pair'>, Arrow<'0'>]>, null>>

// ---- value of unknown shape
type _f1 = Expect<Equal<PgrstJsonText<Json, [Text<'a'>]>, string | null>>
type _f2 = Expect<Equal<PgrstJson<Json, [Arrow<'a'>, At<0>, Arrow<'b'>]>, Json>>
type _f3 = Expect<Equal<PgrstJson<unknown, [Arrow<'a'>]>, unknown>>
type _f4 = Expect<Equal<PgrstJsonText<unknown, [Text<'a'>]>, string | null>>
type _f5 = Expect<Equal<PgrstJson<any, [Arrow<'a'>]>, any>>
type _f6 = Expect<Equal<PgrstJsonText<any, [Text<'a'>]>, string | null>>
// a member that holds `unknown`
type _f7 = Expect<Equal<PgrstJson<{ a: unknown }, [Arrow<'a'>, Arrow<'b'>]>, unknown>>
type _f8 = Expect<Equal<PgrstJson<{ [k: string]: unknown }, [Arrow<'a'>]>, unknown>>

// ---- unions: every member is stepped, a member without the key reads NULL
type U = { kind: 'a'; a: string } | { kind: 'b'; b: number }
type _g1 = Expect<Equal<PgrstJson<U, [Arrow<'kind'>]>, 'a' | 'b'>>
type _g2 = Expect<Equal<PgrstJson<U, [Arrow<'a'>]>, string | null>>
type _g3 = Expect<Equal<PgrstJsonText<U, [Text<'b'>]>, string | null>>
type _g4 = Expect<Equal<PgrstJson<string | { a: 1 } | number[], [Arrow<'a'>]>, 1 | null>>

// ---- no step
type _h1 = Expect<Equal<PgrstJson<D, []>, D>>
type _h2 = Expect<Equal<PgrstJson<Doc | null, []>, Doc | null>>

// ---- a JSON null survives an SQL NULL test, a missing member does not
type _i1 = Expect<Equal<PgrstJsonNull<D, [Arrow<'region'>]>, false>>
type _i2 = Expect<Equal<PgrstJsonNull<D, [Arrow<'value'>]>, true>>
type _i3 = Expect<Equal<PgrstJsonNull<D, [Arrow<'gone'>]>, true>>
type _i4 = Expect<Equal<PgrstJsonNull<D, [Arrow<'size'>]>, false>>
type _i5 = Expect<Equal<PgrstJsonNull<D | null, [Arrow<'region'>]>, false>>
type _i6 = Expect<Equal<PgrstJsonNull<Json, [Arrow<'a'>]>, true>>
type _i7 = Expect<Equal<PgrstJsonNull<unknown, [Arrow<'a'>]>, true>>
type _i8 = Expect<Equal<PgrstJsonNull<D, [Arrow<'tags'>, At<0>]>, false>>

// the fixture's own `Json`
type Json = import('../fixture/db').Json
