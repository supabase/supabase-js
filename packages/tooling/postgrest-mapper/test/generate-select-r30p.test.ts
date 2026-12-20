import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStackWith, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The thirtieth conformance round, in the select printer (F8). An aggregate that a set-returning function of the search
// path can answer (migration 108: `s108_agg.count(bigint) RETURNS SETOF bigint`) leaves its select with no row, and the
// row of the embed goes with it: a to-one embed is null, an `!inner` embed removes the row it hangs from. Round 28 only
// saw the aggregate as a direct field of a to-one embed. The row also goes when the aggregate is under a cast, when it
// is hoisted out of a to-one spread (PostgREST applies it in the select of the nearest ancestor that is no spread), and
// when an `!inner` descendant loses its row: the embed above it is null, whatever a relationship declaration says.

let setPath: AcquiredSchema
let db: Client
beforeAll(async () => {
  setPath = await acquireFromStackWith({ 'db-extra-search-path': 'public,extensions,s108_agg' })
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 240_000)
afterAll(async () => {
  await db.end()
})

const OVERRIDES = 'src/supabase.overrides.ts'
const DETAILS = 'channel_details_id_fkey'
const MESSAGES = 'messages_channel_id_fkey'

// both declarations are true of the data: every detail has a channel that has the detail itself (and, one level down,
// a channel again), every message a channel that has the message itself. What they cannot say is what the select of the
// descendant does to its row.
const DECLARATION = `export type Overrides = {
  embeds: [
    { origin: 'public.channel_details', via: '${DETAILS}', target: 'public.channels', nullable: false, requires: [{ via: '${DETAILS}', target: 'public.channel_details', requires: [{ via: '${DETAILS}', target: 'public.channels' }] }], reason: 'r' },
    { origin: 'public.messages', via: '${MESSAGES}', target: 'public.channels', nullable: false, requires: [{ via: '${MESSAGES}', target: 'public.messages' }], reason: 'r' },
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
 * declarations the generator makes for `app` rejects, and the other errors of the program.
 */
async function rejected(app: string, declared = false): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(setPath, {
    'src/app.ts': source,
    ...(declared ? { [OVERRIDES]: DECLARATION } : {}),
  })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        unplanned: 'error',
        ...(declared ? { overrides: OVERRIDES } : {}),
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
      ...(declared ? { 'supabase.overrides.ts': DECLARATION } : {}),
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

describe('the row of an embed that an aggregate of the search path can remove (F8)', () => {
  // the statements PostgREST builds, with `s108_agg` on the search path: `count(bigint)` of that schema (no rows) wins
  // over the builtin for a bigint column; `count(*)` is the builtin
  const lateral = (outer: string, inner: string) => `
    SELECT o.id, to_jsonb(e) AS embed FROM ${outer} AS o
    LEFT JOIN LATERAL (${inner}) AS e ON true ORDER BY o.id`
  const embeds = async (statement: string) => {
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL search_path = public, extensions, s108_agg')
      return (await db.query(statement)).rows.map((r) => r.embed)
    } finally {
      await db.query('ROLLBACK')
    }
  }

  it('removes the embed under a cast (the witness)', async () => {
    const inner = (n: string) =>
      `SELECT ${n}::text AS n FROM public.channels AS c WHERE c.id = o.channel_id`
    expect(await embeds(lateral('public.messages', inner('COUNT(c.id)')))).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect((await embeds(lateral('public.messages', inner('COUNT(*)')))).slice(0, 1)).toEqual([
      { n: '1' },
    ])
  })

  it('removes the embed when the aggregate is hoisted out of a to-one spread (the witness)', async () => {
    const inner = (n: string) => `
      SELECT ${n} AS n FROM public.channels AS c
      LEFT JOIN LATERAL (SELECT d.id FROM public.channel_details AS d WHERE d.id = c.id) AS d ON true
      WHERE c.id = o.channel_id`
    expect(await embeds(lateral('public.messages', inner('COUNT(d.id)')))).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect((await embeds(lateral('public.messages', inner('COUNT(*)')))).slice(0, 1)).toEqual([
      { n: 1 },
    ])
  })

  it('removes the embed above an inner descendant that loses its row (the witness)', async () => {
    const inner = (n: string) => `
      SELECT c.id, to_jsonb(d) AS channel_details FROM public.channels AS c
      INNER JOIN LATERAL (SELECT ${n} AS n FROM public.channel_details AS x WHERE x.id = c.id) AS d ON true
      WHERE c.id = o.id`
    expect(await embeds(lateral('public.channel_details', inner('COUNT(x.id)')))).toEqual([
      null,
      null,
    ])
    expect(
      (await embeds(lateral('public.channel_details', inner('COUNT(*)')))).slice(0, 1)
    ).toEqual([{ id: 1, channel_details: { n: 1 } }])
  })

  it('removes the embed above an inner to-many descendant that loses its row (the witness)', async () => {
    const inner = (n: string) => `
      SELECT c.id, d.messages FROM public.channels AS c
      INNER JOIN LATERAL (
        SELECT json_agg(m) AS messages FROM (
          SELECT ${n} AS n FROM public.messages AS x WHERE x.channel_id = c.id) AS m
      ) AS d ON true
      WHERE c.id = o.channel_id AND d.messages IS NOT NULL`
    expect(await embeds(lateral('public.messages', inner('COUNT(x.id)')))).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect((await embeds(lateral('public.messages', inner('COUNT(*)')))).slice(0, 1)).toEqual([
      { id: 1, messages: [{ n: 1 }] },
    ])
  })

  const APP = `
type Chan<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? C : never) : never
type Null<T> = null extends T ? true : false
// a cast applied after the aggregate is applied to the rows of the set-returning function (whose value the planner
// does not know to be non-null: the cast of a null is null)
const cast = supabase.from('messages').select('id,channels(n:id.count()::text)')
export type Cast = Expect<Equal<Chan<typeof cast>, { n: string | null } | null>>
// the aggregate of a to-one spread is applied in the select of the nearest ancestor that is no spread: the channel
const spread = supabase.from('messages').select('id,channels(...channel_details(n:id.count()))')
export type Spread = Expect<Equal<Null<Chan<typeof spread>>, true>>
// the same through two spreads, and with a cast
const deep = supabase.from('messages').select('id,channels(...channel_details(...channels(n:id.count()::text)))')
export type Deep = Expect<Equal<Null<Chan<typeof deep>>, true>>
const mixed = supabase.from('messages').select('id,channels(id,...channel_details(n:id.count()::text))')
export type Mixed = Expect<Equal<Null<Chan<typeof mixed>>, true>>
// controls: count(*) is the builtin, and a column is no aggregate
const castStar = supabase.from('messages').select('id,channels(n:count()::text)')
export type CastStar = Expect<Equal<Chan<typeof castStar>, { n: string }>>
const spreadStar = supabase.from('messages').select('id,channels(...channel_details(n:count()))')
export type SpreadStar = Expect<Equal<Null<Chan<typeof spreadStar>>, false>>
const spreadColumn = supabase.from('messages').select('id,channels(...channel_details(id))')
export type SpreadColumn = Expect<Equal<Null<Chan<typeof spreadColumn>>, false>>
`

  it('makes the embed nullable under a cast and a spread hoist', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  const INNER = `
// the declarations are true of the rows; the select of the \`!inner\` descendant decides whether the descendant has one
const toOne = supabase.from('channel_details').select('id,channels(id,channel_details!inner(n:id.count()))')
export type ToOne = Expect<Equal<null extends Data<typeof toOne>[number]['channels'] ? true : false, true>>
const castOne = supabase.from('channel_details').select('id,channels(id,channel_details!inner(n:id.count()::text))')
export type CastOne = Expect<Equal<null extends Data<typeof castOne>[number]['channels'] ? true : false, true>>
const spreadOne = supabase.from('channel_details').select('id,channels(id,channel_details!inner(...channels(n:id.count())))')
export type SpreadOne = Expect<Equal<null extends Data<typeof spreadOne>[number]['channels'] ? true : false, true>>
const chain = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id,channels!inner(n:id.count())))')
export type Chain = Expect<Equal<null extends Data<typeof chain>[number]['channels'] ? true : false, true>>
const toMany = supabase.from('messages').select('id,channels(id,messages!inner(n:id.count()))')
export type ToMany = Expect<Equal<null extends Data<typeof toMany>[number]['channels'] ? true : false, true>>
// controls: the declaration removes the null where nothing of the descendant's select can drop its row
const star = supabase.from('channel_details').select('id,channels(id,channel_details!inner(n:count()))')
export type Star = Expect<Equal<null extends Data<typeof star>[number]['channels'] ? true : false, false>>
const column = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id))')
export type Column = Expect<Equal<null extends Data<typeof column>[number]['channels'] ? true : false, false>>
const starMany = supabase.from('messages').select('id,channels(id,messages!inner(n:count()))')
export type StarMany = Expect<Equal<null extends Data<typeof starMany>[number]['channels'] ? true : false, false>>
`

  it('does not let a declaration remove the null an inner descendant that loses its row makes', async () => {
    expect(await rejected(INNER, true)).toEqual([])
  }, 180_000)
})
