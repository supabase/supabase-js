import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-third conformance round. The embeds of a mutation read the physical tables under the snapshot of the
// statement, which cannot see the rows it writes, and an empty set in the projection or the ordering of a query removes
// its row:
//  - a set-returning computed field that is cast, or that orders an embed, removes the row of the embed like the bare
//    field does; the generator reports the cast as unresolved and marks the order operand as one that removes rows;
//  - a computed relationship, directly or as an `!inner` descendant, can read the relation the statement writes;
//  - a scan of the parent of an ordinary inheritance hierarchy returns the rows of its children;
//  - the junction of a many-to-many `!inner` descendant is read.
// A declaration may not remove the null of such an embed in a mutation; a read of the same select still gets it.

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

const DECLARATION = `export type Overrides = {
  embeds: [
    { origin: 'public.channel_details', via: 'public.s99_detail_channel(public.channel_details)', target: 'public.channels', nullable: false, reason: 'r' },
    { origin: 'public.channel_details', via: 'channel_details_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 'public.s99_channel_marker(public.channels)', target: 'public.channels' }], reason: 'r' },
    { origin: 'public.s99_inh_child', via: 's99_inh_child_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 's99_inh_parent_id_fkey', target: 'public.s99_inh_parent' }], reason: 'r' },
  ]
}
`

const NO_DECLARATION = `export type Overrides = { embeds: [] }
`

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

async function generate(app: string, declaration = DECLARATION) {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: declaration })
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
  return { text, source }
}

/**
 * The names of the `export type Name = Expect<...>` assertions of `app` that the program of a consumer built from the
 * declarations the generator makes for `app` and the declaration rejects, and the other errors of the program
 */
async function rejected(app: string, declaration = DECLARATION): Promise<string[]> {
  const { text, source } = await generate(app, declaration)
  const checked = typecheckConsumer({
    files: {
      'db.d.ts': text,
      'supabase.overrides.ts': declaration,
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

/** runs `body` in a transaction that is rolled back, and checks that nothing of it is left */
async function rolledBack(body: () => Promise<void>, leftover: string): Promise<void> {
  await db.query('begin')
  try {
    await body()
  } finally {
    await db.query('rollback')
  }
  expect((await db.query(leftover)).rows).toEqual([])
}

describe('a set-returning computed field that removes the row of an embed', () => {
  it('removes the row of the embed it orders and the one it casts, in PostgREST (the witness)', async () => {
    // `best_friends?select=id,friend:users!second_user(username)&friend.order=get_user_messages.asc`: the order operand
    // is a function that returns a set, and the lateral subquery of the embed has no row when the set is empty
    const empty = await db.query(`
      select bf.id, friend.username
      from public.best_friends bf
      left join lateral (
        select u.username from public.users u where u.username = bf.second_user
        order by public.get_user_messages(u) asc
      ) friend on true
      order by bf.id`)
    const present = await db.query(`
      select bf.id, friend.username
      from public.best_friends bf
      left join lateral (
        select u.username from public.users u where u.username = bf.second_user
      ) friend on true
      order by bf.id`)
    expect(present.rows.every((r) => r.username !== null)).toBe(true)
    expect(empty.rows.some((r) => r.username === null)).toBe(true)
    // the same field in the projection, cast
    const cast = await db.query(`
      select bf.id, friend.username
      from public.best_friends bf
      left join lateral (
        select u.username, public.get_user_messages(u)::text as m from public.users u where u.username = bf.second_user
      ) friend on true
      order by bf.id`)
    expect(cast.rows.some((r) => r.username === null)).toBe(true)
  })

  it('is reported as unresolved through a cast, and its order operand as one that removes rows', async () => {
    const { text } = await generate(
      `
const bare = supabase.from('best_friends').select('id,friend:users!second_user(username,get_user_messages)')
const cast = supabase.from('best_friends').select('id,friend:users!second_user(username,get_user_messages::text)')
const ordered = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('get_user_messages', { referencedTable: 'friend' })
const byColumn = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('username', { referencedTable: 'friend' })
`,
      NO_DECLARATION
    )
    // the bare field and the cast are the same error
    const itemError = (item: string) => {
      // the error names the output column, not the cast
      const key = `r|public|best_friends|id,friend:users!second_user(username,${item})`
      const at = text.indexOf(`'${key}': {`)
      expect(at).toBeGreaterThan(-1)
      return text
        .slice(at, at + 300)
        .includes(
          `error: "unresolved select item \`get_user_messages\`: function public.get_user_messages returns a set"`
        )
    }
    expect(itemError('get_user_messages')).toBe(true)
    expect(itemError('get_user_messages::text')).toBe(true)
    // the operand that returns a set removes rows; one that is a column does not
    expect(text).toContain(
      "'order@friend|r|public|best_friends|id,friend:users!second_user(username)|get_user_messages': { ok: true; removes: true }"
    )
    expect(text).toContain(
      "'order@friend|r|public|best_friends|id,friend:users!second_user(username)|username': { ok: true }"
    )
  }, 180_000)

  it('keeps the embed nullable in the client type of the order by it, and not in that of an order by a column', async () => {
    // the witness above: the embed is null for a user with no messages, so the type of the query says so
    expect(
      await rejected(
        `
const ordered = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('get_user_messages', { referencedTable: 'friend' })
export type Ordered = Expect<Equal<Data<typeof ordered>, { id: number; friend: { username: string } | null }[]>>
const byColumn = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('username', { referencedTable: 'friend' })
export type ByColumn = Expect<Equal<Data<typeof byColumn>, { id: number; friend: { username: string } }[]>>
`,
        NO_DECLARATION
      )
    ).toEqual([])
  }, 180_000)
})

describe('a mutation that a computed relationship, an inheritance parent or a junction reads', () => {
  const statement = (source: string, join: string) => `
    with pgrst_source as (${source})
    select cd.id, c.id as channel
    from pgrst_source cd
    left join lateral (${join}) c on true`

  it('drops the embed of a computed relationship that reads the written relation (the witness)', async () => {
    const direct = `select ch.id from public.s99_detail_channel((cd.id, cd.details)::public.channel_details) ch`
    await rolledBack(async () => {
      const inserted = await db.query(
        statement('insert into public.channel_details (id) values (3) returning *', direct)
      )
      expect(inserted.rows).toEqual([{ id: '3', channel: null }])
      const after = await db.query(
        `select cd.id, ch.id as channel from public.channel_details cd
         left join lateral public.s99_detail_channel(cd) ch on true where cd.id = 3`
      )
      expect(after.rows).toEqual([{ id: '3', channel: '3' }])
    }, 'select id from public.channel_details where id = 3')
  })

  it('drops the embed above an `!inner` computed relationship descendant that reads it (the witness)', async () => {
    const chain = `
      select ch.id from public.channels ch
      inner join lateral public.s99_channel_marker(ch) m on true
      where ch.id = cd.id`
    await rolledBack(async () => {
      const inserted = await db.query(
        statement('insert into public.channel_details (id) values (3) returning *', chain)
      )
      expect(inserted.rows).toEqual([{ id: '3', channel: null }])
    }, 'select id from public.channel_details where id = 3')
  })

  it('drops the embed whose `!inner` descendant scans the parent of an inheritance hierarchy (the witness)', async () => {
    const chain = `
      select ch.id from public.channels ch
      inner join lateral (select p.id from public.s99_inh_parent p where p.id = ch.id) x on true
      where ch.id = cd.id`
    await rolledBack(async () => {
      const inserted = await db.query(
        statement('insert into public.s99_inh_child (id) values (1) returning *', chain)
      )
      expect(inserted.rows).toEqual([{ id: '1', channel: null }])
      const after = await db.query(
        `select ch.id from public.channels ch
         inner join lateral (select p.id from public.s99_inh_parent p where p.id = ch.id) x on true
         where ch.id = 1`
      )
      expect(after.rows).toEqual([{ id: '1' }])
    }, 'select id from public.s99_inh_parent')
  })

  it('drops the embed above a many-to-many `!inner` descendant that reads the written junction (the witness)', async () => {
    // a product with no category yet: the junction row the statement inserts is the only one its descendant would find
    const chain = `
      select p.id from public.products p
      inner join lateral (
        select c.id from public.categories c
        join public.product_categories pc on pc.category_id = c.id and pc.product_id = p.id
      ) x on true
      where p.id = pc0.product_id`
    await rolledBack(async () => {
      await db.query("insert into public.products (id, name, price) values (99, 's99', 1)")
      const inserted = await db.query(`
        with pgrst_source as (insert into public.product_categories (product_id, category_id) values (99, 1) returning *)
        select pc0.product_id, c.id as product
        from pgrst_source pc0
        left join lateral (${chain}) c on true`)
      expect(inserted.rows).toEqual([{ product_id: '99', product: null }])
    }, 'select id from public.products where id = 99')
  })

  const APP = `
// a read: the declarations list what the embeds read, and the data decides
const readDirect = supabase.from('channel_details').select('id,s99_detail_channel(id)')
export type ReadDirect = Expect<Equal<Data<typeof readDirect>, { id: number; s99_detail_channel: { id: number } }[]>>
const readChain = supabase.from('channel_details').select('id,channels(id,s99_channel_marker!inner(id))')
export type ReadChain = Expect<Equal<Data<typeof readChain>, { id: number; channels: { id: number; s99_channel_marker: { id: number } } }[]>>
const readInherited = supabase.from('s99_inh_child').select('id,channels(id,s99_inh_parent!inner(id))')
export type ReadInherited = Expect<Equal<Data<typeof readInherited>, { id: number; channels: { id: number; s99_inh_parent: { id: number } } }[]>>
// the mutation writes what the embeds read: the declaration cannot remove the null the statement makes
const insertedDirect = supabase.from('channel_details').insert({ id: 3 }).select('id,s99_detail_channel(id)')
export type InsertedDirect = Expect<Equal<Data<typeof insertedDirect>, { id: number; s99_detail_channel: { id: number } | null }[]>>
const insertedChain = supabase.from('channel_details').insert({ id: 3 }).select('id,channels(id,s99_channel_marker!inner(id))')
export type InsertedChain = Expect<Equal<Data<typeof insertedChain>, { id: number; channels: { id: number; s99_channel_marker: { id: number } } | null }[]>>
const insertedInherited = supabase.from('s99_inh_child').insert({ id: 1 }).select('id,channels(id,s99_inh_parent!inner(id))')
export type InsertedInherited = Expect<Equal<Data<typeof insertedInherited>, { id: number; channels: { id: number; s99_inh_parent: { id: number } } | null }[]>>
`

  it('keeps the embed nullable in the response of a write, and lets the declaration remove it in a read', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
