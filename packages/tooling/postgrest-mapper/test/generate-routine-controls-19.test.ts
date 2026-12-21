import type { Planner, PlanSuccess, ShapeEmbed, Supplementary } from '@supabase/postgrest-planner'
import { createPlannerHost, generateDeclarations } from '../src'
import type { AcquiredSchema, GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The nineteenth conformance round of the routine descriptor (migration 97, `s97_*`). Three rules:
//   - a foreign key between two types proves nothing: both columns have one type and the key checks the pair with the
//     `pg_catalog` equality of it (`conpfeqop` is PK = FK: `int4` to `int8` is `int84eq`, no longer proven: a precision loss);
//   - the planner decides which keys prove an embed from the catalog it is given (`comparable`, absent proves nothing), the
//     same way for the object and the JSON document it is loaded with, so a direct load of acquired output agrees with the
//     mapper's host;
//   - when `db-extra-search-path` names `pg_catalog` no key proves a request-side match (a user `=` ahead of it can be the
//     equality PostgREST's join resolves to): the embeds of a table, of a view and of the rows of a function stay nullable, a
//     precision loss. The tracer's proofs inside a function body (its own search path) are unchanged.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const SMALL_SELECT = 'parent_id,s97_big_parent(label)'
const BIG_SELECT = 'parent_id,s97_small_parent(label)'
const SAME_SELECT = 'parent_id,s96_big_parent(label)'
const NEST_SELECT = 'root_id,s96_nest_root(id)'

const SOURCE =
  [
    // keys between two types
    `supabase.from('s97_small_child').select('${SMALL_SELECT}')`,
    `supabase.from('s97_big_child').select('${BIG_SELECT}')`,
    `supabase.rpc('s97_small_label')`,
    // keys of one type: a table, a function that returns the rows of one, a view, a join in a function body
    `supabase.from('s96_big_child').select('${SAME_SELECT}')`,
    `supabase.rpc('s96_big_children').select('${SAME_SELECT}')`,
    `supabase.from('s96_big_child_view').select('${SAME_SELECT}')`,
    `supabase.rpc('s96_big_label')`,
    `supabase.from('s96_nest_child').select('${NEST_SELECT}')`,
  ].join('\n') + '\n'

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

/** The acquired schema of a PostgREST configured with `path` as `db-extra-search-path` */
const withSearchPath = (path: string): AcquiredSchema => ({
  ...acquired,
  config: { ...acquired.config, 'db-extra-search-path': path },
})

/** The entry printed for the planned call `key` */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The row the planned call of the function `name` returns, as printed: `label: string | null` */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, `f|public|${name}|*`))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The embed `embed` of the entry `key`, as printed: `PgrstObject<{ label: string }> | null` */
function embedOf(text: string, key: string, embed: string): string {
  const m = new RegExp(`${embed}: (PgrstObject<\\{[^}]*\\}>(?: \\| null)?)(?:;| \\}>)`).exec(
    entryOf(text, key)
  )
  expect(m).not.toBeNull()
  return m![1]!
}

const ofFunction = (name: string, select: string): string => `f|public|${name}|${select}`
const ofRelation = (name: string, select: string): string => `r|public|${name}|${select}`
const NULLABLE = 'PgrstObject<{ label: string }> | null'
const NON_NULL = 'PgrstObject<{ label: string }>'

let normal: GenerateDeclarationsResult
let explicit: GenerateDeclarationsResult
let quoted: GenerateDeclarationsResult
beforeAll(async () => {
  normal = await run(acquired)
  // the path of the SQL witness below: a user equality of two integers (`s82_ops`, migration 82) ahead of an explicit
  // `pg_catalog`, as PostgREST parses the setting (it splits and trims the list and quotes every name itself)
  explicit = await run(withSearchPath('s82_ops,pg_catalog'))
  // the conservative policy: a quoted name of another case is read as `pg_catalog` too, though PostgREST quoting it makes it
  // a schema of that exact name
  quoted = await run(withSearchPath('s82_ops,public,extensions,"Pg_Catalog"'))
}, 900_000)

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

describe('a key between two types (the equality of one type, or no proof)', () => {
  const holder = (name: string) =>
    acquired.supplementary.relations.find((r) => r.schema === 'public' && r.name === name)

  it('is checked by the operator of the referenced type first (`conpfeqop` is PK = FK)', async () => {
    expect(
      await rows(
        `select conname, conpfeqop::regoperator[]::text as op from pg_constraint
         where conname in ('s97_small_child_parent_id_fkey', 's97_big_child_parent_id_fkey', 's96_nest_child_root_id_fkey')
         order by conname`
      )
    ).toEqual([
      { conname: 's96_nest_child_root_id_fkey', op: '{"=(integer,integer)"}' },
      { conname: 's97_big_child_parent_id_fkey', op: '{"=(integer,bigint)"}' },
      { conname: 's97_small_child_parent_id_fkey', op: '{"=(bigint,integer)"}' },
    ])
  })

  it('is acquired as not comparable, in either direction, and a key of one type as comparable', () => {
    const comparable = new Map(
      acquired.supplementary.foreignKeys.map((k) => [k.constraint, k.comparable])
    )
    expect(comparable.get('s97_small_child_parent_id_fkey')).toBe(false)
    expect(comparable.get('s97_big_child_parent_id_fkey')).toBe(false)
    expect(comparable.get('s96_nest_child_root_id_fkey')).toBe(true)
    expect(comparable.get('s96_big_child_parent_id_fkey')).toBe(true)
    expect(holder('s97_small_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([false])
    expect(holder('s97_big_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([false])
  })

  it('keeps the embeds and the join nullable (a precision loss: no row misses its parent)', async () => {
    expect(
      await rows(
        `select c.parent_id, p.label from public.s97_small_child c
         left join public.s97_big_parent p on c.parent_id = p.id`
      )
    ).toEqual([{ parent_id: 1, label: 'one' }])
    expect(
      embedOf(normal.text, ofRelation('s97_small_child', SMALL_SELECT), 's97_big_parent')
    ).toBe(NULLABLE)
    expect(embedOf(normal.text, ofRelation('s97_big_child', BIG_SELECT), 's97_small_parent')).toBe(
      NULLABLE
    )
    expect(rowOf(normal.text, 's97_small_label')).toBe('label: string | null')
  })
})

describe('a planner loaded directly with acquired output', () => {
  let planner: Planner
  beforeAll(async () => {
    const wasmPath = plannerWasmPath()
    const { loadPlanner } = await import('@supabase/postgrest-planner')
    planner = await loadPlanner(wasmPath ? { wasmPath } : {})
  })

  /** The to-one embed of `url` as the planner reports it, for the catalog as an object or as a JSON document */
  function embedsFor(schema: AcquiredSchema, url: string): ShapeEmbed[][] {
    const object = schema.supplementary as unknown as Supplementary
    return [object, JSON.stringify(object)].map((supplementary) => {
      const loaded = planner.load({ config: schema.config, schema: schema.dump, supplementary })
      if (!loaded.ok) throw new Error(`load failed: ${JSON.stringify(loaded)}`)
      try {
        const plan = planner.plan(loaded.handle, { method: 'GET', url }) as PlanSuccess
        return plan.shape!.embeds
      } finally {
        planner.freeCache(loaded.handle)
      }
    })
  }
  const verdict = (e: ShapeEmbed) => [e.nullable, e.reason, e.fkProven]

  it('does not prove the embed of a key between two types (a `text` column of a `char(1)` key, migration 94)', () => {
    for (const embeds of embedsFor(
      acquired,
      '/s94_text_child?select=parent_id,s94_char_parent(label)'
    )) {
      expect(embeds.map(verdict)).toEqual([[true, 'fk-not-validated', false]])
    }
  })

  it('does not prove the embed of an `int4` key of an `int8` one', () => {
    for (const embeds of embedsFor(acquired, `/s97_small_child?select=${SMALL_SELECT}`)) {
      expect(embeds.map(verdict)).toEqual([[true, 'fk-not-validated', false]])
    }
  })

  it('still proves the embed of a comparable key of one type', () => {
    for (const embeds of embedsFor(acquired, `/s96_big_child?select=${SAME_SELECT}`)) {
      expect(embeds.map(verdict)).toEqual([[false, 'fk-proven', true]])
    }
  })

  it('agrees with the host the mapper runs it in', async () => {
    const host = createPlannerHost({ wasmPath: plannerWasmPath() })
    try {
      expect((await host.load(acquired)).ok).toBe(true)
      const verdicts = async (url: string) => {
        const plan = (await host.plan({ method: 'GET', url })) as PlanSuccess
        return plan.shape!.embeds.map(verdict)
      }
      expect(await verdicts('/s94_text_child?select=parent_id,s94_char_parent(label)')).toEqual([
        [true, 'fk-not-validated', false],
      ])
      expect(await verdicts(`/s96_big_child?select=${SAME_SELECT}`)).toEqual([
        [false, 'fk-proven', true],
      ])
    } finally {
      await host.close()
    }
  })

  it('proves no key when `db-extra-search-path` names `pg_catalog`', () => {
    for (const embeds of embedsFor(
      withSearchPath('public,extensions,pg_catalog'),
      `/s96_big_child?select=${SAME_SELECT}`
    )) {
      expect(embeds.map(verdict)).toEqual([[true, 'fk-not-validated', false]])
    }
  })
})

describe('an explicit `pg_catalog` in `db-extra-search-path`', () => {
  const NEST_INT = 'PgrstObject<{ id: number }>'

  it('lets a user equality ahead of it be the join PostgREST writes, not the key’s', async () => {
    // `s82_ops.=(integer,integer)` (migration 82) returns NULL: a request that searches it before `pg_catalog` joins nothing
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL search_path = s82_ops, public, pg_catalog')
      expect(
        await rows(
          `select c.root_id, r.id from public.s96_nest_child c left join public.s96_nest_root r on c.root_id = r.id`
        )
      ).toEqual([{ root_id: 1, id: null }])
    } finally {
      await db.query('ROLLBACK')
    }
    expect(
      await rows(
        `select c.root_id, r.id from public.s96_nest_child c left join public.s96_nest_root r on c.root_id = r.id`
      )
    ).toEqual([{ root_id: 1, id: 1 }])
  })

  it('proves the embeds of a table, of a view and of the rows of a function without it (controls)', () => {
    expect(embedOf(normal.text, ofRelation('s96_big_child', SAME_SELECT), 's96_big_parent')).toBe(
      NON_NULL
    )
    expect(
      embedOf(normal.text, ofFunction('s96_big_children', SAME_SELECT), 's96_big_parent')
    ).toBe(NON_NULL)
    expect(
      embedOf(normal.text, ofRelation('s96_big_child_view', SAME_SELECT), 's96_big_parent')
    ).toBe(NON_NULL)
    expect(embedOf(normal.text, ofRelation('s96_nest_child', NEST_SELECT), 's96_nest_root')).toBe(
      NEST_INT
    )
  })

  const WITHDRAWN: [string, string, string, string][] = [
    ['a table', ofRelation('s96_big_child', SAME_SELECT), 's96_big_parent', NULLABLE],
    [
      'the rows of a function',
      ofFunction('s96_big_children', SAME_SELECT),
      's96_big_parent',
      NULLABLE,
    ],
    ['a view', ofRelation('s96_big_child_view', SAME_SELECT), 's96_big_parent', NULLABLE],
    [
      'the key and the user equality of two integers',
      ofRelation('s96_nest_child', NEST_SELECT),
      's96_nest_root',
      `${NEST_INT} | null`,
    ],
  ]

  it.each(WITHDRAWN)(
    'keeps the embed of %s nullable with it, as PostgREST parses it',
    (_, key, embed, printed) => {
      expect(embedOf(explicit.text, key, embed)).toBe(printed)
    }
  )

  it.each(WITHDRAWN)(
    'keeps the embed of %s nullable under a quoted name of another case (conservative policy)',
    (_, key, embed, printed) => {
      expect(embedOf(quoted.text, key, embed)).toBe(printed)
    }
  )

  it('leaves the proof of a join inside a function body alone (its own empty search path)', () => {
    expect(rowOf(normal.text, 's96_big_label')).toBe('label: string')
    expect(rowOf(explicit.text, 's96_big_label')).toBe('label: string')
    expect(rowOf(quoted.text, 's96_big_label')).toBe('label: string')
  })
})
