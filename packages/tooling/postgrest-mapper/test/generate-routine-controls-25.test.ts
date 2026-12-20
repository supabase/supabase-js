import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-fifth conformance round of the planner and the generator's row-removal facts:
//  - the order of an embed that a set-returning computed field makes removes rows even when the `is.null` probe of
//    the operand resolves an embed, is not sent (a function named like a query parameter) or does not establish every
//    term of the order: only an operand the probe resolved to a plain column is known to remove none;
//  - a select item that may be a set-returning computed field (the lookup finds a variadic or polymorphic candidate)
//    removes the row of the embed that selects it, cast or not;
//  - a computed relationship that returns one composite yields a row of NULLs when the statement cannot see what it
//    reads, so a required descendant of it finds no row;
//  - an update through the parent of an ordinary inheritance hierarchy changes the key of a child row that the
//    physical scan of the child still reads under the old one.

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
    { origin: 'public.channel_details', via: 'public.s101_single_channel(public.channel_details)', target: 'public.channels', nullable: false, requires: [{ via: 'messages_channel_id_fkey', target: 'public.messages' }], reason: 'r' },
    { origin: 'public.s99_inh_parent', via: 's99_inh_parent_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 's99_inh_child_id_fkey', target: 'public.s99_inh_child' }], reason: 'r' },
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

/** whether the data of a query can have `null` for its embed `friend` or `channels` */
const NULLABLE = (query: string, key: string) =>
  `Expect<Equal<null extends Data<typeof ${query}>[number]['${key}'] ? true : false, true>>`
const PRESENT = (query: string, key: string) =>
  `Expect<Equal<null extends Data<typeof ${query}>[number]['${key}'] ? true : false, false>>`

describe('an order of an embed whose probe does not establish what it orders by', () => {
  it('removes the row of the embed in PostgREST for every spelling (the witness)', async () => {
    // `friend.order=get_user_messages.asc` with `get_user_messages(id)` embedded: the order term is the function
    const ordered = await db.query(`
      select bf.id, friend.username
      from public.best_friends bf
      left join lateral (
        select u.username from public.users u where u.username = bf.second_user
        order by public.get_user_messages(u) asc
      ) friend on true
      order by bf.id`)
    expect(ordered.rows.some((r) => r.username === null)).toBe(true)
    // a set-returning function named like a query parameter, and a second order term
    for (const term of ['public."columns"(u)', 'u.username, public.get_user_messages(u)']) {
      const rows = await db.query(`
        select bf.id, friend.username
        from public.best_friends bf
        left join lateral (
          select u.username from public.users u where u.username = bf.second_user order by ${term}
        ) friend on true
        order by bf.id`)
      expect(rows.rows.some((r) => r.username === null)).toBe(true)
    }
  })

  it('marks the operand as one that removes rows', async () => {
    const { text } = await generate(
      `
const embedded = supabase.from('best_friends').select('id,friend:users!second_user(username,get_user_messages(id))').order('get_user_messages', { referencedTable: 'friend' })
const reserved = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('columns', { referencedTable: 'friend' })
const two = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('username,get_user_messages', { referencedTable: 'friend' })
const byColumn = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('username', { referencedTable: 'friend' })
`,
      NO_DECLARATION
    )
    const entry = (select: string, operand: string) =>
      `'order@friend|r|public|best_friends|${select}|${operand}'`
    const plain = 'id,friend:users!second_user(username)'
    expect(text).toContain(
      `${entry('id,friend:users!second_user(username,get_user_messages(id))', 'get_user_messages')}: { ok: true; removes: true }`
    )
    expect(text).toContain(`${entry(plain, 'columns')}: { ok: true; removes: true }`)
    expect(text).toContain(
      `${entry(plain, 'username,get_user_messages')}: { ok: true; removes: true }`
    )
    // a column the probe resolved removes none
    expect(text).toContain(`${entry(plain, 'username')}: { ok: true }`)
  }, 180_000)

  it('keeps the embed nullable in the client type of each of them', async () => {
    expect(
      await rejected(
        `
const embedded = supabase.from('best_friends').select('id,friend:users!second_user(username,get_user_messages(id))').order('get_user_messages', { referencedTable: 'friend' })
export type Embedded = ${NULLABLE('embedded', 'friend')}
const reserved = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('columns', { referencedTable: 'friend' })
export type Reserved = ${NULLABLE('reserved', 'friend')}
const byColumn = supabase.from('best_friends').select('id,friend:users!second_user(username)').order('username', { referencedTable: 'friend' })
export type ByColumn = ${PRESENT('byColumn', 'friend')}
`,
        NO_DECLARATION
      )
    ).toEqual([])
  }, 180_000)
})

describe('a select item that may be a set-returning computed field', () => {
  it('removes the row of the embed that selects it, cast, in PostgreSQL (the witness)', async () => {
    for (const field of ['s101_empty_values', 's101_poly_values']) {
      const rows = await db.query(`
        select bf.id, friend.username
        from public.best_friends bf
        left join lateral (
          select u.username, u.${field}::text as v from public.users u where u.username = bf.second_user
        ) friend on true
        order by bf.id`)
      expect(rows.rows.length).toBeGreaterThan(0)
      expect(rows.rows.every((r) => r.username === null)).toBe(true)
    }
  })

  it('keeps the embed nullable when the candidate is variadic or polymorphic', async () => {
    expect(
      await rejected(
        `
const variadic = supabase.from('best_friends').select('id,friend:users!second_user(username,s101_empty_values::text)')
export type Variadic = ${NULLABLE('variadic', 'friend')}
const polymorphic = supabase.from('best_friends').select('id,friend:users!second_user(username,s101_poly_values::text)')
export type Polymorphic = ${NULLABLE('polymorphic', 'friend')}
const plain = supabase.from('best_friends').select('id,friend:users!second_user(username,status::text)')
export type Plain = ${PRESENT('plain', 'friend')}
`,
        NO_DECLARATION
      )
    ).toEqual([])
  }, 180_000)
})

describe('a mutation whose embeds the statement cannot see', () => {
  it('yields a composite of NULLs for a single composite that reads the written relation (the witness)', async () => {
    await rolledBack(async () => {
      const inserted = await db.query(`
        with pgrst_source as (insert into public.channel_details (id) values (3) returning *)
        select cd.id, sc.id as channel,
               (select count(*) from public.messages m where m.channel_id = sc.id) as messages
        from pgrst_source cd
        left join lateral public.s101_single_channel((cd.id, cd.details)::public.channel_details) sc on true`)
      expect(inserted.rows).toEqual([{ id: '3', channel: null, messages: '0' }])
    }, 'select id from public.channel_details where id = 3')
  })

  it('changes the key of a child row through its parent, which the physical scan of the child cannot see (the witness)', async () => {
    await rolledBack(async () => {
      await db.query('insert into public.s99_inh_child (id) values (1)')
      const updated = await db.query(`
        with pgrst_source as (update public.s99_inh_parent set id = 3 where id = 1 returning *)
        select p.id, c.id as channel,
               (select count(*) from public.s99_inh_child k where k.id = c.id) as children
        from pgrst_source p
        left join lateral (select ch.id from public.channels ch where ch.id = p.id) c on true`)
      expect(updated.rows).toEqual([{ id: '3', channel: '3', children: '0' }])
    }, 'select id from public.s99_inh_parent')
  })

  const APP = `
// a read: the declarations list what the embeds read, and the data decides
const readSingle = supabase.from('channel_details').select('id,s101_single_channel(id,messages!inner(id))')
export type ReadSingle = ${PRESENT('readSingle', 's101_single_channel')}
const readInherited = supabase.from('s99_inh_parent').select('id,channels(id,s99_inh_child!inner(id))')
export type ReadInherited = ${PRESENT('readInherited', 'channels')}
// the single composite yields a composite of NULLs when the statement cannot see its row: no declaration removes the null
const insertedSingle = supabase.from('channel_details').insert({ id: 3 }).select('id,s101_single_channel(id,messages!inner(id))')
export type InsertedSingle = ${NULLABLE('insertedSingle', 's101_single_channel')}
// a leaf single composite keeps no null: it yields a row whatever the statement hides
const insertedLeaf = supabase.from('channel_details').insert({ id: 3 }).select('id,s101_single_channel(id)')
export type InsertedLeaf = ${PRESENT('insertedLeaf', 's101_single_channel')}
// an update through the parent changes the key of a child the physical scan reads under the old one
const updatedInherited = supabase.from('s99_inh_parent').update({ id: 3 }).eq('id', 1).select('id,channels(id,s99_inh_child!inner(id))')
export type UpdatedInherited = ${NULLABLE('updatedInherited', 'channels')}
`

  it('keeps the embed nullable in the response of a write, and lets the declaration remove it in a read', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a set-returning computed field beside one the catalog leaves open', () => {
  it('is refused, not accepted as unknown because the other item left a computed-field note', async () => {
    // `s101_empty_values` is a variadic candidate (the planner notes `computed-field:`); `columns` is known to return a set
    const { text } = await generate(
      `
const both = supabase.from('best_friends').select('id,friend:users!second_user(username,s101_empty_values::text,columns::text)')
const known = supabase.from('best_friends').select('id,friend:users!second_user(username,columns::text)')
`,
      NO_DECLARATION
    )
    const entry = (select: string) => `'r|public|best_friends|${select}'`
    const refused = (select: string) =>
      `${entry(select)}: {\n      error: "unresolved select item \`columns\`: function public.columns returns a set"`
    expect(text).toContain(refused('id,friend:users!second_user(username,columns::text)'))
    expect(text).toContain(
      refused('id,friend:users!second_user(username,s101_empty_values::text,columns::text)')
    )
  }, 180_000)
})
