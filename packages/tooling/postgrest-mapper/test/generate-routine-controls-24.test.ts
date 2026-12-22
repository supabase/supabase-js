import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-third conformance round, in the generated consumer types: the filter facts of an embed that the select
// aliases (F3) or replaces by a later select (F8), a spread field named like its embed (F9), the `!inner` joins that
// output nothing (F7), and the snapshot of a volatile computed relationship under a declaration (F5).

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

// every originating detail has a channel, and that channel has at least the originating detail: `channel_details` ->
// `channels`, whose `!inner` descendant is the `channel_details` of that channel
const DECLARATION = `export type Overrides = {
  embeds: [
    { origin: 'public.channel_details', via: '${FORWARD}', target: 'public.channels', nullable: false, requires: [{ via: '${FORWARD}', target: 'public.channel_details' }], reason: 'r' },
  ]
}
`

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

describe('a filter on an embed names it by its relation, and the select names it by an alias (F3)', () => {
  const APP = `
// the null test runs inside the channel query: a channel without details is not there, and \`c\` is null
const aliased = supabase.from('messages').select('id,c:channels(id,channel_details(id))').not('channels.channel_details', 'is', null)
export type Aliased = Expect<Equal<Data<typeof aliased>, { id: number; c: { id: number; channel_details: { id: number } } | null }[]>>
const plain = supabase.from('messages').select('id,channels(id,channel_details(id))').not('channels.channel_details', 'is', null)
export type Plain = Expect<Equal<Data<typeof plain>, { id: number; channels: { id: number; channel_details: { id: number } } | null }[]>>
`

  it('removes the row of the enclosing channel in PostgREST: the witness', async () => {
    // PostgREST resolves `channels` to the node `c` of the select (url-use-legacy-target-names) and puts the null test in
    // the lateral query of that node: channel 3 has no details, so the messages of channel 3 have no `c`
    const { rows } = await db.query(`
      select m.id, c.id as channel
      from public.messages m
      left join lateral (
        select ch.id from public.channels ch
        left join lateral (select d.id from public.channel_details d where d.id = ch.id) cd on true
        where ch.id = m.channel_id and cd.id is not null
      ) c on true
      where m.channel_id in (1, 3)
      order by m.id`)
    expect(rows.some((r: { channel: string | null }) => r.channel === null)).toBe(true)
    expect(rows.some((r: { channel: string | null }) => r.channel !== null)).toBe(true)
  })

  it('keeps the aliased embed nullable, as the unaliased one', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a select that follows a filter on an embed (F8)', () => {
  const APP = `
const reselected = supabase.from('messages').select('id,a:channels(id)').eq('channels.id', -1).select('id,b:channels(id)')
export type Reselected = Expect<Equal<Data<typeof reselected>, { id: number; b: { id: number } | null }[]>>
const unfiltered = supabase.from('messages').select('id,a:channels(id)').select('id,b:channels(id)')
export type Unfiltered = Expect<Equal<Data<typeof unfiltered>, { id: number; b: { id: number } }[]>>
`

  it('applies the filter to the embed of the final select in PostgREST: the witness', async () => {
    // the request keeps the filter and replaces the select: `channels.id = -1` is tested in the lateral query of `b`
    const { rows } = await db.query(`
      select m.id, b.id as b
      from public.messages m
      left join lateral (
        select ch.id from public.channels ch where ch.id = m.channel_id and ch.id = -1
      ) b on true
      order by m.id limit 1`)
    expect(rows).toEqual([{ id: expect.any(String), b: null }])
  })

  it('leaves the embed of the final select nullable', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a spread field named like its embed (F9)', () => {
  const APP = `
// the existence test keeps the rows whose channel exists, and the slug of a channel can be null
const same = supabase.from('messages').select('id,...channels(k:id,channels:slug)').not('channels', 'is', null)
export type Same = Expect<Equal<Data<typeof same>, { id: number; k: number; channels: string | null }[]>>
`

  it('keeps the slug of a channel that exists nullable (the witness)', async () => {
    // the channel exists (the existence test holds) and its slug is NULL: the spread field is null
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

  it('does not narrow the field as it does the embed', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('an `!inner` join that outputs nothing (F7)', () => {
  // the filter removes the rows of the inner join, and with them the channel the declaration proved
  const APP = `
// whether the channel of a row can be null: the names of the members that share a key are the parser's to resolve
type Nullable<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? (null extends C ? true : false) : 'no channels') : 'no rows'
// the declaration removes the null of the channel
const control = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id))')
export type Control = Expect<Equal<Data<typeof control>, { id: number; channels: { id: number; channel_details: { id: number } } }[]>>
const controlSpread = supabase.from('channel_details').select('id,channels(id,...channel_details!inner())')
export type ControlSpread = Expect<Equal<Nullable<typeof controlSpread>, false>>
const emptySpread = supabase.from('channel_details').select('id,channels(id,...channel_details!inner())').limit(0, { referencedTable: 'channels.channel_details' })
export type EmptySpread = Expect<Equal<Nullable<typeof emptySpread>, true>>
const emptySpreadColumn = supabase.from('channel_details').select('id,channels(id,...channel_details!inner())').eq('channels.channel_details.id', -1)
export type EmptySpreadColumn = Expect<Equal<Nullable<typeof emptySpreadColumn>, true>>
const emptyChain = supabase.from('channel_details').select('id,channels(id,channel_details!inner(channels!inner()))').limit(0, { referencedTable: 'channels.channel_details.channels' })
export type EmptyChain = Expect<Equal<Nullable<typeof emptyChain>, true>>
// every field of the spread is replaced by a later embed of the same name (a column does not replace a spread field)
const replaced = supabase.from('channel_details').select('id,channels(id,...channel_details!inner(d:details),d:messages(id))').limit(0, { referencedTable: 'channels.channel_details' })
export type Replaced = Expect<Equal<Nullable<typeof replaced>, true>>
const controlReplaced = supabase.from('channel_details').select('id,channels(id,...channel_details!inner(d:details),d:messages(id))')
export type ControlReplaced = Expect<Equal<Nullable<typeof controlReplaced>, false>>
// the embed of a member a later one replaced
const replacedEmbed = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id),channel_details:slug)').limit(0, { referencedTable: 'channels.channel_details' })
export type ReplacedEmbed = Expect<Equal<Nullable<typeof replacedEmbed>, true>>
const controlReplacedEmbed = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id),channel_details:slug)')
export type ControlReplacedEmbed = Expect<Equal<Nullable<typeof controlReplacedEmbed>, false>>
`

  it('is in the request and removes the channel above it, the rows of its own are removed (the witness)', async () => {
    // `limit 0` in the lateral query of the inner join leaves the channel no row, whatever the join outputs
    const { rows } = await db.query(`
      select cd.id, c.id as channel
      from public.channel_details cd
      left join lateral (
        select ch.id from public.channels ch
        inner join lateral (
          select d.id from public.channel_details d where d.id = ch.id limit 0
        ) x on true
        where ch.id = cd.id
      ) c on true
      where cd.id = 1`)
    expect(rows).toEqual([{ id: '1', channel: null }])
  })

  it('widens the channel, whatever the join outputs', async () => {
    expect(await rejected(APP, DECLARATION)).toEqual([])
  }, 180_000)
})

describe('the same output name twice follows PostgREST', () => {
  // Checked against PostgREST on the test stack (the JSON of a response keeps every key, and a parser keeps the last):
  // the columns of a select come first, in the order written, then the embeds and the spreads, in the order written, and
  // the last of a name is the value. A column is therefore replaced by any embed or spread field of its name, whatever
  // the order written, and an embed and a spread replace one another by the order written.
  const APP = `
const colCol = supabase.from('channel_details').select('id,channels(d:slug,d:id)')
export type ColCol = Expect<Equal<Data<typeof colCol>, { id: number; channels: { d: number } }[]>>
const colSpread = supabase.from('channel_details').select('id,channels(x:slug,...messages(x:id))')
export type ColSpread = Expect<Equal<Data<typeof colSpread>, { id: number; channels: { x: number[] } }[]>>
const spreadCol = supabase.from('channel_details').select('id,channels(...messages(x:id),x:slug)')
export type SpreadCol = Expect<Equal<Data<typeof spreadCol>, { id: number; channels: { x: number[] } }[]>>
const embedSpread = supabase.from('channel_details').select('id,channels(x:channel_details(id),...messages(x:id))')
export type EmbedSpread = Expect<Equal<Data<typeof embedSpread>, { id: number; channels: { x: { id: number } | null | number[] } }[]>>
const spreadEmbed = supabase.from('channel_details').select('id,channels(...messages(x:id),x:channel_details(id))')
export type SpreadEmbed = Expect<Equal<Data<typeof spreadEmbed>, { id: number; channels: { x: { id: number } | null | number[] } }[]>>
const rootColEmbed = supabase.from('channels').select('id,channel_details:slug,channel_details(id)')
export type RootColEmbed = Expect<Equal<Data<typeof rootColEmbed>, { id: number; channel_details: { id: number } | null }[]>>
const rootEmbedCol = supabase.from('channels').select('id,channel_details(id),channel_details:slug')
export type RootEmbedCol = Expect<Equal<Data<typeof rootEmbedCol>, { id: number; channel_details: { id: number } | null }[]>>
const rootColCol = supabase.from('channels').select('id,d:slug,d:id')
export type RootColCol = Expect<Equal<Data<typeof rootColCol>, { id: number; d: number }[]>>
const rootSpreadCol = supabase.from('channel_details').select('...channels(id:slug),id')
export type RootSpreadCol = Expect<Equal<Data<typeof rootSpreadCol>, { id: string | null }[]>>
`
  it('has the type of the last value, as the runtime', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a volatile computed relationship under a declaration (F5)', () => {
  const NESTED = 'id,channels(id,channel_details!inner(id))'
  const APP = `
// a volatile function takes a snapshot for each statement of its own: its rows can be those the joins below cannot see
type Channel<P, K extends string> = Data<P> extends (infer R)[] ? (R extends Record<K, infer F> ? (NonNullable<F> extends { channels: infer C } ? (null extends C ? true : false) : 'no channels') : 'no member') : 'no rows'
const volatile = supabase.rpc('s100_insert_detail').select('id,s100_reload_detail(id,${NESTED})')
export type Volatile = Expect<Equal<Channel<typeof volatile, 's100_reload_detail'>, true>>
const volatileRead = supabase.from('channel_details').select('id,s100_reload_detail(id,${NESTED})')
export type VolatileRead = Expect<Equal<Channel<typeof volatileRead, 's100_reload_detail'>, true>>
// the rows of a stable one are those of the statement, and the declaration applies
const stable = supabase.from('channel_details').select('id,s100_stable_detail(id,${NESTED})')
export type Stable = Expect<Equal<Channel<typeof stable, 's100_stable_detail'>, false>>
`

  it('reloads a row its statement cannot see in PostgREST: the witness', async () => {
    const statement = (reload: string) => `
      select cd.id, r.id as reloaded, r.channel
      from public.s100_insert_detail() cd
      left join lateral (
        select rd.id, c.id as channel
        from public.${reload}(cd) rd
        left join lateral (
          select ch.id from public.channels ch
          inner join lateral (select d.id from public.channel_details d where d.id = ch.id) x on true
          where ch.id = rd.id
        ) c on true
      ) r on true`
    await db.query('begin')
    try {
      // the reload finds detail 3 (its snapshot is its own), and the joins of the statement do not: no channel
      expect((await db.query(statement('s100_reload_detail'))).rows).toEqual([
        { id: '3', reloaded: '3', channel: null },
      ])
    } finally {
      await db.query('rollback')
    }
    await db.query('begin')
    try {
      // the stable function reads the snapshot of the statement: it does not find the detail at all
      expect((await db.query(statement('s100_stable_detail'))).rows).toEqual([
        { id: '3', reloaded: null, channel: null },
      ])
    } finally {
      await db.query('rollback')
    }
    expect((await db.query('select id from public.channel_details where id = 3')).rows).toEqual([])
  })

  it('keeps the channel nullable for the volatile function, and removes the null of the stable one', async () => {
    expect(await rejected(APP, DECLARATION)).toEqual([])
  }, 180_000)
})
