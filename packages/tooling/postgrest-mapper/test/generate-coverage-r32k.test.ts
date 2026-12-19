import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 32, scanner coverage of rpc calls (`s112_search`, migration 112, and the earlier `s106_pick`, one row for no
 * key and a set for `p`; `get_user_recent_messages`, two overloads that both answer with a set).
 * - F4: seven keys written as identifiers are all maybe-keys, more than the six the planner enumerates. The call is
 *   still planned for the key sets that select an overload, as the strict consumer asks for them.
 * - F5: an unknown `args` object dispatches to one of the overloads, which are all listed.
 * - F12: the POST body is serialized when the request runs, so an `args` object that is read again may have changed.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** `<line> <kind>` of every finding that fails the run for `body`, written in a function of `supabase` */
async function findings(body: string, params = 'name: string'): Promise<string[]> {
  return (await run(body, params)).findings
}

/** the findings and the warnings of `body`, written in a function of `supabase` */
async function run(
  body: string,
  params = 'name: string'
): Promise<{ findings: string[]; warnings: string[] }> {
  const source = `declare const supabase: any
export async function f(${params}) {
${body}
}
`
  const { coverage, warnings } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings }
}

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

describe('F4: more maybe-keys than the planner enumerates', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const a: number, b: number, c: number, d: number, e: number, f: number
declare const z: number | undefined
// a..f are required, z has a default: z is the only key the consumer may find absent, and the only call asks for both sets
const seven = supabase.rpc('s112_search', { a, b, c, d, e, f, z })
export type Seven = Expect<Equal<Data<typeof seven> extends { username: string }[] ? true : false, true>>
`

  it('plans the six-key and the seven-key calls a strict consumer asks for', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
    const keys = [...result.text.matchAll(/^\s+keys: ('a' \| 'b'[^\n]*)$/gm)].map((m) => m[1])
    expect(keys.sort()).toEqual([
      "'a' | 'b' | 'c' | 'd' | 'e' | 'f'",
      "'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'z'",
    ])
  }, 240_000)

  it('is not a finding when every key set that selects an overload answers with a set', async () => {
    expect(
      await findings(
        `  const q = supabase.rpc('s112_search', { a, b, c, d, e, f, z })
  q.limit(0)
  await q`,
        'a: number, b: number, c: number, d: number, e: number, f: number, z: number | undefined'
      )
    ).toEqual([])
  }, 120_000)
})

describe('F5: an unknown args object whose overloads are all listed', () => {
  // `get_user_recent_messages(user_row users)` and `(active_user_row active_users)`: both answer with a set. The caller
  // is typed by the generated arguments of the function, so the call is one the consumer accepts
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient
type Args = SupabaseDatabase['public']['Functions']['get_user_recent_messages']['Args']
export async function recent(args: Args) {
  const q = supabase.rpc('get_user_recent_messages', args)
  q.limit(10)
  return await q
}
`

  it('is not a finding when every overload answers with a set, for a caller typed by the generated arguments', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.coverage).toEqual([])
    expect(result.text).toContain("keys: 'active_user_row'")
    expect(result.text).toContain("keys: 'user_row'")
    const checked = typecheckConsumer({ files: { 'db.d.ts': result.text, 'app.ts': APP } })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)

  // round 36: an unknown object warns instead (the warned-request rule), so the key set is a stable literal whose key
  // may be absent: `s106_pick()` answers with a row. Round 38: with `p` present it answers with a set, so which one the
  // request takes depends on a value the scanner does not see: a warning, a finding only when every key set gives it
  it('is a warning when an overload answers with a row', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p })
  q.limit(0)
  return await q`,
      'p: number | undefined'
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: .*unless the call is sent with a key set/),
    ])
  }, 120_000)
})

describe('F12: the argument object a POST request keeps', () => {
  // round 34: an object that may change keeps the keys it is written with as the plan, and the change is the
  // `escaped-builder` warning at the argument (generate-coverage-r34a.test.ts), not a finding that fails the run
  it('is a warning, not a finding, once it is changed before the request runs', async () => {
    expect(
      await findings(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args)
  Object.assign(args, { p: undefined })
  q.limit(0)
  await q.throwOnError()`)
    ).toEqual([])
  }, 120_000)

  it('is a warning, not a finding, when it is also handed on', async () => {
    expect(
      await findings(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args)
  JSON.parse(name, () => args)
  q.limit(0)
  await q`)
    ).toEqual([])
  }, 120_000)

  it('is evidence while the call is the only use of it', async () => {
    expect(
      await findings(`  const args = { p: 1 }
  const q = supabase.rpc('s106_pick', args)
  q.limit(0)
  await q`)
    ).toEqual([])
  }, 120_000)
})
