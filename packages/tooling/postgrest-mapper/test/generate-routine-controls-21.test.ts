import type { Planner, PlanSuccess, ShapeField, Supplementary } from '@supabase/postgrest-planner'
import { createSelectsContext, printSelects } from '../src'
import type { AcquiredSchema } from '../src'
import { relationKey } from '../src/keys'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { PrintedOverrides } from '../src/printer/overrides'
import type { EmbedRequirement } from '../src/printer/overrides'
import { Client } from 'pg'

// The twenty-first conformance round. A row-removing filter (a limit of 0, an offset, a filter) on an `!inner`
// descendant of a left-joined to-one embed is applied inside the `!inner` lateral subquery: with no row left, the join
// drops the row of the embed above it and the embed is null. The planner reports that embed as `filtered`, which no
// relationship declaration may remove, not as `nested-inner`, which a declaration that lists the descendant restores.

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

const FIELDS = 'id,channels(id,channel_details!inner(id))'
const CHAIN = 'id,channels(id,channel_details!inner(id,channels!inner(id)))'
const PRESENT = 'PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>'
const PRESENT_CHAIN =
  'PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }> }>'
const FORWARD = 'channel_details_id_fkey'

/** The printed value of the property `name` of `entry` (`PgrstObject<{ ... }>`, with ` | null` when nullable) */
function embedValue(entry: string, name: string): string {
  const start = entry.indexOf(`${name}: PgrstObject<`)
  expect(start).toBeGreaterThanOrEqual(0)
  let depth = 0
  let end = start + `${name}: `.length
  for (; end < entry.length; end++) {
    if (entry[end] === '<') depth++
    else if (entry[end] === '>' && --depth === 0) break
  }
  const rest = /^ \| null/.exec(entry.slice(end + 1))
  return entry
    .slice(start + `${name}: `.length, end + 1 + (rest ? rest[0].length : 0))
    .replace(/\s+/g, ' ')
}

describe('a filter on the `!inner` descendant of a left-joined to-one embed', () => {
  let planner: Planner
  beforeAll(async () => {
    const wasmPath = plannerWasmPath()
    const { loadPlanner } = await import('@supabase/postgrest-planner')
    planner = await loadPlanner(wasmPath ? { wasmPath } : {})
  })

  /**
   * The embed `channels` of `channel_details`, as `printSelects` prints it for the plan of `select` + `query`, under
   * `PrintedOverrides` as a caller builds it: `channel_details` -> `channels` is declared present, and requires the
   * `!inner` descendants `requires` lists (the constraint `channel_details_id_fkey` runs both ways: it is also the
   * relationship of the one-to-one reverse embed)
   */
  function printedChannels(select: string, query: string, requires: EmbedRequirement[]): string {
    const loaded = planner.load({
      config: acquired.config,
      schema: acquired.dump,
      supplementary: acquired.supplementary as unknown as Supplementary,
    })
    if (!loaded.ok) throw new Error(`load failed: ${JSON.stringify(loaded)}`)
    try {
      const plan = (url: string) =>
        planner.plan(loaded.handle, { method: 'GET', url }) as PlanSuccess
      const fieldsOf = (relation: string): readonly ShapeField[] =>
        plan(`/${relation}?select=*`).shape!.fields
      const shape = plan(`/channel_details?select=${select}${query}`).shape!
      const overrides = new PrintedOverrides(
        './supabase.overrides.js',
        [],
        [
          {
            origin: relationKey('public', 'channel_details'),
            via: FORWARD,
            target: relationKey('public', 'channels'),
            requires,
            queries: [],
          },
        ]
      )
      const context = createSelectsContext({
        supplementary: acquired.supplementary,
        plans: new Map(
          ['channel_details', 'channels'].map((name) => [
            relationKey('public', name),
            fieldsOf(name),
          ])
        ),
        traces: new Map(),
        jsonSchemas: new Map(),
        overrides,
      })
      const key = `r|public|channel_details|${select}`
      const text = printSelects(context, [{ key, shape }])
      const start = text.indexOf(`'${key}': {`)
      expect(start).toBeGreaterThanOrEqual(0)
      const entry = text.slice(start, text.indexOf('\n    }', start))
      return embedValue(entry, 'channels')
    } finally {
      planner.freeCache(loaded.handle)
    }
  }

  const needsDetails: EmbedRequirement[] = [
    { via: FORWARD, target: relationKey('public', 'channel_details'), requires: [] },
  ]
  const needsChain: EmbedRequirement[] = [
    {
      via: FORWARD,
      target: relationKey('public', 'channel_details'),
      requires: [{ via: FORWARD, target: relationKey('public', 'channels'), requires: [] }],
    },
  ]

  it('is null in PostgREST when the lateral subquery returns no row (the witness)', async () => {
    const join = (limit: string) => `select cd.id, c.id as channel
      from public.channel_details cd
      left join lateral (
        select ch.id from public.channels ch
        inner join lateral (select d.id from public.channel_details d where d.id = ch.id ${limit}) x on true
        where ch.id = cd.id
      ) c on true
      order by cd.id limit 1`
    expect((await db.query(join(''))).rows[0]!.channel).not.toBeNull()
    expect((await db.query(join('limit 0'))).rows[0]!.channel).toBeNull()
  })

  it('removes the null the data decides, with the descendant listed (control)', () => {
    expect(printedChannels(FIELDS, '', needsDetails)).toBe(PRESENT)
    expect(printedChannels(CHAIN, '', needsChain)).toBe(PRESENT_CHAIN)
    // a limit above 0 keeps the row of a child that has one
    expect(printedChannels(FIELDS, '&channels.channel_details.limit=1', needsDetails)).toBe(PRESENT)
    // with no declaration, or one that leaves the descendant out, the embed stays nullable
    expect(printedChannels(FIELDS, '', [])).toBe(`${PRESENT} | null`)
  })

  it('cannot remove the null of a limit, an offset or a filter on the `!inner` descendant', () => {
    for (const filter of ['limit=0', 'offset=1', 'id=eq.1']) {
      const out = printedChannels(FIELDS, `&channels.channel_details.${filter}`, needsDetails)
      expect(out).toBe(`${PRESENT} | null`)
    }
  })

  it('cannot remove it for a filter at the bottom of a chain of `!inner` descendants', () => {
    for (const filter of ['limit=0', 'offset=1', 'slug=eq.x']) {
      expect(
        printedChannels(CHAIN, `&channels.channel_details.channels.${filter}`, needsChain)
      ).toBe(`${PRESENT_CHAIN} | null`)
    }
  })
})
