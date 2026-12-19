import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-fifth round, in the generated consumer types: a computed field the planner's lookup cannot place (F7).
// PostgreSQL calls a set-returning function of a domain over `users`, or of an extension the acquisition leaves out (a
// polymorphic argument), for `users.<name>`, and an empty set removes the row of the embed that selects it. The lookup
// finds neither, so the embed was declared present.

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

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** The names of the `export type Name = Expect<...>` assertions of `app` that the generated declarations fail */
async function rejected(app: string): Promise<string[]> {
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
  return [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
}

describe('a set-returning computed field the lookup cannot place (F7)', () => {
  it('removes the row of the embed in PostgreSQL: the witness', async () => {
    // a row of `best_friends` joins its friend through a lateral subquery that selects the field: an empty set leaves
    // no row, so the left-joined embed is null
    const friend = (field: string) => `
      select bf.id, f.username
      from public.best_friends bf
      left join lateral (
        select u.username, u.${field}::text as v from public.users u where u.username = bf.second_user
      ) f on true
      order by bf.id`
    await db.query('begin')
    try {
      const control = await db.query(friend('status'))
      expect(control.rows.length).toBeGreaterThan(0)
      expect(control.rows.every((row) => row.username !== null)).toBe(true)
      for (const field of ['s104_empty_values', 's104_ext_poly_values']) {
        const rows = (await db.query(friend(field))).rows
        expect(rows.length).toBe(control.rows.length)
        expect(rows.every((row) => row.username === null)).toBe(true)
      }
    } finally {
      await db.query('rollback')
    }
  })

  const APP = `
type Friend<P> = Data<P> extends (infer R)[] ? (R extends { friend: infer F } ? (null extends F ? true : false) : 'no friend') : 'no rows'
// a domain over the row type of users: the function of the domain is a computed field of users
const domain = supabase.from('best_friends').select('id,friend:users!second_user(username,s104_empty_values::text)')
export type Domain = Expect<Equal<Friend<typeof domain>, true>>
// a polymorphic function of an extension, which the acquisition leaves out
const extension = supabase.from('best_friends').select('id,friend:users!second_user(username,s104_ext_poly_values::text)')
export type Extension = Expect<Equal<Friend<typeof extension>, true>>
// the control: a column of the row, cast
const column = supabase.from('best_friends').select('id,friend:users!second_user(username,status::text)')
export type Column = Expect<Equal<Friend<typeof column>, false>>
`

  it('keeps the embed nullable', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
