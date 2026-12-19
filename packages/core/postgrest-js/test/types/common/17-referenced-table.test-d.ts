import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const table: string
declare const maybeTable: 'channels' | 'other'
declare const opts: { referencedTable?: string }

type Plain = { id: number; channels: { id: number } }[]
type Wide = { id: number; channels: { id: number } | null }[]

// a non-literal referencedTable can name any embed: every left-joined to-one embed widens
const o = supabase
  .from('messages')
  .select('id, channels(id)')
  .or('id.eq.1', { referencedTable: table })
type _17a = Expect<Equal<Data<typeof o>, Wide>>
const f = supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('id', 'eq', 1, { referencedTable: table })
type _17b = Expect<Equal<Data<typeof f>, Wide>>
const l = supabase.from('messages').select('id, channels(id)').limit(1, { referencedTable: table })
type _17c = Expect<Equal<Data<typeof l>, Wide>>
const r = supabase
  .from('messages')
  .select('id, channels(id)')
  .range(0, 1, { referencedTable: table })
type _17d = Expect<Equal<Data<typeof r>, Wide>>
// an option that may or may not be present (declared type): same
const lo = supabase.from('messages').select('id, channels(id)').limit(1, opts)
type _17e = Expect<Equal<Data<typeof lo>, Wide>>

// a literal widens that embed alone (for `.filter` and `.range` too)
const fl = supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('id', 'eq', 1, { referencedTable: 'channels' })
type _17f = Expect<Equal<Data<typeof fl>, Wide>>
const rl = supabase
  .from('messages')
  .select('id, channels(id)')
  .range(0, 1, { referencedTable: 'channels' })
type _17g = Expect<Equal<Data<typeof rl>, Wide>>
// ... not another one (a name at another depth: a name that is no embed's key may be the relation of an aliased embed,
// see the end of the file)
const rx = supabase
  .from('messages')
  .select('id, channels(id)')
  .range(0, 1, { referencedTable: 'other.deep' })
type _17h = Expect<Equal<Data<typeof rx>, Plain>>
const lx = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(1, { referencedTable: 'other.deep' })
type _17i = Expect<Equal<Data<typeof lx>, Plain>>
// a union of literals widens each member
const lu = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(1, { referencedTable: maybeTable })
type _17j = Expect<Equal<Data<typeof lu>, Wide>>
// nested embeds: the literal is the joined path
const ln = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .limit(1, { referencedTable: 'messages.channels' })
type _17k = Expect<
  Equal<
    Data<typeof ln>,
    { username: string; messages: { id: number; channels: { id: number } | null }[] }[]
  >
>
const lm = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .limit(1, { referencedTable: 'messages' })
type _17l = Expect<
  Equal<
    Data<typeof lm>,
    { username: string; messages: { id: number; channels: { id: number } }[] }[]
  >
>
// non-literal: the nested to-one widens too
const lt = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .range(0, 1, { referencedTable: table })
type _17m = Expect<
  Equal<
    Data<typeof lt>,
    { username: string; messages: { id: number; channels: { id: number } | null }[] }[]
  >
>

// widen-all leaves to-many and inner embeds alone
const tm = supabase
  .from('channels')
  .select('id, messages(id)')
  .or('id.eq.1', { referencedTable: table })
type _17n = Expect<Equal<Data<typeof tm>, { id: number; messages: { id: number }[] }[]>>
const ti = supabase
  .from('messages')
  .select('id, channels!inner(id)')
  .limit(1, { referencedTable: table })
type _17o = Expect<Equal<Data<typeof ti>, Plain>>
// not-null on the embed wins over widen
const nn = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(1, { referencedTable: table })
  .not('channels', 'is', null)
type _17p = Expect<Equal<Data<typeof nn>, Plain>>

// an order widens only where it may remove the embed's row (see 59): a table that is not a literal may be an embed a
// field removes, a column of a literal one that the planner knows to remove nothing does not
const ord = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('id', { referencedTable: table })
type _17q = Expect<Equal<Data<typeof ord>, Wide>>
const ord2 = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('id', { referencedTable: 'channels' })
type _17r = Expect<Equal<Data<typeof ord2>, Plain>>
const ord3 = supabase.from('messages').select('id, channels(id)').order('id', { ascending: false })
type _17s = Expect<Equal<Data<typeof ord3>, Plain>>

// facts are not applied on mutations
const mut = supabase
  .from('messages')
  .update({ message: 'x' })
  .select('id, channels(id)')
  .limit(1, { referencedTable: table })
// ... and a referencedTable that may name the embed widens the to-one embed of a write response too
type _17t = Expect<Equal<Data<typeof mut>, { id: number; channels: { id: number } | null }[]>>

// an empty referencedTable is falsy at runtime: `.filter`, `.or` and `.order` send an unprefixed key, so the column
// belongs to the root again and its operand facts apply
const fe = supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('channels.id', 'eq', -1, { referencedTable: '' })
type _17u = Expect<Equal<Data<typeof fe>, Wide>>
const oe = supabase
  .from('messages')
  .select('id, channels(id)')
  .or('id.eq.1', { referencedTable: '' })
type _17v = Expect<Equal<Data<typeof oe>, Plain>>
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)', { referencedTable: '' })

// ---- PostgREST matches a referencedTable against an embed's relation name even when the embed is aliased
// (`url-use-legacy-target-names`, on by default): the metadata keeps only the alias, so a name that is no alias widens
// every embed at that level
const ax = supabase
  .from('messages')
  .select('id, chan:channels(id)')
  .filter('id', 'eq', 1, { referencedTable: 'channels' })
type _17w = Expect<Equal<Data<typeof ax>, { id: number; chan: { id: number } | null }[]>>
const axm = supabase
  .from('messages')
  .update({ message: 'x' })
  .eq('id', 1)
  .select('id, chan:channels(id)')
  .filter('id', 'eq', 1, { referencedTable: 'channels' })
type _17x = Expect<Equal<Data<typeof axm>, { id: number; chan: { id: number } | null }[]>>
// ... the alias itself still names the embed alone
const aa = supabase
  .from('messages')
  .select('id, chan:channels(id)')
  .filter('id', 'eq', 1, { referencedTable: 'chan' })
type _17y = Expect<Equal<Data<typeof aa>, { id: number; chan: { id: number } | null }[]>>
// ... and the level is the path's: a deeper name widens the embeds at its depth, not the ones above
const ad = supabase
  .from('users')
  .select('username, msgs:messages(id, chan:channels(id))')
  .limit(1, { referencedTable: 'msgs.channels' })
type _17z = Expect<
  Equal<
    Data<typeof ad>,
    { username: string; msgs: { id: number; chan: { id: number } | null }[] }[]
  >
>

// ---- a `filter` column written under a referencedTable names an embed below it: `messages` + `channels.id` is the
// filter `messages.channels.id`, which filters `channels`, not `messages`
type Users = { username: string; messages: { id: number; channels: { id: number } }[] }[]
type UsersWide = {
  username: string
  messages: { id: number; channels: { id: number } | null }[]
}[]
const dp = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('channels.id', 'eq', 1, { referencedTable: 'messages' })
type _17aa = Expect<Equal<Data<typeof dp>, UsersWide>>
// ... a column of the table itself filters that table: the to-one embed below it stays
const dq = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('id', 'eq', 1, { referencedTable: 'messages' })
type _17ab = Expect<Equal<Data<typeof dq>, Users>>
// ... the path of the referencedTable and the one of the column add up
const dr = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('id', 'eq', 1, { referencedTable: 'messages.channels' })
type _17ac = Expect<Equal<Data<typeof dr>, UsersWide>>
// ... a JSON path comes after the field: its dots are not embeds
const dj = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('data->a.b', 'eq', 1, { referencedTable: 'messages' })
type _17ad = Expect<Equal<Data<typeof dj>, Users>>
// ... a column that may be any, or a quoted one (its dots are not told), can name any embed
declare const column: string
const dd = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter(column, 'eq', 1, { referencedTable: 'messages' })
type _17ae = Expect<Equal<Data<typeof dd>, UsersWide>>
const dqt = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('"a.b".id', 'eq', 1, { referencedTable: 'messages' })
type _17af = Expect<Equal<Data<typeof dqt>, UsersWide>>
// ... a union of columns widens what any of them does
declare const maybeColumn: 'id' | 'channels.id'
const du = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter(maybeColumn, 'eq', 1, { referencedTable: 'messages' })
type _17ag = Expect<Equal<Data<typeof du>, UsersWide>>
// ... `or` takes no embed path in its tree: its referencedTable is the embed the whole group filters
const dor = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .or('id.eq.1', { referencedTable: 'messages.channels' })
type _17ah = Expect<Equal<Data<typeof dor>, UsersWide>>

// ---- a name PostgREST reads after removing the quotes and the padding of each segment, or one that is a template
// pattern, can name any embed: the embeds of every level widen
declare const child: string
// the template names the relation of an aliased embed: the alias of its path is no match for the pattern
type AliasedWide = {
  username: string
  msgs: { id: number; chan: { id: number } | null }[]
}[]
const tp = `messages.${child}` as const
const ptn = supabase
  .from('users')
  .select('username, msgs:messages(id, chan:channels(id))')
  .or('id.eq.1', { referencedTable: tp })
type _17ai = Expect<Equal<Data<typeof ptn>, AliasedWide>>
const ptl = supabase
  .from('users')
  .select('username, msgs:messages(id, chan:channels(id))')
  .limit(1, { referencedTable: tp })
type _17aj = Expect<Equal<Data<typeof ptl>, AliasedWide>>
const ptr = supabase
  .from('users')
  .select('username, msgs:messages(id, chan:channels(id))')
  .range(0, 1, { referencedTable: tp })
type _17ak = Expect<Equal<Data<typeof ptr>, AliasedWide>>
const ptf = supabase
  .from('users')
  .select('username, msgs:messages(id, chan:channels(id))')
  .filter('id', 'eq', 1, { referencedTable: tp })
type _17al = Expect<Equal<Data<typeof ptf>, AliasedWide>>
const quoted = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .limit(1, { referencedTable: '"messages".channels' })
type _17am = Expect<Equal<Data<typeof quoted>, UsersWide>>
const quotedFilter = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('channels.id', 'eq', 1, { referencedTable: '"messages"' })
type _17an = Expect<Equal<Data<typeof quotedFilter>, UsersWide>>
const padded = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .or('id.eq.1', { referencedTable: 'messages. channels' })
type _17ao = Expect<Equal<Data<typeof padded>, UsersWide>>
const paddedFilter = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter('channels.id', 'eq', 1, { referencedTable: ' messages' })
type _17ap = Expect<Equal<Data<typeof paddedFilter>, UsersWide>>
// a padded segment in a dotted column is read by PostgREST after the padding is removed, like one of the name
const paddedColumn = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .filter(' channels.id', 'eq', 1, { referencedTable: 'messages' })
type _17aq = Expect<Equal<Data<typeof paddedColumn>, UsersWide>>
