import { buildFunctionTraceInputs, createTracer, type AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

// The types a domain chain of the covered schemas ends in (migration 81, `s81_*`). `s81_private` is no exposed schema:
// its range, its composite and the composite with a cast function of its own are in no list of the covered schemas, and
// a domain over one is only as precise as the acquisition lists the type it ends in. A domain whose chain ends in a type
// no list has may be over a domain that is not told of, so a cast of it, in a select the planner types and in a body the
// tracer reads, stays nullable. Each kind the chain can end in is listed, and the cast stays what PostgreSQL makes it.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

describe('the types a domain chain ends in', () => {
  it('lists a type outside the covered schemas of every kind a domain can be over', () => {
    const listed = new Map(
      acquired.supplementary.referencedTypes.map((t) => [`${t.schema}.${t.name}`, t.kind])
    )
    // a range, a composite, and the composite with a cast function; none is a domain, so none has a base
    expect(listed.get('s81_private.span')).toBe('r')
    expect(listed.get('s81_private.pair')).toBe('c')
    expect(listed.get('s81_private.tagged')).toBe('c')
    expect(
      acquired.supplementary.referencedTypes.find((t) => t.name === 'span')?.base ?? null
    ).toBeNull()
    // the domains over them are the covered schema's own
    expect(
      acquired.supplementary.types
        .filter((t) => t.kind === 'd' && t.name.startsWith('s81_'))
        .map((t) => t.base)
    ).toEqual(['s81_private.pair', 's81_private.span', 's81_private.tagged'])
  })
})

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

const SOURCE = [
  "declare const supabase: import('@supabase/postgrest-js').PostgrestClient",
  "supabase.from('s81_boxes').select('id, span_text:span::text, pair_text:pair::text, tagged_text:tagged::text')",
].join('\n')

const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Fns = SupabaseDatabase['public']['Functions']

// planned: the cast of a domain over a range or a composite is the cast of the type under it, which has no cast function
// to return NULL; the composite with a cast function of its own stays nullable
const planned = supabase.from('s81_boxes').select('id, span_text:span::text, pair_text:pair::text, tagged_text:tagged::text')
export type Planned = Expect<
  Equal<
    Data<typeof planned>,
    { id: number; span_text: string; pair_text: string; tagged_text: string | null }[]
  >
>
`

describe('a cast of a domain over a type outside the covered schemas', () => {
  it('is typed by the planner as the cast of the type under it, which a cast function of its own can return NULL for', async () => {
    const result = await generateResult(acquired, SOURCE)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 300_000)
})

describe('a query that reads a domain next to the type under it', () => {
  it('keeps the value non-null where the chain of the domain is read to its end', async () => {
    const tracer = await createTracer()
    // the catalog of the first function the tracer reads: the types and cast functions are those of the whole schema
    const catalog = buildFunctionTraceInputs(acquired.supplementary, { searchPath: ['public'] })[0]!
      .input.catalog
    // the common type of the two is the type under the domain, which a UNION converts both sides to; the cast function of
    // another type of the schema (`s81_private.tagged` to text) is none of the conversions between them
    const traced = await tracer.trace({
      sql: 'select b.span from public.s81_boxes b union all select b.raw from public.s81_boxes b',
      columns: ['v'],
      catalog,
    })
    expect(traced.columns[0]?.nullable).toBe(false)
  })
})
