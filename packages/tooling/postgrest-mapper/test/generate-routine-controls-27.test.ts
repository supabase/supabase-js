import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-fourth conformance round, in the generated consumer types: the snapshot of a volatile computed relationship
// in the required path of a declaration under a function that writes (F9), the winner of an output name that embeds and
// spreads share (F10), a spread whose output has a dotted alias (F12), and an `!inner` join that outputs nothing under a
// key a quoted alias has too (F16).

let acquired: AcquiredSchema
let db: Client
beforeAll(async () => {
  acquired = await acquireFromStack()
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 240_000)
afterAll(async () => {
  await db.end()
})

const OVERRIDES = 'src/supabase.overrides.ts'
const FORWARD = 'channel_details_id_fkey'
const RELOAD = 'public.s100_reload_detail(public.channel_details)'
const STABLE = 'public.s100_stable_detail(public.channel_details)'
const REST = 'http://127.0.0.1:54321/rest/v1'

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/**
 * The names of the `export type Name = Expect<...>` assertions of `app` that the program of a consumer built from the
 * declarations the generator makes for `app` rejects, and the other errors of the program. `declaration` is the file of
 * relationship declarations the generator reads, when there is one.
 */
async function rejected(app: string, declaration?: string): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, {
    'src/app.ts': source,
    ...(declaration === undefined ? {} : { [OVERRIDES]: declaration }),
  })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        unplanned: 'error',
        ...(declaration === undefined ? {} : { overrides: OVERRIDES }),
      },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  expect(result.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([])
  const text = result.text.replaceAll(
    /import\('[^']*supabase\.overrides\.js'\)/g,
    "import('./supabase.overrides.js')"
  )
  const checked = typecheckConsumer({
    files: {
      'db.d.ts': text,
      ...(declaration === undefined ? {} : { 'supabase.overrides.ts': declaration }),
      'helpers.ts': HELPERS,
      'app.ts': source,
    },
  })
  const lines = source.split('\n')
  return [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
}

describe('a volatile computed relationship in the required path under a function that writes (F9)', () => {
  // `channels` of a detail is present when the channel exists and has the detail, which has its reload: the declaration
  // lists the descendants it needs, a stable and a volatile reload of the detail, and the reload as an embed of its own
  const DECLARATION = `export type Overrides = {
  embeds: [
    { origin: 'public.channel_details', via: '${FORWARD}', target: 'public.channels', nullable: false, requires: [{ via: '${FORWARD}', target: 'public.channel_details', requires: [{ via: '${RELOAD}', target: 'public.channel_details' }, { via: '${STABLE}', target: 'public.channel_details' }] }], reason: 'r' },
    { origin: 'public.channel_details', via: '${RELOAD}', target: 'public.channel_details', nullable: false, reason: 'r' },
  ]
}
`
  const CHAIN = (reload: string) => `id,channels(id,channel_details!inner(id,${reload}!inner(id)))`
  const APP = `
// whether the channel, or the reload of the detail, can be null
type Channel<P, K extends string> = Data<P> extends (infer R)[] ? (R extends Record<K, infer F> ? (NonNullable<F> extends { channels: infer C } ? (null extends C ? true : false) : 'no channels') : 'no member') : 'no rows'
type Reload<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? (NonNullable<C> extends { channel_details: infer D } ? (NonNullable<D> extends { s100_reload_detail: infer X } ? (null extends X ? true : false) : 'no reload') : 'no details') : 'no channels') : 'no rows'
type ReloadOfRead<P> = Data<P> extends (infer R)[] ? (R extends { channel_details: infer D } ? (NonNullable<D> extends { s100_reload_detail: infer X } ? (null extends X ? true : false) : 'no reload') : 'no details') : 'no rows'
// the stable detail reads the snapshot of the statement, which still has the deleted detail, and so do the joins below
// it: the volatile reload of the detail takes a snapshot of its own, which has not
const volatile = supabase.rpc('s103_delete_detail').select('id,s100_stable_detail(${CHAIN('s100_reload_detail')})')
export type Volatile = Expect<Equal<Channel<typeof volatile, 's100_stable_detail'>, true>>
const stable = supabase.rpc('s103_delete_detail').select('id,s100_stable_detail(${CHAIN('s100_stable_detail')})')
export type Stable = Expect<Equal<Channel<typeof stable, 's100_stable_detail'>, false>>
// nothing writes in a read: the declaration applies
const read = supabase.from('channel_details').select('id,s100_stable_detail(${CHAIN('s100_reload_detail')})')
export type Read = Expect<Equal<Channel<typeof read, 's100_stable_detail'>, false>>
// a volatile computed relationship declared directly, below an ordinary embed of the function that writes
const direct = supabase.rpc('s103_delete_detail').select('id,channels(id,channel_details(id,s100_reload_detail(id)))')
export type Direct = Expect<Equal<Reload<typeof direct>, true>>
const directRead = supabase.from('channels').select('id,channel_details(id,s100_reload_detail(id))')
export type DirectRead = Expect<Equal<ReloadOfRead<typeof directRead>, false>>
`

  it('finds the deleted detail through the statement and not through the volatile reload: the witness', async () => {
    const statement = (reload: string) => `
      select cd.id, r.sid, r.channel
      from public.s103_delete_detail() cd
      left join lateral (
        select sd.id as sid, ch.id as channel
        from public.s100_stable_detail(cd) sd
        left join lateral (
          select c.id from public.channels c
          inner join lateral (
            select d.id from public.channel_details d
            inner join lateral (select rd.id from public.${reload}(d) rd) x on true
            where d.id = c.id
          ) y on true
          where c.id = sd.id
        ) ch on true
      ) r on true`
    // the order of the statement: the function deletes the detail first (its row is the first of the join, and it is gone
    // when the statement ends), the stable function and the joins below still read it (`sid`), the volatile reload does not
    await db.query('begin')
    try {
      expect((await db.query(statement('s100_reload_detail'))).rows).toEqual([
        { id: '1', sid: '1', channel: null },
      ])
      expect((await db.query('select id from public.channel_details where id = 1')).rows).toEqual(
        []
      )
    } finally {
      await db.query('rollback')
    }
    await db.query('begin')
    try {
      expect((await db.query(statement('s100_stable_detail'))).rows).toEqual([
        { id: '1', sid: '1', channel: '1' },
      ])
    } finally {
      await db.query('rollback')
    }
    expect((await db.query('select id from public.channel_details where id = 1')).rows).toEqual([
      { id: '1' },
    ])
  })

  it('does not find the detail through the volatile reload directly below a physical embed either: the witness', async () => {
    await db.query('begin')
    try {
      const { rows } = await db.query(`
        select cd.id, c.id as channel, d.id as detail, rd.id as reloaded
        from public.s103_delete_detail() cd
        left join public.channels c on c.id = cd.id
        left join public.channel_details d on d.id = c.id
        left join lateral public.s100_reload_detail(d) rd on true`)
      // the physical embeds read the snapshot of the statement, which has the detail; the reload does not find it
      expect(rows).toEqual([{ id: '1', channel: '1', detail: '1', reloaded: null }])
    } finally {
      await db.query('rollback')
    }
  })

  it('keeps the channel and the reload nullable under the function that writes, and removes their null elsewhere', async () => {
    expect(await rejected(APP, DECLARATION)).toEqual([])
  }, 180_000)
})

describe('the output name that embeds and spreads share (F10)', () => {
  // A request moves an embed that a referenced limit, offset, order or filter names to the front of the embeds and the
  // spreads: the one written last no longer wins. Checked against PostgREST on the test stack (see below). The columns of
  // a select come first whatever else is in it, so a column never wins over an embed or a spread of its name.
  const APP = `
// the printer cannot tell which of the two comes last in the request: the value is either
const embedSpread = supabase.from('channels').select('id,x:channel_details(id),...messages(x:id)')
export type EmbedSpread = Expect<Equal<Data<typeof embedSpread>, { id: number; x: { id: number } | null | number[] }[]>>
const spreadEmbed = supabase.from('channels').select('id,...messages(x:id),x:channel_details(id)')
export type SpreadEmbed = Expect<Equal<Data<typeof spreadEmbed>, { id: number; x: { id: number } | null | number[] }[]>>
const limited = supabase.from('channels').select('id,x:channel_details(id),...messages(x:id)').limit(1, { referencedTable: 'messages' })
export type Limited = Expect<Equal<Data<typeof limited>, { id: number; x: { id: number } | null | number[] }[]>>
const ranged = supabase.from('channels').select('id,x:channel_details(id),...messages(x:id)').range(1, 2, { referencedTable: 'messages' })
export type Ranged = Expect<Equal<Data<typeof ranged>, { id: number; x: { id: number } | null | number[] }[]>>
const ordered = supabase.from('channels').select('id,...messages(x:id),x:channel_details(id)').order('id', { referencedTable: 'messages' })
export type Ordered = Expect<Equal<Data<typeof ordered>, { id: number; x: { id: number } | null | number[] }[]>>
const filtered = supabase.from('channels').select('id,x:channel_details(id),...messages(x:id)').eq('messages.id', 1)
export type Filtered = Expect<Equal<Data<typeof filtered>, { id: number; x: { id: number } | null | number[] }[]>>
const logic = supabase.from('channels').select('id,x:channel_details(id),...messages(x:id)').or('id.eq.1', { referencedTable: 'messages' })
export type Logic = Expect<Equal<Data<typeof logic>, { id: number; x: { id: number } | null | number[] }[]>>
// two spreads: each of them can be the one a referenced operation moves to the front
const spreadSpread = supabase.from('channels').select('id,...channel_details(x:id),...messages(x:id)')
export type SpreadSpread = Expect<Equal<Data<typeof spreadSpread>, { id: number; x: number | null | number[] }[]>>
const spreadSpreadLimited = supabase.from('channels').select('id,...channel_details(x:id),...messages(x:id)').limit(1, { referencedTable: 'messages' })
export type SpreadSpreadLimited = Expect<Equal<Data<typeof spreadSpreadLimited>, { id: number; x: number | null | number[] }[]>>
// nested in an embed, as in the root
const nested = supabase.from('channel_details').select('id,channels(x:channel_details(id),...messages(x:id))').limit(1, { referencedTable: 'channels.messages' })
export type Nested = Expect<Equal<Data<typeof nested>, { id: number; channels: { x: { id: number } | null | number[] } }[]>>
// the columns come first, and an embed or a spread replaces one: the same value as without the operation
const column = supabase.from('channels').select('id,x:slug,...messages(x:id)').limit(1, { referencedTable: 'messages' })
export type Column = Expect<Equal<Data<typeof column>, { id: number; x: number[] }[]>>
const columnEmbed = supabase.from('channels').select('id,x:channel_details(id),x:slug').limit(1, { referencedTable: 'channel_details' })
export type ColumnEmbed = Expect<Equal<Data<typeof columnEmbed>, { id: number; x: { id: number } | null }[]>>
// the same value twice, once
const same = supabase.from('channels').select('id,x:channel_details(id),x:channel_details(id)').limit(1, { referencedTable: 'channel_details' })
export type Same = Expect<Equal<Data<typeof same>, { id: number; x: { id: number } | null }[]>>
`

  /** The values of `x` of the first channel, in the order the response writes them (a JSON parser keeps the last) */
  async function order(query: string): Promise<string[]> {
    const text = await (await fetch(`${REST}/channels?${query}&order=id`)).text()
    const first = text.split('\n')[0]!
    return [...first.matchAll(/"x":(\[|\{|null|"|\d)/g)].map((m) => m[1]!)
  }

  it('moves the embed a referenced operation names to the front in PostgREST: the witness', async () => {
    const select = 'select=id,x:channel_details(id),...messages(x:id)'
    // the spread is written last and wins
    expect(await order(select)).toEqual(['{', '['])
    // an operation on the spread moves it to the front: the embed wins
    for (const operation of [
      'messages.limit=1',
      'messages.offset=1',
      'messages.order=id.desc',
      'messages.id=eq.1',
      'messages.or=(id.eq.1)',
    ]) {
      expect([operation, await order(`${select}&${operation}`)]).toEqual([operation, ['[', '{']])
    }
    // the spreads of two relations
    const spreads = 'select=id,...channel_details(x:id),...messages(x:id)'
    expect(await order(spreads)).toEqual(['1', '['])
    expect(await order(`${spreads}&messages.limit=1`)).toEqual(['[', '1'])
    // the columns stay first
    expect(await order('select=id,x:slug,x:channel_details(id)&channel_details.id=eq.1')).toEqual([
      '"',
      '{',
    ])
    expect(await order('select=id,x:channel_details(id),x:slug&channel_details.limit=1')).toEqual([
      '"',
      '{',
    ])
  })

  it('types the name as the value of either', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a spread that has a dotted alias for an output (F12)', () => {
  // the spread of `channels` has the identity `messages.channels`, and its output `"messages.channels"` is a field: the
  // existence test on the spread leaves the rows whose channel exists, and its slug can be null
  const APP = `
const dotted = supabase.from('users').select('username,...messages(...channels(k:id,"messages.channels":slug))').not('messages.channels', 'is', null)
export type Dotted = Expect<Equal<Data<typeof dotted>, { username: string; k: number[]; 'messages.channels': (string | null)[] }[]>>
// the embed of the key is narrowed
const embed = supabase.from('messages').select('id,channels(id)').not('channels', 'is', null)
export type EmbedControl = Expect<Equal<Data<typeof embed>, { id: number; channels: { id: number } }[]>>
`

  it('keeps the slug of a channel that exists nullable (the witness)', async () => {
    await db.query('begin')
    try {
      await db.query('insert into public.channels (id, slug) values (-9, null)')
      await db.query(
        'insert into public.messages (id, channel_id, username) select -9, -9, username from public.users limit 1'
      )
      const { rows } = await db.query(`
        select m.id, c.slug from public.messages m
        join public.channels c on c.id = m.channel_id where m.id = -9`)
      expect(rows).toEqual([{ id: '-9', slug: null }])
    } finally {
      await db.query('rollback')
    }
  })

  it('does not narrow the elements of the spread array', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('an `!inner` join that outputs nothing under the key of a quoted alias (F16)', () => {
  // the alias `"channels.channel_details"` holds the dots that the key of the join below `channels` is made of
  const DECLARATION = `export type Overrides = {
  embeds: [
    { origin: 'public.channel_details', via: '${FORWARD}', target: 'public.channels', nullable: false, requires: [{ via: '${FORWARD}', target: 'public.channel_details' }], reason: 'r' },
  ]
}
`
  const APP = `
type Nullable<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? (null extends C ? true : false) : 'no channels') : 'no rows'
// the select is valid: the generator accepts it, and a filter on the join cannot be told apart from one on the alias, so
// the channel above the join is nullable (the filter itself is not one the builder types)
const aliased = supabase.from('channel_details').select('id,"channels.channel_details":channels(id),channels(id,...channel_details!inner())')
export type Aliased = Expect<Equal<Nullable<typeof aliased>, true>>
// without the alias the declaration removes the null
const plain = supabase.from('channel_details').select('id,channels(id,...channel_details!inner())')
export type Plain = Expect<Equal<Nullable<typeof plain>, false>>
`

  it('accepts the select and keeps the channel above the join nullable', async () => {
    expect(await rejected(APP, DECLARATION)).toEqual([])
  }, 180_000)
})
