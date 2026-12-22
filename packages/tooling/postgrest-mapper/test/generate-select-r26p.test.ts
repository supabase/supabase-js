import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, acquireFromStackWith, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The twenty-sixth conformance round, in the select printer: a bare `count` that an aggregate of the search path can
// answer (F7), and the proofs a clashing invisible join takes with it (F8).

let plain: AcquiredSchema
let aggPath: AcquiredSchema
beforeAll(async () => {
  plain = await acquireFromStack()
  aggPath = await acquireFromStackWith({ 'db-extra-search-path': 'public,extensions,agg_b' })
}, 240_000)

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

describe('a bare count that an aggregate of the search path answers (F7)', () => {
  const APP = `
// agg_b.count(public.users) is an aggregate for the whole-row call: the value is opaque, the select is not an error
const bare = supabase.from('users').select('count')
export type Bare = Expect<Equal<Data<typeof bare>, { count: unknown }[]>>
const named = supabase.from('users').select('username,n:count')
export type Named = Expect<Equal<Data<typeof named>, { username: string; n: unknown }[]>>
// the positive control: count() is the count of the rows
const rows = supabase.from('users').select('count()')
export type Rows = Expect<Equal<Data<typeof rows>, { count: number }[]>>
`

  it('is an opaque value, not an error entry', async () => {
    const { rejected, text } = await check(aggPath, APP)
    expect(text).not.toContain('unresolved select item')
    expect(rejected).toEqual([])
  }, 180_000)

  it('keeps the typed count where no aggregate of the path takes the row', async () => {
    const { rejected } = await check(
      plain,
      `
const bare = supabase.from('users').select('count')
export type Bare = Expect<Equal<Data<typeof bare>, { count: number }[]>>
`
    )
    expect(rejected).toEqual([])
  }, 180_000)
})

describe('an invisible join that a path collision leaves out is still a candidate for its name (F8)', () => {
  const REST = 'http://127.0.0.1:54321/rest/v1'
  const SELECT =
    'id,users:channels(id,status:channel_details(id)),' +
    '"a.b":users(),a:channels(id,b:channel_details(id))'

  it('binds the name to the invisible embed in the request (the witness)', async () => {
    // PostgREST moves the invisible `"a.b":users()` first and `users.status` binds to the column of its users: the
    // channel's `status` is not filtered, and is null where the channel has no detail
    const url = new URL(`${REST}/messages`)
    url.searchParams.set('select', SELECT)
    url.searchParams.set('users.status', 'not.is.null')
    url.searchParams.set('"a.b".username', 'eq.supabot')
    url.searchParams.set('order', 'id')
    const body = await (await fetch(url)).text()
    const rows = JSON.parse(body) as { id: number; users: { status: unknown } | null }[]
    expect(rows.some((r) => r.users !== null && r.users.status === null)).toBe(true)
  })

  const APP = `
type Status<P> = Data<P> extends (infer R)[] ? (R extends { users: infer U } ? (U extends { status: infer S } ? S : never) : never) : never
// the name \`users\` is the alias of the channel and the relation of the invisible embed the key of which another embed prints
const collided = supabase.from('messages').select('${SELECT}').not('users.status', 'is', null).eq('"a.b".username', 'supabot')
export type Collided = Expect<Equal<null extends Status<typeof collided> ? true : false, true>>
// control: nothing collides, the test proves the embed present
const control = supabase.from('messages').select('id,users:channels(id,status:channel_details(id)),a:channels(id,b:channel_details(id))').not('users.status', 'is', null).eq('a.id', 1)
export type Control = Expect<Equal<null extends Status<typeof control> ? true : false, false>>
`

  it('withholds the existence proof the omitted candidate would take (the consumer)', async () => {
    const { rejected } = await check(plain, APP)
    expect(rejected).toEqual([])
  }, 180_000)

  it('prints the omitted candidate, so a name it answers to is ambiguous', async () => {
    const { text } = await check(plain, `supabase.from('messages').select('${SELECT}')`)
    const start = text.indexOf('embeds:', text.indexOf('interface SupabaseSelects {'))
    const embeds = text.slice(start, text.indexOf('\n  }', start))
    // the key of the candidate cannot be an alias: it holds NUL
    expect(embeds).toMatch(/'\\u0000a\.b': \{ path: \['a\.b'\]; rels: \['users'\]; outputs: \[\]/)
  }, 180_000)

  const INNER = SELECT.replace('"a.b":users()', '"a.b":users!inner()')
  const INNER_APP = `
type Status<P> = Data<P> extends (infer R)[] ? (R extends { users: infer U } ? (U extends { status: infer S } ? S : never) : never) : never
const collided = supabase.from('messages').select('${INNER}').not('users.status', 'is', null).eq('"a.b".username', 'supabot')
export type Collided = Expect<Equal<null extends Status<typeof collided> ? true : false, true>>
`

  it('binds the name to the invisible inner join in the request too (the witness)', async () => {
    const url = new URL(`${REST}/messages`)
    url.searchParams.set('select', INNER)
    url.searchParams.set('users.status', 'not.is.null')
    url.searchParams.set('"a.b".username', 'eq.supabot')
    url.searchParams.set('order', 'id')
    const rows = (await (await fetch(url)).json()) as {
      users: { status: unknown } | null
    }[]
    expect(rows.some((r) => r.users !== null && r.users.status === null)).toBe(true)
  })

  it('withholds the existence proof for an inner join that was left out as well', async () => {
    const { rejected } = await check(plain, INNER_APP)
    expect(rejected).toEqual([])
  }, 180_000)
})
