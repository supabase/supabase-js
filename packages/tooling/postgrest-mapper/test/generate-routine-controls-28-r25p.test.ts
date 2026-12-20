import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twenty-fifth conformance round, in the generated consumer types: an existence test on an embed that shares an
// output with another owner (a spread, or a quoted alias that holds dots) reaches the fields of the other (F6).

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

describe('an existence test under an output that two owners can claim (F6)', () => {
  const APP = `
type Foo<P> = Data<P> extends (infer R)[] ? (R extends { x: infer X } ? (X extends readonly (infer A)[] ? (A extends { foo: infer F } ? F : never) : never) : never) : never
type NestedFoo<P> = Data<P> extends (infer R)[] ? (R extends { messages: (infer M)[] } ? (M extends { x: infer X } ? (X extends readonly (infer A)[] ? (A extends { foo: infer F } ? F : never) : never) : never) : never) : never
type Leaf<P> = Data<P> extends (infer R)[] ? (R extends { best_friends: (infer B)[] } ? (B extends { 'friend.messages': infer L } ? L : never) : never) : never
// the spread can win \`x\`: its \`foo\` is a nullable column of the friends
const spread = supabase.from('messages').select('id,x:channels(id,foo:channel_details(id)),...users(x:best_friends!first_user(foo:third_wheel))').not('x.foo', 'is', null)
export type Spread = Expect<Equal<null extends Foo<typeof spread> ? true : false, true>>
const spreadFirst = supabase.from('messages').select('id,...users(x:best_friends!first_user(foo:third_wheel)),x:channels(id,foo:channel_details(id))').not('x.foo', 'is', null)
export type SpreadFirst = Expect<Equal<null extends Foo<typeof spreadFirst> ? true : false, true>>
// a literal dotted leaf and a nested embed share a key
const dotted = supabase.from('users').select('username,best_friends!first_user("friend.messages":third_wheel,friend:users!first_user(messages(id)))').not('best_friends.friend.messages', 'is', null)
export type Dotted = Expect<Equal<null extends Leaf<typeof dotted> ? true : false, true>>
// the narrowing is withheld, the widening is not: the inner join below \`x\` still removes the channel
const widened = supabase.from('messages').select('id,x:channels(id,foo:channel_details!inner(id)),...users(x:best_friends!first_user(foo:third_wheel))').eq('x.foo.id', 1)
export type Widened = Expect<Equal<null extends Data<typeof widened>[number]['x'] ? true : false, true>>
// the collision below an embed
const nested = supabase.from('users').select('username,messages(id,x:channels(id,foo:channel_details(id)),...users(x:best_friends!first_user(foo:third_wheel)))').not('messages.x.foo', 'is', null)
export type Nested = Expect<Equal<null extends NestedFoo<typeof nested> ? true : false, true>>
// control: no collision, the test narrows the embed
const control = supabase.from('messages').select('id,x:channels(id,foo:channel_details(id))').not('x.foo', 'is', null)
export type Control = Expect<Equal<Data<typeof control>, { id: number; x: { id: number; foo: { id: number } } | null }[]>>
`

  it('is not applied to the other owner (the witnesses)', async () => {
    // the spread wins `x` in the response, and the friends it lists have no third wheel. The request is the typed one,
    // with its predicate; the body is parsed, as the consumer reads it (a key written twice is the last one), and the
    // raw text is kept to tell the order of the duplicate keys
    const url = new URL(`${REST}/messages`)
    url.searchParams.set(
      'select',
      'id,x:channels(id,foo:channel_details(id)),...users(x:best_friends!first_user(foo:third_wheel))'
    )
    url.searchParams.set('x.foo', 'not.is.null')
    url.searchParams.set('order', 'id')
    url.searchParams.set('limit', '1')
    const raw = await (await fetch(url)).text()
    const rows = JSON.parse(raw) as { x: unknown }[]
    const x = rows[0]?.x
    expect({ raw, x: Array.isArray(x) }).toEqual({ raw, x: true })
    expect({ raw, friends: (x as { foo: unknown }[]).some((f) => f.foo === null) }).toEqual({
      raw,
      friends: true,
    })
    // the quoted alias holds the dot of the key of the embed below `friend`: the leaf is null for the second friend
    const dotted = await (
      await fetch(
        `${REST}/users?select=username,best_friends!first_user("friend.messages":third_wheel,friend:users!first_user(messages(id)))&best_friends.friend.messages=not.is.null&username=eq.supabot`
      )
    ).text()
    expect(dotted).toContain('"friend.messages": null')
  })

  it('withholds the narrowing under the colliding output', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
