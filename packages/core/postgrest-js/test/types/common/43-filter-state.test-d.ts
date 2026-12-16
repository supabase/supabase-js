import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const x: boolean

// A builder is mutable and chainable, so the facts a filter records (an embed that turns null, a column that is
// narrowed) are part of its type, and a builder with other facts is a different builder: it is not assignable to the
// declared type of a variable, and a generic function that returns its argument's type can't be handed one.
// Every `@ts-expect-error` below is the negative control of the case it follows: without the invariant facts
// (`'~facts'` on the builder base) the assignment is accepted and the fact is lost.

type Plain = { id: number; channels: { id: number } }[]
type Wide = { id: number; channels: { id: number } | null }[]
type Elem<D> = NonNullable<D> extends readonly (infer U)[] ? U : never

// ---- F1: a conditional reassignment keeps the declared builder. The operand `channels.id` is indexed, so nothing
// else is reported on the line.
async function reassigned() {
  let q = supabase.from('messages').select('id, channels(id)')
  // @ts-expect-error Type 'PostgrestFilterBuilder<RB<
  if (x) q = q.eq('channels.id', 1)
  const r = await q
  // the variable is still the builder it was declared as: its embed is non-null
  type _43a = Expect<Equal<Data<typeof r>, Plain>>
}

// ... the way to write it is to say what the variable holds
async function reassignedUnion() {
  const plain = supabase.from('messages').select('id, channels(id)')
  const filtered = plain.eq('channels.id', 1)
  let q: typeof plain | typeof filtered = plain
  if (x) q = filtered
  const { data } = await q
  // a filtered builder or not: the embed may be null
  type _43b = Expect<Equal<Elem<typeof data>['channels'], { id: number } | null>>
}

// ---- F2: a ternary keeps both builders, so the awaited data is the union and the embed is nullable
async function ternary() {
  const plain = supabase.from('messages').select('id, channels(id)')
  const picked = x ? plain.eq('channels.id', 1) : plain
  const { data } = await picked
  type _43c = Expect<Equal<Elem<typeof data>['channels'], { id: number } | null>>
  // each branch alone
  type _43c2 = Expect<Equal<Data<typeof plain>, Plain>>
  type _43c3 = Expect<Equal<Data<ReturnType<typeof plain.eq>>, Wide>>
}

// ---- F3: a generic function that returns the type of its argument
// the parameter types of the probe, and of a typed `eq`
function filterAny<T extends { eq(c: any, v: any): T }>(q: T): T {
  return q.eq('channels.id', 1)
}
function filterTyped<T extends { eq(c: string, v: unknown): T }>(q: T): T {
  return q.eq('channels.id', 1)
}
// @ts-expect-error Argument of type 'PostgrestFilterBuilder<RB<
filterAny(supabase.from('messages').select('id, channels(id)'))
// @ts-expect-error Argument of type 'PostgrestFilterBuilder<RB<
filterTyped(supabase.from('messages').select('id, channels(id)'))
// ... and a builder that already carries what the helper adds is refused too
// @ts-expect-error Argument of type 'PostgrestFilterBuilder<RB<
filterAny(supabase.from('messages').select('id, channels(id)').eq('channels.id', 2))
// @ts-expect-error Argument of type 'PostgrestFilterBuilder<RB<
filterAny(supabase.from('users').select('username'))

// ---- F4: every way a builder records a fact is held to the declared type
const plain = supabase.from('messages').select('id, channels(id)')
declare let slot: typeof plain
// a filter on an embedded column
const viaEq = plain.eq('channels.id', 1)
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
slot = viaEq
// an embedded range and an embedded limit
const viaRange = plain.range(0, 1, { referencedTable: 'channels' })
type _43e = Expect<Equal<Data<typeof viaRange>, Wide>>
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
slot = viaRange
const viaLimit = plain.limit(1, { referencedTable: 'channels' })
type _43e2 = Expect<Equal<Data<typeof viaLimit>, Wide>>
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
slot = viaLimit
// a dynamic column
declare const col: string
const viaDynamic = plain.eq(col, 1)
type _43e3 = Expect<Equal<Data<typeof viaDynamic>, Wide>>
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
slot = viaDynamic
// an or
const viaOr = plain.or('id.eq.1', { referencedTable: 'channels' })
type _43e4 = Expect<Equal<Data<typeof viaOr>, Wide>>
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
slot = viaOr
// a null test on the embed: the embed is non-null, and the builder is another one
const viaNotNull = plain.not('channels', 'is', null)
declare let nnSlot: typeof viaNotNull
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
nnSlot = plain
// a nested embed under an inner join: the filter on the inner embed's column removes its row from the lateral join,
// which nulls the embed above it
const innerPlain = supabase.from('messages').select('id, channels(id, channel_details!inner(id))')
const inner = innerPlain.eq('channels.channel_details.id', 1)
type _43f = Expect<
  Equal<
    Data<typeof inner>,
    { id: number; channels: { id: number; channel_details: { id: number } } | null }[]
  >
>
declare let innerSlot: typeof innerPlain
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
innerSlot = inner
// a spread of a to-many embed: the filtered to-one beneath it is null inside the array
const spreadPlain = supabase.from('users').select('username, ...messages(channels(id))')
const spread = spreadPlain.eq('messages.channels.id', -1)
type _43g = Expect<
  Equal<Data<typeof spread>, { username: string; channels: ({ id: number } | null)[] }[]>
>
declare let spreadSlot: typeof spreadPlain
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
spreadSlot = spread

// ---- F5: a filter that records no fact leaves the builder what it was: reassigning it is accepted
async function noFacts() {
  let q = supabase.from('users').select('username, status')
  if (x) q = q.eq('username', 'x')
  if (x) q = q.neq('status', 'OFFLINE')
  if (x) q = q.order('username').limit(1)
  if (x) q = q.gt('age_range', 'a')
  if (x) q = q.range(0, 5)
  const { data } = await q
  type _43h = Expect<Equal<Elem<typeof data>['status'], 'ONLINE' | 'OFFLINE' | null>>
}

// ---- F6: root-only narrowing
const users = supabase.from('users').select('username, status')
const online = users.eq('status', 'ONLINE')
type _43i = Expect<Equal<Data<typeof online>, { username: string; status: 'ONLINE' }[]>>
// it holds through the modifiers that follow
const onlineOrdered = online.order('username').limit(1)
type _43i2 = Expect<Equal<Data<typeof onlineOrdered>, { username: string; status: 'ONLINE' }[]>>
// it is a fact of the builder: a variable of the unfiltered builder doesn't take it, one of the filtered builder does
declare let usersSlot: typeof users
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
usersSlot = online
declare let onlineSlot: typeof online
onlineSlot = onlineOrdered
// @ts-expect-error Type 'PostgrestFilterBuilder<RB<
onlineSlot = users
// a null test narrows the column; an or on the root widens nothing
const notNull = users.not('status', 'is', null)
type _43j = Expect<
  Equal<Data<typeof notNull>, { username: string; status: 'ONLINE' | 'OFFLINE' }[]>
>
const rootOr = users.or('status.eq.ONLINE,username.eq.x')
type _43j2 = Expect<
  Equal<Data<typeof rootOr>, { username: string; status: 'ONLINE' | 'OFFLINE' | null }[]>
>

// ---- F7: a mutation keeps the widening of an embed filter, and drops the narrowing of a column filter (it constrains
// the row that was there, not the row returned)
const written = supabase.from('messages').update({ message: 'x' }).select('id, channels(id)')
const writtenFiltered = written.eq('channels.id', 1)
type _43k = Expect<Equal<Data<typeof writtenFiltered>, Wide>>
declare let writtenSlot: typeof written
// @ts-expect-error Type 'PostgrestFilterBuilder<Reselect<WB<
writtenSlot = writtenFiltered
const status = supabase.from('users').update({ username: 'x' }).select('status')
const statusFiltered = status.eq('status', 'ONLINE')
type _43l = Expect<Equal<Data<typeof statusFiltered>, { status: 'ONLINE' | 'OFFLINE' | null }[]>>
declare let statusSlot: typeof status
statusSlot = statusFiltered

// ---- F8: a second occurrence of the same operand key. The key `channels.id` of this select is indexed once, whichever
// builder meets it.
async function secondOccurrence() {
  // on a builder that already carries what the filter adds: nothing changes, the reassignment is accepted
  let q = supabase.from('messages').select('id, channels(id)').eq('channels.id', 1)
  if (x) q = q.eq('channels.id', 2)
  const r = await q
  type _43m = Expect<Equal<Data<typeof r>, Wide>>
  // on a builder that has not met it, the same key is a new fact
  let fresh = supabase.from('messages').select('id, channels(id)')
  // @ts-expect-error Type 'PostgrestFilterBuilder<RB<
  if (x) fresh = fresh.eq('channels.id', 1)
}
const twice = plain.eq('channels.id', 1).eq('channels.id', 2)
type _43n = Expect<Equal<Data<typeof twice>, Wide>>
declare let onceSlot: typeof viaEq
onceSlot = twice
