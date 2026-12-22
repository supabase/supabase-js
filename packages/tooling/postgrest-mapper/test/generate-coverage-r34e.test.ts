import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 34, rpc enumeration and set-only coverage (`s114_*`, migration 114).
 * - F5: a call with seven keys that an overload with seven optional ones takes keeps the key sets a strict consumer asks
 *   for, one of the keys being `undefined`.
 * - F9: a set-returning function is still a set where a key set the call cannot be is a dispatch error (two overloads
 *   that default every argument answer `PGRST203` to no key), and a VARIADIC argument without a default is required.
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

describe('F5: seven keys, one of them undefined', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const a: number | undefined
declare const b: number, c: number, d: number, e: number, f: number, g: number
const q = supabase.rpc('s114_search', { a, b, c, d, e, f, g })
export type Search = Expect<Equal<Data<typeof q> extends { username: string }[] ? true : false, true>>
`

  it('plans the seven-key call and the call without `a` that a strict consumer asks for', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
    const keys = [...result.text.matchAll(/^\s+keys: ('a' \| 'b'[^\n]*|'b' \| 'c'[^\n]*)$/gm)].map(
      (m) => m[1]
    )
    expect(keys).toContain("'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g'")
    expect(keys).toContain("'b' | 'c' | 'd' | 'e' | 'f' | 'g'")
  }, 240_000)
})

describe('F9: a set whose other key sets are dispatch errors', () => {
  // `s114_both(a)` and `s114_both(b)` are two set-returning overloads that default every argument: a call without a key
  // is ambiguous (PGRST203). `{ a }` with `a` possibly `undefined` is the call of the integer overload or that
  // ambiguous one, and the ambiguous one is a guessed key set: it answers with an error, not a row, so it is left out of
  // the grading of the set-only coverage (`answersWithRows`). A stable literal, not an unknown object: that one warns
  // (generate-coverage-r36e), which suppresses the finding before any key set is graded.
  it('is not a finding when the key of the overload that answers a set may be absent', async () => {
    expect(
      await findings(
        `  const q = supabase.rpc('s114_both', { a })
  q.limit(0)
  return await q`,
        'a: number | undefined'
      )
    ).toEqual([])
  }, 120_000)

  it('is not a finding when a conditional value of a literal may leave the key out', async () => {
    expect(
      await findings(
        `  const q = supabase.rpc('s114_both', { a: flag ? 1 : undefined })
  q.limit(0)
  return await q`,
        'flag: boolean'
      )
    ).toEqual([])
  }, 120_000)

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

  it('is not a finding for a VARIADIC argument that is supplied', async () => {
    expect(
      await findings(`  const q = supabase.rpc('s114_variadic', { tags: [1, 2] })
  q.limit(0)
  return await q`)
    ).toEqual([])
  }, 120_000)

  it('prints a VARIADIC argument without a default as required', async () => {
    const { text } = await generateResult(
      acquired,
      `declare const supabase: any\nexport const q = supabase.rpc('s114_variadic', { tags: [1] })\n`
    )
    expect(text).toMatch(/s114_variadic: \{\s+Args: \{\s+tags: /)
  }, 120_000)
})
