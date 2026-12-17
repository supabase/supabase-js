import {
  createSelectsContext,
  printSelects,
  relationKey,
  PLANNER_ABI,
  type AcquiredSchema,
  type PlannerHost,
  type Supplementary,
} from '../src'
import type { PlanRequest, PlanResult, ShapeField } from '@supabase/postgrest-planner'
import { generateText } from './support/declarations'
import { column, supplementary as catalog, table } from './support/printer'

const supplementary: Supplementary = catalog({
  relations: [
    table('public', 'a.b', [column('left_id', 'integer', 1)]),
    table('public.a', 'b', [column('right_name', 'text', 1)]),
  ],
})
const acquired: AcquiredSchema = {
  dump: '{}',
  config: { 'db-schemas': 'public,public.a' },
  pgVersionNum: 170000,
  postgrestVersion: '16.8',
  supplementary,
}

const hostFor = (supplementary: Supplementary): PlannerHost => ({
  info: async () => ({
    ok: true,
    abi: PLANNER_ABI,
    ghc: 'ghc',
    postgrest: { version: '16.8', tag: 'v16.8', commit: '' },
  }),
  load: async () => ({ ok: true, degraded: [] }) as never,
  plan: async () => ({ ok: false }) as never,
  planMany: async (requests: PlanRequest[]): Promise<PlanResult[]> =>
    requests.map((r) => {
      const name = decodeURIComponent(r.url.slice(1).split('?')[0]!)
      const schema = r.headers?.['Accept-Profile'] ?? 'public'
      const rel = supplementary.relations.find((x) => x.schema === schema && x.name === name)!
      const fields: ShapeField[] = rel.columns.map((c) => ({
        name: c.name,
        pgType: c.type === 'integer' ? 'int4' : c.type === 'jsonb' ? 'jsonb' : 'text',
        nullable: !c.notNull,
        provenance: { kind: 'plain', source: { schema, relation: name, column: c.name } },
      }))
      return { ok: true, shape: { relation: { schema, name }, fields, embeds: [] } } as never
    }),
  close: async () => undefined,
})
const host = hostFor(supplementary)

/**
 * Two relations whose schema and name join to the same dotted string (`public."a.b"` and `"public.a".b`) are two
 * relations: both are planned, printed, and typed from their own columns.
 */
describe('relations whose qualified names look alike', () => {
  it('prints both, each with its own columns', async () => {
    const text = await generateText(acquired, 'export {}', { createHost: () => host })
    expect(text).toMatch(
      /'a\.b': \{\s+Row: \{\s+left_id: number/
    )
    expect(text).toMatch(
      /'public\.a': \{\s+Tables: \{\s+b: \{\s+Row: \{\s+right_name: string/
    )
  })
})

/**
 * A view over `public."a.b"` and `"public.a".b`, which are views themselves: each is traced from its own definition,
 * and each JSON column keeps the type its own CHECK constraint proves.
 */
describe('views and checked JSON columns whose qualified names look alike', () => {
  const view = (
    schema: string,
    name: string,
    columns: ReturnType<typeof column>[],
    sql: string
  ) => ({
    ...table(schema, name, columns),
    kind: 'v' as const,
    viewDefinition: sql,
  })
  const jsonCheck = (schema: string, name: string, column: string, type: string) => ({
    schema,
    table: name,
    constraint: `${name}_${column}_shape`,
    definition: `CHECK (((${column} IS NULL) OR extensions.jsonb_matches_schema('{"type":"${type}"}'::json, ${column})))`,
    columns: [column],
    validated: true,
  })
  const pair: Supplementary = {
    ...supplementary,
    relations: [
      table('public', 'base_required', [column('id', 'integer', 1)]),
      table('public', 'base_optional', [column('id', 'integer', 1, false)]),
      view(
        'public',
        'a.b',
        [column('id', 'integer', 1)],
        ' SELECT base_required.id\n   FROM public.base_required;'
      ),
      view(
        'public.a',
        'b',
        [column('id', 'integer', 1, false)],
        ' SELECT base_optional.id\n   FROM public.base_optional;'
      ),
      view(
        'public',
        'both',
        [column('left_id', 'integer', 1), column('right_id', 'integer', 2)],
        ' SELECT l.id AS left_id,\n    r.id AS right_id\n   FROM public."a.b" l,\n    "public.a".b r;'
      ),
      table('public', 'docs.left', [column('doc', 'jsonb', 1), column('only_left', 'jsonb', 2)]),
      table('public.docs', 'left', [column('doc', 'jsonb', 1)]),
    ],
    jsonSchemaChecks: [
      jsonCheck('public', 'docs.left', 'doc', 'string'),
      jsonCheck('public', 'docs.left', 'only_left', 'boolean'),
      jsonCheck('public.docs', 'left', 'doc', 'number'),
    ],
  }
  const generate = (): Promise<string> =>
    generateText(
      {
        ...acquired,
        config: { 'db-schemas': 'public,public.a,public.docs' },
        supplementary: pair,
      },
      'export {}',
      { createHost: () => hostFor(pair) }
    )

  it('traces each view from its own definition', async () => {
    const text = await generate()
    const row = /both: \{\s+Row: \{([^}]*)\}/.exec(text)?.[1] ?? ''
    expect(row).toMatch(/left_id: number\s/)
    expect(row).toMatch(/right_id: number \| null/)
  })

  it('derives each JSON column type from the constraint of its own table', async () => {
    const text = await generate()
    const rowOf = (table: string): string =>
      new RegExp(`${table}: \\{\\s+Row: \\{([^}]*)\\}`).exec(text)?.[1] ?? ''
    const left = rowOf("'docs\\.left'")
    expect(left).toMatch(/doc: string\s/)
    expect(left).toMatch(
      /only_left: boolean\s/
    )
    expect(rowOf('left')).toMatch(/doc: number\s/)
  })
})

/**
 * The traces of a write and of an INSTEAD OF trigger are stored beside the reads of the views, each under a key of its
 * own: a schema called `w|public` or `t|public` holds a view `v`, and the traces of `public.v` are not its. `public.v`
 * is written through the trigger of `public.b` below it, so it has both. The view of `w|public` is always NULL, the
 * one of `t|public` never.
 */
describe('views in a schema whose name looks like the trace of a write', () => {
  const view = (schema: string, name: string, sql: string) => ({
    ...table(schema, name, [column('id', 'integer', 1)]),
    kind: 'v' as const,
    viewDefinition: sql,
  })
  const trigger = (r: ReturnType<typeof view>, below: boolean) => ({
    ...r,
    ...(below
      ? { insteadTriggersBelow: { insert: true, update: false } }
      : { insteadTriggers: { insert: true, update: false } }),
  })
  const relations = [
    table('public', 'base', [column('id', 'integer', 1)]),
    trigger(view('public', 'b', ' SELECT base.id\n   FROM public.base;'), false),
    trigger(view('public', 'v', ' SELECT b.id\n   FROM public.b;'), true),
    view('w|public', 'v', ' SELECT NULL::integer AS id;'),
    view('t|public', 'v', ' SELECT base.id\n   FROM public.base;'),
  ]
  const looking: Supplementary = { ...supplementary, relations }
  const generate = (): Promise<string> =>
    generateText(
      {
        ...acquired,
        config: { 'db-schemas': 'public,w|public,t|public' },
        supplementary: looking,
      },
      'export {}',
      { createHost: () => hostFor(looking) }
    )

  it('keeps the read of each view and the traces of its writes apart', async () => {
    const text = await generate()
    // the text of one schema of `Database`, up to the closing brace at its own indentation: the views of the next one are not its
    const rowOf = (schema: string): string => {
      const start = text.indexOf(`\n    ${schema}: {`) + 1
      const section = text.slice(start, start + 1 + text.slice(start + 1).search(/\n {4}\S/))
      return /\n {8}v: \{\s+Row: \{([^}]*)\}/.exec(section)?.[1] ?? ''
    }
    expect(rowOf('public')).toMatch(/id: number\n/)
    expect(rowOf("'w|public'")).toMatch(/id: number \| null/)
    expect(rowOf("'t|public'")).toMatch(/id: number\n/)
  })
})

describe('select entries over a relation whose name has a dot', () => {
  const base = { schema: 'public', relation: 't', column: 'id' }
  const view = { schema: 'public', relation: 'v.w', column: 'id' }
  const viewSupplementary: Supplementary = {
    ...supplementary,
    relations: [table('public', 'v.w', [column('id', 'integer', 1)])],
  }
  const fields: ShapeField[] = [
    { name: 'id', pgType: 'int4', nullable: true, provenance: { kind: 'plain', source: view } },
    {
      name: 'doc',
      pgType: 'int4',
      nullable: true,
      provenance: {
        kind: 'jsonPath',
        path: [{ op: '->', key: 'a' }],
        of: { kind: 'plain', source: view },
      },
    } as ShapeField,
  ]
  const context = createSelectsContext({
    supplementary: viewSupplementary,
    plans: new Map([[relationKey('public', 'v.w'), [{ ...fields[0]!, pgType: 'text' }]]]),
    traces: new Map([
      [relationKey('public', 'v.w'), new Map([['id', { nullable: false, source: base }]])],
    ]),
    jsonSchemas: new Map(),
  })

  it("reads the view's trace and its select=* plan", () => {
    const text = printSelects(context, [
      {
        key: 'r|public|v.w|id,doc:id->a',
        shape: { relation: { schema: 'public', name: 'v.w' }, fields, embeds: [] } as never,
      },
    ])
    // traced to its base column and proven non-null, not the view's own nullable column
    expect(text).toMatch(/id: number;/)
    // the JSON path is typed against the column's planned type (`text` here), not the `jsonb` fallback
    expect(text).toContain(
      "PgrstJson<string, [{ op: '->'; key: 'a' }]>"
    )
  })
})
