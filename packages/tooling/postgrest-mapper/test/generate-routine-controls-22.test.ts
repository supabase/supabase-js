import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-second conformance round. A mutation reads the embeds of its response from the physical tables under the
// snapshot of the statement (`WITH pgrst_source AS (<mutation> RETURNING ...) SELECT ... FROM pgrst_source ...`), which
// cannot see the row the statement writes. An `!inner` descendant of a left-joined to-one embed that reads the written
// relation therefore finds no row for it, and its INNER JOIN drops the row of the embed above the chain: the embed is
// null, whatever the stored data guarantees. The planner reports that embed as `write`, which no relationship
// declaration may remove; a read of the same select is `nested-inner`, which a declaration that lists the descendant
// restores.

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
 * declarations the generator makes for `app` and the declaration rejects, and the other errors of the program
 */
async function rejected(app: string): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: DECLARATION })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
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
      'supabase.overrides.ts': DECLARATION,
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

describe('an `!inner` descendant that reads the relation a mutation writes', () => {
  it('drops the left-joined embed above it in PostgREST: the statement cannot see its own row (the witness)', async () => {
    // the statement PostgREST builds for `insert({ id: 3 }).select('id,channels(id,channel_details!inner(id))')`;
    // channel 3 exists and has no detail: the detail the statement inserts is the only one it would find
    const statement = (source: string) => `
      with pgrst_source as (${source})
      select cd.id, c.id as channel
      from pgrst_source cd
      left join lateral (
        select ch.id from public.channels ch
        inner join lateral (select d.id from public.channel_details d where d.id = ch.id) x on true
        where ch.id = cd.id
      ) c on true`
    await db.query('begin')
    try {
      const inserted = await db.query(
        statement('insert into public.channel_details (id) values (3) returning id')
      )
      expect(inserted.rows).toEqual([{ id: '3', channel: null }])
      // the row is in the table afterwards, and a read now finds it through the same joins
      const after = await db.query(`
        select cd.id, c.id as channel
        from public.channel_details cd
        left join lateral (
          select ch.id from public.channels ch
          inner join lateral (select d.id from public.channel_details d where d.id = ch.id) x on true
          where ch.id = cd.id
        ) c on true
        where cd.id = 3`)
      expect(after.rows).toEqual([{ id: '3', channel: '3' }])
      // the same statement for a row of the table that exists before it (an update of detail 1) still finds it
      const updated = await db.query(
        statement("update public.channel_details set details = 'x' where id = 1 returning id")
      )
      expect(updated.rows).toEqual([{ id: '1', channel: '1' }])
    } finally {
      await db.query('rollback')
    }
    expect((await db.query('select id from public.channel_details where id = 3')).rows).toEqual([])
  })

  const APP = `
// a read: the declaration lists the descendant, and the data decides
const read = supabase.from('channel_details').select('id,channels(id,channel_details!inner(id))')
export type Read = Expect<Equal<Data<typeof read>, { id: number; channels: { id: number; channel_details: { id: number } } }[]>>
// the mutation writes the relation the descendant reads: the declaration cannot remove the null the statement makes
// (an update is as conservative: the statement can change the row the descendant would match)
const inserted = supabase.from('channel_details').insert({ id: 3 }).select('id,channels(id,channel_details!inner(id))')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number; channels: { id: number; channel_details: { id: number } } | null }[]>>
const updated = supabase.from('channel_details').update({ details: 'x' }).eq('id', 1).select('id,channels(id,channel_details!inner(id))')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number; channels: { id: number; channel_details: { id: number } } | null }[]>>
`

  it('keeps the embed nullable in the response of a write, and lets the declaration remove it in a read', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
