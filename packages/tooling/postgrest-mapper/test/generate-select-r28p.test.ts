import { generateDeclarations, type AcquiredSchema } from '../src'
import {
  acquireFromStack,
  acquireFromStackWith,
  plannerWasmPath,
  stackDbUrl,
} from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-eighth conformance round, in the select printer: an aggregate that a set-returning function of the search
// path can answer removes the row of its embed (F8), the candidates an invisible join leaves behind are resolved by
// segments, never by the key of a visible embed (F9), and a key nothing can write is disjoint from every alias (F10).

let plain: AcquiredSchema
let setPath: AcquiredSchema
let db: Client
beforeAll(async () => {
  plain = await acquireFromStack()
  setPath = await acquireFromStackWith({ 'db-extra-search-path': 'public,extensions,s108_agg' })
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 240_000)
afterAll(async () => {
  await db.end()
})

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
 * declarations the generator makes for `app` over `acquired` rejects, and the other errors of the program. The
 * declarations are returned with them.
 */
async function check(
  acquired: AcquiredSchema,
  app: string
): Promise<{ rejected: string[]; text: string }> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  const checked = typecheckConsumer({
    files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': source },
  })
  const lines = source.split('\n')
  const rejected = [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
  return { rejected, text: result.text }
}

describe('an aggregate that a set-returning function of the search path can answer (F8)', () => {
  it('removes the row of the embed in the request (the witness)', async () => {
    // the query PostgREST builds: the aggregate is emitted unqualified, so `s108_agg.count(bigint)` (no rows) wins over
    // the builtin for a bigint column and the left lateral join finds no row; `count(*)` is the builtin
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL search_path = public, extensions, s108_agg')
      const lateral = (aggregate: string) =>
        db.query(
          `SELECT to_jsonb(c) AS channels FROM public.messages
           LEFT JOIN LATERAL (SELECT ${aggregate} AS n FROM public.channels AS c0
                              WHERE c0.id = messages.channel_id) AS c ON true
           ORDER BY messages.id`
        )
      expect((await lateral('COUNT(c0.id)')).rows.map((r) => r.channels)).toEqual([
        null,
        null,
        null,
        null,
      ])
      expect((await lateral('COUNT(*)')).rows.map((r) => r.channels)).toEqual([
        { n: 1 },
        { n: 1 },
        { n: 1 },
        { n: 1 },
      ])
    } finally {
      await db.query('ROLLBACK')
    }
  })

  const APP = `
type Chan<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? C : never) : never
// an aggregate over a bigint column may be a set-returning function with no rows: the channel is not there then
const operand = supabase.from('messages').select('id,channels(n:id.count())')
export type Operand = Expect<Equal<Chan<typeof operand>, { n: unknown } | null>>
const bare = supabase.from('messages').select('id,channels(id.count())')
export type Bare = Expect<Equal<null extends Chan<typeof bare> ? true : false, true>>
// control: count() reads no argument, it is the builtin
const star = supabase.from('messages').select('id,channels(n:count())')
export type Star = Expect<Equal<Chan<typeof star>, { n: number }>>
// control: an ordinary column of the embed
const column = supabase.from('messages').select('id,channels(id,slug)')
export type Column = Expect<Equal<null extends Chan<typeof column> ? true : false, false>>
`

  it('makes the embed nullable and keeps the count(*) control present (the consumer)', async () => {
    const { rejected } = await check(setPath, APP)
    expect(rejected).toEqual([])
  }, 180_000)

  it('keeps the typed count where the path has no such function', async () => {
    const { rejected } = await check(
      plain,
      `
type Chan<P> = Data<P> extends (infer R)[] ? (R extends { channels: infer C } ? C : never) : never
const operand = supabase.from('messages').select('id,channels(n:id.count())')
export type Operand = Expect<Equal<Chan<typeof operand>, { n: number }>>
`
    )
    expect(rejected).toEqual([])
  }, 180_000)
})

describe('an invisible embed is a candidate for the names its segments spell (F9)', () => {
  const SELECT = 'id,channels(id,channel_details()),"channels.channel_details":users(username)'
  const INNER = SELECT.replace('channel_details()', 'channel_details!inner()')

  const request = async (select: string) => {
    const url = new URL(`${REST}/messages`)
    url.searchParams.set('select', select)
    url.searchParams.set('channels.channel_details', 'not.is.null')
    url.searchParams.set('"channels.channel_details".limit', '0')
    url.searchParams.set('order', 'id')
    return (await (await fetch(url)).json()) as Record<string, unknown>[]
  }

  it('limits the dotted alias, not the nested embed the test names (the witness)', async () => {
    for (const select of [SELECT, INNER]) {
      const rows = await request(select)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((r) => r['channels.channel_details'] === null)).toBe(true)
    }
  })

  const app = (select: string) => `
type Dotted<P> = Data<P> extends (infer R)[] ? (R extends { 'channels.channel_details': infer U } ? U : never) : never
const reversed = supabase.from('messages').select('${select}').not('channels.channel_details', 'is', null).limit(0, { referencedTable: '"channels.channel_details"' })
export type Reversed = Expect<Equal<null extends Dotted<typeof reversed> ? true : false, true>>
// control: no filter, the alias is present (a test of a name the alias shares widens it: precision lost)
const control = supabase.from('messages').select('${select}')
export type Control = Expect<Equal<Dotted<typeof control>, { username: string }>>
`

  it('does not grant the dotted alias an existence proof (the consumer)', async () => {
    expect((await check(plain, app(SELECT))).rejected).toEqual([])
  }, 180_000)

  it('does not grant it for an empty inner join either', async () => {
    expect((await check(plain, app(INNER))).rejected).toEqual([])
  }, 180_000)

  it('prints the resolution metadata of a candidate whose names are its segments', async () => {
    const { text } = await check(plain, `supabase.from('messages').select('${SELECT}')`)
    const start = text.indexOf('embeds:', text.indexOf('interface SupabaseSelects {'))
    const embeds = text.slice(start, text.indexOf('\n  }', start))
    expect(embeds).toMatch(
      /\{ path: \['channels', 'channel_details'\]; rels: \['channels', 'channel_details'\]; outputs: \[\]/
    )
  }, 180_000)
})

describe('the key of an invisible embed is no alias (F10)', () => {
  const SELECT = 'id,"a.b":users(),a:channels(id,b:channel_details(id)),"\\"a.b":users(username)'

  it('is a select PostgREST accepts (the witness)', async () => {
    const url = new URL(`${REST}/messages`)
    url.searchParams.set('select', SELECT)
    url.searchParams.set('order', 'id')
    const rows = (await (await fetch(url)).json()) as Record<string, unknown>[]
    expect(rows.every((r) => '"a.b' in r && 'a' in r)).toBe(true)
  })

  it('is typed, not refused', async () => {
    const { rejected, text } = await check(
      plain,
      `
const q = supabase.from('messages').select('${SELECT.replace(/\\/g, '\\\\')}')
export type Row = Expect<Equal<Data<typeof q>[number], { id: number; a: { id: number; b: { id: number } | null }; '"a.b': { username: string } }>>
`
    )
    expect(text).not.toContain('split differently')
    expect(rejected).toEqual([])
  }, 180_000)
})
