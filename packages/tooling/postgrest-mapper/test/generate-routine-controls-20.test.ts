import { loadPlanner } from '@supabase/postgrest-planner'
import type { Planner, PlanSuccess, ShapeField, Supplementary } from '@supabase/postgrest-planner'
import { createSelectsContext, generateDeclarations, printSelects } from '../src'
import type { AcquiredSchema, GenerateDeclarationsResult } from '../src'
import { relationKey } from '../src/keys'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twentieth conformance round (migration 98, `s98_*`). One decision owns every request-side foreign key proof: the
// planner. It withholds them when `db-extra-search-path` names `pg_catalog` or when `db-hoisted-tx-settings` can hoist a
// `search_path` (PostgREST applies the setting of a function to the whole transaction of its call, so the unqualified `=`
// of an embed join resolves on it), and it no longer answers `view-origin-traceable` then, so a printer that reads its
// plan (the generator, or the exported `createSelectsContext` and `printSelects`) needs no request configuration.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const NEST_SELECT = 'root_id,s96_nest_root(id)'
const NEST_INT = 'PgrstObject<{ id: number }>'

const SOURCE =
  [
    // the rows of a function that selects the stored columns unchanged, under its own `search_path`
    `supabase.rpc('s98_nest_children').select('${NEST_SELECT}')`,
    // a table and a view of the same key
    `supabase.from('s96_nest_child').select('${NEST_SELECT}')`,
    `supabase.from('s98_nest_view').select('${NEST_SELECT}')`,
  ].join('\n') + '\n'

const KEYS = {
  function: 'f|public|s98_nest_children|root_id,s96_nest_root(id)',
  table: 'r|public|s96_nest_child|root_id,s96_nest_root(id)',
  view: 'r|public|s98_nest_view|root_id,s96_nest_root(id)',
}

async function run(schema: AcquiredSchema): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(schema, {
    'src/app.ts': SOURCE,
    [OVERRIDES]: 'export type Overrides = {}\n',
  })
  try {
    return await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}

const withConfig = (config: Record<string, unknown>): AcquiredSchema => ({
  ...acquired,
  config: { ...acquired.config, ...config },
})

/** The entry printed for the planned call `key` */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The embed `s96_nest_root` of the entry `key`, as printed: `PgrstObject<{ id: number }> | null` */
function nestRoot(text: string, key: string): string {
  const m = /s96_nest_root: (PgrstObject<\{[^}]*\}>(?: \| null)?)(?:;| \}>)/.exec(
    entryOf(text, key)
  )
  expect(m).not.toBeNull()
  return m![1]!
}

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

const rows = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.query<Record<string, unknown>>(sql)).rows

describe('a function whose own `search_path` PostgREST hoists to the request', () => {
  const JOIN = `select c.root_id, r.id from public.s98_nest_children() c
    left join public.s96_nest_root r on c.root_id = r.id`

  it('joins no parent under the hoisted path, though the key proves one (the unqualified `=` is `s82_ops`)', async () => {
    expect(
      await rows(
        `select proconfig::text from pg_proc where proname = 's98_nest_children' and pronamespace = 'public'::regnamespace`
      )
    ).toEqual([{ proconfig: '{"search_path=s82_ops, public, pg_catalog"}' }])
    // `db-hoisted-tx-settings = search_path`: the setting of the function is set for the transaction before the statement
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL search_path = s82_ops, public, pg_catalog')
      expect(await rows(JOIN)).toEqual([{ root_id: 1, id: null }])
    } finally {
      await db.query('ROLLBACK')
    }
    expect(await rows(JOIN)).toEqual([{ root_id: 1, id: 1 }])
  })

  let normal: GenerateDeclarationsResult
  let hoisted: GenerateDeclarationsResult
  let unrelated: GenerateDeclarationsResult
  let pattern: GenerateDeclarationsResult
  beforeAll(async () => {
    normal = await run(acquired)
    hoisted = await run(withConfig({ 'db-hoisted-tx-settings': 'search_path' }))
    unrelated = await run(
      withConfig({
        'db-hoisted-tx-settings': 'statement_timeout, plan_filter.statement_cost_limit',
      })
    )
    pattern = await run(withConfig({ 'db-hoisted-tx-settings': 'work_mem, Search_.*' }))
  }, 900_000)

  it('proves the embeds of the rows of a function, of a table and of a view without it (controls)', () => {
    for (const key of Object.values(KEYS)) expect(nestRoot(normal.text, key)).toBe(NEST_INT)
  })

  it('keeps the same embeds when only other settings are hoisted', () => {
    for (const key of Object.values(KEYS)) expect(nestRoot(unrelated.text, key)).toBe(NEST_INT)
  })

  it.each(Object.entries(KEYS))(
    'keeps the embed of the %s nullable when `search_path` is hoisted',
    (_, key) => {
      expect(nestRoot(hoisted.text, key)).toBe(`${NEST_INT} | null`)
      expect(nestRoot(pattern.text, key)).toBe(`${NEST_INT} | null`)
    }
  )
})

describe('the exported selects printer, given a plan of an explicit `pg_catalog`', () => {
  // the plain view of migration 98 projects `root_id` of `s96_nest_child` unchanged: the ordinary pass-through trace of
  // the one column the key is of
  const base = { schema: 'public', relation: 's96_nest_child', column: 'root_id' }
  const VIEW_KEY = KEYS.view

  let planner: Planner
  beforeAll(async () => {
    const wasmPath = plannerWasmPath()
    planner = await loadPlanner(wasmPath ? { wasmPath } : {})
  })

  /** What `printSelects` prints for the view's embed, from the plan of a planner loaded with `config` and nothing else */
  function printedEmbed(config: Record<string, unknown>): string {
    const loaded = planner.load({
      config: { ...acquired.config, ...config },
      schema: acquired.dump,
      supplementary: acquired.supplementary as unknown as Supplementary,
    })
    if (!loaded.ok) throw new Error(`load failed: ${JSON.stringify(loaded)}`)
    try {
      const plan = (url: string) =>
        planner.plan(loaded.handle, { method: 'GET', url }) as PlanSuccess
      const fieldsOf = (relation: string): readonly ShapeField[] =>
        plan(`/${relation}?select=*`).shape!.fields
      const context = createSelectsContext({
        supplementary: acquired.supplementary,
        plans: new Map(
          ['s98_nest_view', 's96_nest_child', 's96_nest_root'].map((name) => [
            relationKey('public', name),
            fieldsOf(name),
          ])
        ),
        traces: new Map([
          [
            relationKey('public', 's98_nest_view'),
            new Map([['root_id', { nullable: false, source: base }]]),
          ],
        ]),
        jsonSchemas: new Map(),
      })
      const shape = plan(`/s98_nest_view?select=${NEST_SELECT}`).shape!
      return nestRoot(printSelects(context, [{ key: VIEW_KEY, shape }]), VIEW_KEY)
    } finally {
      planner.freeCache(loaded.handle)
    }
  }

  it('restores the parent of the view without a request configuration (control)', () => {
    expect(printedEmbed({})).toBe(NEST_INT)
  })

  it('keeps the parent nullable under `s82_ops,pg_catalog`, the path of the SQL witness', async () => {
    expect(printedEmbed({ 'db-extra-search-path': 's82_ops,pg_catalog' })).toBe(
      `${NEST_INT} | null`
    )
    // the parent is absent under that path: `s82_ops.=(integer, integer)` returns NULL
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL search_path = s82_ops, pg_catalog')
      expect(
        await rows(
          `select v.root_id, r.id from public.s98_nest_view v left join public.s96_nest_root r on v.root_id = r.id`
        )
      ).toEqual([{ root_id: 1, id: null }])
    } finally {
      await db.query('ROLLBACK')
    }
  })

  it('keeps it nullable under a hoisted `search_path`', () => {
    expect(printedEmbed({ 'db-hoisted-tx-settings': 'search_path' })).toBe(`${NEST_INT} | null`)
  })
})
