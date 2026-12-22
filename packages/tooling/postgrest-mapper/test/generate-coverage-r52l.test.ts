import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 52, F8: the consumer's lookup of an rpc entry does not depend on how many calls the entry lists. The scanner bounds
 * the key sets of one argument object, but one function/select entry holds the calls of every site that selects it, and the
 * consumer used to walk that whole tuple recursively (TypeScript stops a conditional type at a thousand steps, TS2589).
 * Five sites of round-49 witness A (each 208 key sets), told apart by one fixed key each, list 1,040 calls in one entry.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
const SITES = [1, 2, 3, 4, 5]

// all eight values are declared numbers: the scanner's uncertainty (a reused holder, a hidden object) stays, and the
// consumer needs only the complete key set of each site
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
${'bcdefgh'
  .split('')
  .map((k) => `declare const ${k}: number`)
  .join('\n')}
`

// witness A (generate-coverage-r50k): one field read out of a reused holder, two out of a hidden object; `source<N>`
// is the fixed key that keeps the calls of the sites apart
const site = (n: number) => `const holder${n} = { a: c }
console.log(holder${n})
const hidden${n}: { b: number; g: number } = { b, g }
const r${n} = supabase.rpc('${FUNCTION}', { source${n}: 1, a: holder${n}.a, b: hidden${n}.b, c, d, e, f, g: hidden${n}.g, h })
export type W${n} = Expect<Equal<Data<typeof r${n}>, number>>
`

const calls = (text: string): number => text.match(/\n\s+keys: /g)?.length ?? 0

describe('F8: the lookup of an entry that lists more than a thousand calls', () => {
  it('finds the call of every site (five sites of witness A in one entry)', async () => {
    const app = `${PRELUDE}${SITES.map(site).join('')}`
    const result = await generateResult(acquired, app)
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': app },
    })
    // round 56: past the bound each site's key sets are one range, so the entry lists ten calls and five ranges
    // instead of 1,040 calls; each site is still found apart
    expect(calls(result.text)).toBe(10)
    expect(result.text.match(/\n\s+range: /g)).toHaveLength(5)
    expect(result.diagnostics).toEqual([])
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 480_000)
})
