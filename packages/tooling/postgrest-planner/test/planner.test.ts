import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  defaultWasmPath,
  loadPlanner,
  parseConfigDump,
  type EmbedPlan,
  type LoadInput,
  type LoadSuccess,
  type PlanCrud,
  type PlanMutation,
  type Planner,
  type PlanRequest,
  type PlanResult,
  type PlanRpc,
  type PlanSuccess,
  type ShapeEmbed,
  type ShapeField,
} from '../src'

const fixtures = join(__dirname, 'fixtures')

const baseInput = (): LoadInput => ({
  config: parseConfigDump(readFileSync(join(fixtures, 'dump-config.txt'), 'utf8')),
  schema: readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'),
})
const supplementaryText = () => readFileSync(join(fixtures, 'supplementary.json'), 'utf8')

let planner: Planner
/** Loaded without a supplementary catalog. */
let handle: number
/** Loaded with `fixtures/supplementary.json`. */
let catalog: number

const loaded = (res: ReturnType<Planner['load']>): LoadSuccess => {
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`)
  return res
}

beforeAll(async () => {
  if (!existsSync(defaultWasmPath())) {
    throw new Error(`${defaultWasmPath()} is missing: run "nx build:wasm postgrest-planner"`)
  }
  planner = await loadPlanner()
  handle = loaded(planner.load(baseInput())).handle
  catalog = loaded(planner.load({ ...baseInput(), supplementary: supplementaryText() })).handle
})

afterAll(() => {
  planner?.freeCache(handle)
  planner?.freeCache(catalog)
})

/** A successful CRUD plan; the mutation and RPC parts are optional so one helper serves every test. */
type Crud = PlanCrud &
  Partial<Pick<PlanMutation, 'mutation'> & Pick<PlanRpc, 'call' | 'routine' | 'payloadKeys'>>
const ok = (res: PlanResult): Crud => {
  if (!res.ok) throw new Error(`plan failed: ${JSON.stringify(res)}`)
  if (!('select' in res)) throw new Error(`not a crud plan: ${res.action}`)
  return res
}
const cols = (items: { outputName: string; type: string }[]) =>
  items.map((s) => [s.outputName, s.type])

describe('postgrest-planner', () => {
  it('reports abi and upstream tag', () => {
    const info = planner.info()
    expect(info.ok).toBe(true)
    expect(info.abi).toBe(2)
    expect(info.postgrest).toMatchObject({ version: '16.8', tag: 'v16.8' })
  })

  it('loads a schema cache and lists schemas', () => {
    const res = planner.load({
      config: parseConfigDump(readFileSync(join(fixtures, 'dump-config.txt'), 'utf8')),
      schema: readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'),
    }) as LoadSuccess
    expect(res.ok).toBe(true)
    expect(res.handle).toEqual(expect.any(Number))
    expect(res.schemas).toEqual(['public', 'personal', 'graphql_public'])
    planner.freeCache(res.handle)
  })

  it('plans a one-to-many embed', () => {
    const p = ok(
      planner.plan(handle, {
        method: 'GET',
        url: '/users?select=username,status,messages(id,message)',
      })
    )
    expect(p.action).toBe('read')
    expect(p.txMode).toBe('read')
    expect(p.target).toEqual({ name: 'users', schema: 'public' })
    expect(cols(p.select)).toEqual([
      ['username', 'text'],
      ['status', 'public.user_status'],
    ])
    const [e] = p.embeds as EmbedPlan[]
    expect(p.embeds).toHaveLength(1)
    expect(e).toMatchObject({ name: 'messages', jsonMode: 'array', toOne: false })
    expect(e.relationship).toMatchObject({ kind: 'o2m', constraint: 'messages_username_fkey' })
    expect(cols(e.select)).toEqual([
      ['id', 'bigint'],
      ['message', 'text'],
    ])
  })

  it('returns PGRST200 with a hint for an unknown embed', () => {
    const res = planner.plan(handle, { method: 'GET', url: '/users?select=username,message(id)' })
    expect(res).toMatchObject({
      ok: false,
      status: 400,
      error: {
        code: 'PGRST200',
        hint: "Perhaps you meant 'messages' instead of 'message'.",
      },
    })
  })

  it('plans an aliased many-to-one embed by fk hint', () => {
    const p = ok(
      planner.plan(handle, {
        method: 'GET',
        url: '/messages?select=id,user:users!messages_username_fkey(username)',
      })
    )
    expect(cols(p.select)).toEqual([['id', 'bigint']])
    expect(p.embeds[0]).toMatchObject({
      alias: 'user',
      outputName: 'user',
      name: 'users',
      hint: 'messages_username_fkey',
      jsonMode: 'object',
      toOne: true,
    })
    expect(p.embeds[0].relationship).toMatchObject({ kind: 'm2o' })
  })

  it('plans an aggregate embed count', () => {
    const p = ok(
      planner.plan(handle, { method: 'GET', url: '/users?select=username,messages(count)' })
    )
    expect(p.embeds[0].name).toBe('messages')
    expect(cols(p.embeds[0].select)).toEqual([['count', '']])
  })

  it('plans an insert with return=representation', () => {
    const req: PlanRequest = {
      method: 'POST',
      url: '/messages?select=id',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ message: 'hi', username: 'supabot', channel_id: 1 }),
    }
    const p = ok(planner.plan(handle, req))
    expect(p.action).toBe('insert')
    expect(p.txMode).toBe('write')
    expect(p.mutation).toMatchObject({
      kind: 'insert',
      columns: ['channel_id', 'message', 'username'],
      returning: ['id'],
    })
    expect(cols(p.select)).toEqual([['id', 'bigint']])
  })

  it('plans an rpc call', () => {
    const p = ok(
      planner.plan(handle, {
        method: 'POST',
        url: '/rpc/get_status',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name_param: 'supabot' }),
      })
    )
    expect(p.action).toBe('rpc')
    expect(p.txMode).toBe('read')
    expect(p.payloadKeys).toEqual(['name_param'])
    expect(p.routine).toMatchObject({
      name: 'get_status',
      volatility: 'Immutable',
      params: [{ name: 'name_param', required: true, type: 'text' }],
    })
  })

  it('selects the schema from Accept-Profile', () => {
    const p = ok(
      planner.plan(handle, {
        method: 'GET',
        url: '/user_notes?select=*',
        headers: { 'Accept-Profile': 'personal' },
      })
    )
    expect(p.target).toEqual({ name: 'user_notes', schema: 'personal' })
  })

  it('returns an invalid request as an ok:false value', () => {
    const res = planner.plan(handle, { method: 'GET', url: '/nope?select=*' })
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({ error: { code: 'PGRST205', hint: null } }) // 16.7 dropped the fuzzy 'Perhaps you meant' hint
  })

  it('answers PLANNER_BAD_HANDLE for a handle that is not an Int32, and releases nothing for it', () => {
    // the registry of the wasm converts a handle to an Int32 (`h + 2 ** 32` and `h + 0.5` reach the entry `h`), a set
    // of numbers does not: such a handle is refused before either sees it
    const h = loaded(
      planner.load({
        ...baseInput(),
        config: { ...baseInput().config, 'db-extra-search-path': 'public,pg_catalog' },
        supplementary: supplementaryText(),
      })
    ).handle
    const request: PlanRequest = {
      method: 'GET',
      url: '/recent_messages?select=id,users(username)',
    }
    const reason = (res: PlanResult) => ok(res).shape!.embeds[0].reason
    try {
      for (const bad of [h + 0.5, h + 2 ** 32, h - 2 ** 32, Number.NaN, Infinity]) {
        expect(planner.plan(bad, request)).toMatchObject({
          ok: false,
          error: { code: 'PLANNER_BAD_HANDLE' },
        })
        planner.freeCache(bad)
      }
      // the handle itself is still loaded, and still withdrawn
      expect(reason(planner.plan(h, request))).toBe('view-origin')
    } finally {
      planner.freeCache(h)
    }
    expect(planner.plan(h, request)).toMatchObject({ error: { code: 'PLANNER_BAD_HANDLE' } })
  })

  describe('supplementary catalog', () => {
    it('reports a missing catalog as degraded', () => {
      const res = loaded(planner.load(baseInput()))
      expect(res).toMatchObject({ degraded: ['no-supplementary-catalog'], columnOrderKnown: false })
      planner.freeCache(res.handle)
    })

    it('accepts the catalog as a string or an object and reports a known column order', () => {
      const asString = loaded(planner.load({ ...baseInput(), supplementary: supplementaryText() }))
      const asObject = loaded(
        planner.load({ ...baseInput(), supplementary: JSON.parse(supplementaryText()) })
      )
      for (const res of [asString, asObject]) {
        expect(res).toMatchObject({ degraded: [], columnOrderKnown: true })
        planner.freeCache(res.handle)
      }
    })

    describe('a partial catalog loads the same as an object and as a JSON document', () => {
      const partials: [string, Record<string, unknown>][] = [
        ['only its format', { format: 1 }],
        [
          'relations only (the column order, no foreign keys)',
          { format: 1, relations: JSON.parse(supplementaryText()).relations },
        ],
        ['foreign keys only', { format: 1, foreignKeys: [] }],
      ]
      it.each(partials)('%s', (_, document) => {
        const results = [document, JSON.stringify(document)].map((supplementary) => {
          const res = loaded(
            planner.load({ ...baseInput(), supplementary: supplementary as never })
          )
          planner.freeCache(res.handle)
          return [res.degraded, res.columnOrderKnown]
        })
        expect(results[0]).toEqual(results[1])
      })

      it('keeps the column order the relations carry, whichever way the document comes', () => {
        const relations = JSON.parse(supplementaryText()).relations
        for (const supplementary of [
          { format: 1, relations },
          JSON.stringify({ format: 1, relations }),
        ]) {
          const res = loaded(
            planner.load({ ...baseInput(), supplementary: supplementary as never })
          )
          expect(res.columnOrderKnown).toBe(true)
          planner.freeCache(res.handle)
        }
      })

      it('still refuses a document that is not a JSON object, as before', () => {
        for (const supplementary of ['[1]', 'null', '{"format":', '']) {
          expect(planner.load({ ...baseInput(), supplementary })).toMatchObject({
            ok: false,
            error: { code: 'PLANNER_BAD_SUPPLEMENTARY' },
          })
        }
      })
    })

    it('flags the relations the catalog does not list', () => {
      const partial = JSON.parse(supplementaryText())
      partial.relations = partial.relations.filter(
        (r: { schema: string; name: string }) => !(r.schema === 'public' && r.name === 'messages')
      )
      const res = loaded(planner.load({ ...baseInput(), supplementary: partial }))
      expect(res.columnOrderKnown).toBe(false)
      expect(res.degraded).toEqual(['column-order:public.messages'])
      planner.freeCache(res.handle)
    })

    it('ignores keys it does not know, at any level', () => {
      const extended = JSON.parse(supplementaryText())
      extended.viewDefinitions = [{ schema: 'public', name: 'active_users', sql: 'select 1' }]
      extended.relations[0].comment = 'ignored'
      extended.relations[0].columns[0].jsonSchema = { type: 'integer' }
      const res = loaded(planner.load({ ...baseInput(), supplementary: extended }))
      expect(res).toMatchObject({ degraded: [], columnOrderKnown: true })
      planner.freeCache(res.handle)
    })

    it('fails the load on a document it cannot trust', () => {
      expect(planner.load({ ...baseInput(), supplementary: '{"format":2}' })).toMatchObject({
        ok: false,
        error: { code: 'PLANNER_BAD_SUPPLEMENTARY' },
      })
      expect(planner.load({ ...baseInput(), supplementary: 'not json' })).toMatchObject({
        ok: false,
        error: { code: 'PLANNER_BAD_SUPPLEMENTARY' },
      })
    })
  })

  describe('result shape of the root relation', () => {
    const plan = (h: number, url: string, extra: Partial<PlanRequest> = {}) =>
      ok(planner.plan(h, { method: 'GET', url, ...extra }))
    const fieldsOf = (p: PlanSuccess): ShapeField[] => {
      if (!p.shape) throw new Error(`no shape: ${JSON.stringify(p)}`)
      return p.shape.fields
    }
    const summary = (fields: ShapeField[]) =>
      fields.map((f) => [f.name, f.pgType, f.nullable, f.provenance.kind])

    it('reads an empty select as *', () => {
      const star = plan(catalog, '/users?select=*')
      const empty = plan(catalog, '/users?select=')
      expect(summary(fieldsOf(empty))).toEqual(summary(fieldsOf(star)))
      expect(summary(fieldsOf(empty))).toHaveLength(5)
      // an embed next to nothing is not an empty select
      expect(fieldsOf(plan(catalog, '/users?select=messages(id)'))).toEqual([])
      // without the order of the columns it degrades as * does
      expect(plan(handle, '/users?select=').degraded).toEqual(
        plan(handle, '/users?select=*').degraded
      )
    })

    it('expands * in attnum order, with the source of every column', () => {
      const p = plan(catalog, '/users?select=*')
      expect(p).toMatchObject({ form: 'rowset', degraded: [] })
      expect(p.shape?.relation).toEqual({ schema: 'public', name: 'users' })
      expect(summary(fieldsOf(p))).toEqual([
        ['username', 'text', false, 'plain'],
        ['data', 'jsonb', true, 'plain'],
        ['age_range', 'int4range', true, 'plain'],
        ['status', 'public.user_status', true, 'plain'],
        ['catchphrase', 'tsvector', true, 'plain'],
      ])
      expect(fieldsOf(p)[0].provenance).toEqual({
        kind: 'plain',
        source: { schema: 'public', relation: 'users', column: 'username' },
      })
    })

    it('keeps attnum order when upstream expands * next to an aggregate', () => {
      const p = plan(catalog, '/users?select=*,count()')
      expect(p.degraded).toEqual([])
      expect(fieldsOf(p).map((f) => f.name)).toEqual([
        'username',
        'data',
        'age_range',
        'status',
        'catchphrase',
        'count',
      ])
    })

    it('uses the select order, aliases and the schema of Accept-Profile', () => {
      const p = plan(catalog, '/users?select=status,who:username', {
        headers: { 'Accept-Profile': 'personal' },
      })
      expect(p.shape?.relation).toEqual({ schema: 'personal', name: 'users' })
      expect(summary(fieldsOf(p))).toEqual([
        ['status', 'public.user_status', true, 'plain'],
        ['who', 'text', false, 'plain'],
      ])
      expect(fieldsOf(p)[1].provenance).toMatchObject({
        kind: 'plain',
        source: { schema: 'personal', relation: 'users', column: 'username' },
      })
    })

    it('names and types aggregates: count is a non-null int8, the others are nullable', () => {
      const p = plan(
        catalog,
        '/inference_cases?select=count(),n:count(),price.sum(),quantity.sum(),price.avg(),quantity.avg(),price.min(),quantity.max(),total:id.sum()'
      )
      expect(summary(fieldsOf(p))).toEqual([
        ['count', 'int8', false, 'aggregate'],
        ['n', 'int8', false, 'aggregate'],
        ['sum', 'numeric', true, 'aggregate'],
        ['sum', 'int8', true, 'aggregate'],
        ['avg', 'numeric', true, 'aggregate'],
        ['avg', 'numeric', true, 'aggregate'],
        ['min', 'numeric', true, 'aggregate'],
        ['max', 'int4', true, 'aggregate'],
        ['total', 'numeric', true, 'aggregate'],
      ])
      expect(fieldsOf(p)[2].provenance).toMatchObject({ kind: 'aggregate', function: 'sum' })
      expect(plan(catalog, '/messages?select=id.count()').shape?.fields[0]).toMatchObject({
        name: 'count',
        pgType: 'int8',
        nullable: false,
      })
    })

    it('names JSON paths after the last key and makes them nullable', () => {
      const p = plan(catalog, '/events?select=data->a,data->>b,data->c->>d,data->>0,id::text')
      expect(summary(fieldsOf(p))).toEqual([
        ['a', 'jsonb', true, 'jsonPath'],
        ['b', 'text', true, 'jsonPath'],
        ['d', 'text', true, 'jsonPath'],
        ['data', 'text', true, 'jsonPath'],
        ['id', 'text', false, 'cast'],
      ])
      expect(fieldsOf(p)[2].provenance).toEqual({
        kind: 'jsonPath',
        of: {
          kind: 'plain',
          source: { schema: 'public', relation: 'events', column: 'data' },
        },
        path: [
          { op: '->', key: 'c' },
          { op: '->>', key: 'd' },
        ],
      })
      expect(fieldsOf(p)[3].provenance).toMatchObject({ path: [{ op: '->>', index: 0 }] })
    })

    it('types casts with the normalised target and keeps the nullability of the source', () => {
      const p = plan(
        catalog,
        '/inference_cases?select=id::text,note::varchar,price::float,sequence_id::int,count()::float'
      )
      expect(summary(fieldsOf(p))).toEqual([
        ['id', 'text', false, 'cast'],
        ['note', 'varchar', true, 'cast'],
        ['price', 'float8', false, 'cast'],
        ['sequence_id', 'int4', false, 'cast'],
        ['count', 'float8', false, 'cast'],
      ])
      expect(fieldsOf(p)[1].provenance).toMatchObject({
        kind: 'cast',
        to: 'varchar',
        of: { kind: 'plain' },
      })
    })

    it('keeps non-null through a cast to text and a cast the allowlist covers, not into a user type', () => {
      // the cast to a domain, enum, composite or extension type can return NULL; the output function of any
      // type to text cannot (the allowlist is in castKeepsNonNull)
      const p = plan(
        catalog,
        '/inference_cases?select=a:status::text,b:id::user_status,c:id::text,d:tags::text,e:count()::text,f:shipping_address::text'
      )
      expect(summary(fieldsOf(p))).toEqual([
        ['a', 'text', false, 'cast'],
        ['b', 'public.user_status', true, 'cast'],
        ['c', 'text', false, 'cast'],
        ['d', 'text', false, 'cast'],
        ['e', 'text', false, 'cast'],
        ['f', 'text', true, 'cast'], // the column is nullable
      ])
    })

    it('reports array, composite and enum columns by their normalised type', () => {
      const p = plan(catalog, '/inference_cases?select=tags,scores,shipping_address,status')
      expect(summary(fieldsOf(p)).map(([, type]) => type)).toEqual([
        'text[]',
        'int4[]',
        'public.address',
        'public.user_status',
      ])
    })

    it('resolves a computed field through the catalog', () => {
      const p = plan(catalog, '/messages?select=id,blurb_message')
      expect(p.degraded).toEqual([])
      expect(fieldsOf(p)[1]).toEqual({
        name: 'blurb_message',
        pgType: 'varchar',
        nullable: true,
        provenance: {
          kind: 'computed',
          function: { schema: 'public', name: 'blurb_message' },
          relation: { schema: 'public', name: 'messages' },
        },
      })
      const personal = plan(catalog, '/users?select=username_label', {
        headers: { 'Accept-Profile': 'personal' },
      })
      expect(fieldsOf(personal)[0]).toMatchObject({ pgType: 'text', nullable: true })
      expect(fieldsOf(personal)[0].provenance).toMatchObject({
        kind: 'computed',
        function: { schema: 'personal', name: 'username_label' },
      })
    })

    it('reads a bare count as count(): the Postgres row-attribute spelling of the aggregate', () => {
      const embedded = plan(catalog, '/users?select=username,messages(count)').shape?.embeds[0]
      expect(embedded?.shape.fields).toEqual([
        {
          name: 'count',
          pgType: 'int8',
          nullable: false,
          provenance: { kind: 'aggregate', function: 'count', of: null },
        },
      ])
      const nested = plan(catalog, '/users?select=username,messages(channels(count))').shape
        ?.embeds[0].shape.embeds[0]
      expect(nested?.cardinality).toBe('one')
      expect(nested?.shape.fields[0]).toMatchObject({
        name: 'count',
        pgType: 'int8',
        nullable: false,
      })
      expect(summary(fieldsOf(plan(catalog, '/messages?select=count,n:count::text')))).toEqual([
        ['count', 'int8', false, 'aggregate'],
        ['n', 'text', false, 'cast'],
      ])
      // only that name has the spelling: any other aggregate, or an unknown name, stays unresolved
      for (const url of [
        '/users?select=username,messages(sum)',
        '/users?select=username,messages(foo)',
        '/messages?select=sum',
      ]) {
        const p = plan(catalog, url)
        const field = p.shape?.embeds[0]?.shape.fields[0] ?? p.shape?.fields[0]
        expect(field?.provenance).toMatchObject({ kind: 'unresolved' })
      }
      // a path is not the legacy spelling: it reads a column that is not there
      expect(fieldsOf(plan(catalog, '/events?select=count->>a'))[0].provenance).toMatchObject({
        kind: 'jsonPath',
        of: { kind: 'unresolved' },
      })
    })

    describe('expression typing', () => {
      /** The fixture plus domain and json columns on inference_cases and a json attribute on public.address. */
      let typed: number
      const column = (name: string, nominal: string, type: string) => ({
        colDefault: null,
        colDescription: null,
        colEnum: [],
        colMaxLen: null,
        colName: name,
        colNominalType: nominal,
        colNullable: true,
        colType: type,
      })
      beforeAll(() => {
        const dump = JSON.parse(readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'))
        for (const [qi, table] of dump.dbTables) {
          if (qi.qiSchema !== 'public' || qi.qiName !== 'inference_cases') continue
          table.tableColumns.dom_int = column('dom_int', 'public.dom_int', 'integer')
          table.tableColumns.dom_num = column('dom_num', 'public.dom_num', 'numeric')
          table.tableColumns.dom_float = column('dom_float', 'public.dom_float', 'real')
          table.tableColumns.dom_json = column('dom_json', 'public.dom_json', 'json')
          table.tableColumns.json_col = column('json_col', 'json', 'json')
        }
        const supp = JSON.parse(supplementaryText())
        for (const c of supp.composites) {
          if (c.schema === 'public' && c.name === 'address') {
            c.attributes.push({ name: 'data', type: 'json', attnum: 3 })
          }
        }
        // The catalog describes the domains the columns above are typed with, as it does the real ones: a domain of
        // a covered schema that it does not list is open, so a function of the search path named like the aggregate
        // (the extension's min and max of citext) may take it.
        for (const [name, base] of [
          ['dom_int', 'integer'],
          ['dom_num', 'numeric'],
          ['dom_float', 'real'],
          ['dom_json', 'json'],
        ]) {
          supp.types.push({ base, kind: 'd', name, schema: 'public', element: null })
        }
        typed = loaded(
          planner.load({ ...baseInput(), schema: JSON.stringify(dump), supplementary: supp })
        ).handle
      })
      afterAll(() => planner.freeCache(typed))

      it('dispatches an aggregate over a domain on its base type', () => {
        const p = plan(
          typed,
          '/inference_cases?select=dom_int.sum(),a:dom_int.avg(),dom_int.min(),dom_int.max(),dom_num.sum(),dom_float.sum(),dom_float.avg()'
        )
        expect(summary(fieldsOf(p))).toEqual([
          ['sum', 'int8', true, 'aggregate'],
          ['a', 'numeric', true, 'aggregate'],
          ['min', 'int4', true, 'aggregate'],
          ['max', 'int4', true, 'aggregate'],
          ['sum', 'numeric', true, 'aggregate'],
          ['sum', 'float4', true, 'aggregate'],
          ['avg', 'float8', true, 'aggregate'],
        ])
      })

      it('types min and max as Postgres resolves them: coerced to the variant that exists, else unresolved', () => {
        const p = plan(
          catalog,
          '/aggregate_types?select=v.min(),a:v.max(),bp.min(),nm.min(),qc.max(),cd.min(),ip.max(),rc.min(),ts.max(),nu.min(),ar.max(),st.min()'
        )
        // varchar, name and "char" read as text, cidr as inet, the reg* types as oid; the others keep their type
        expect(summary(fieldsOf(p))).toEqual([
          ['min', 'text', true, 'aggregate'],
          ['a', 'text', true, 'aggregate'],
          ['min', 'bpchar', true, 'aggregate'],
          ['min', 'text', true, 'aggregate'],
          ['max', 'text', true, 'aggregate'],
          ['min', 'inet', true, 'aggregate'],
          ['max', 'inet', true, 'aggregate'],
          ['min', 'oid', true, 'aggregate'],
          ['max', 'timestamptz', true, 'aggregate'],
          ['min', 'numeric', true, 'aggregate'],
          ['max', 'int4[]', true, 'aggregate'],
          ['min', 'public.user_status', true, 'aggregate'],
        ])
        // no min or max exists for these (42883 in Postgres): unresolved, not the input type
        const none = plan(catalog, '/aggregate_types?select=u.min(),flag.max(),doc.min()')
        expect(summary(fieldsOf(none))).toEqual([
          ['min', null, true, 'unresolved'],
          ['max', null, true, 'unresolved'],
          ['min', null, true, 'unresolved'],
        ])
        expect(fieldsOf(none)[0].provenance).toMatchObject({
          kind: 'unresolved',
          reason: expect.stringContaining('uuid'),
        })
      })

      it('types sum and avg as pg_aggregate has them: widened per input, time as interval, else unresolved', () => {
        const p = plan(
          catalog,
          '/aggregate_types?select=a:ts::time.sum(),b:ts::time.avg(),c:nu.sum(),d:ar.avg(),e:v.sum(),f:ts.avg(),g:st.sum(),h:id.avg(),i:ts::text.sum()'
        )
        expect(summary(fieldsOf(p))).toEqual([
          ['a', 'interval', true, 'aggregate'],
          ['b', 'interval', true, 'aggregate'],
          ['c', 'numeric', true, 'aggregate'],
          ['d', null, true, 'unresolved'],
          ['e', null, true, 'unresolved'],
          ['f', null, true, 'unresolved'],
          ['g', null, true, 'unresolved'],
          ['h', 'numeric', true, 'aggregate'],
          ['i', null, true, 'unresolved'],
        ])
        expect(fieldsOf(p)[4].provenance).toMatchObject({
          kind: 'unresolved',
          reason: expect.stringContaining('varchar'),
        })
      })

      it('types an aggregate over a computed field of a domain on the base type of the domain', () => {
        // domain_items.qty is a column of the domain, which is how the catalog learns its base type
        const p = plan(catalog, '/domain_items?select=amount.sum(),a:amount.avg(),amount.min()')
        expect(summary(fieldsOf(p))).toEqual([
          ['sum', 'int8', true, 'aggregate'],
          ['a', 'numeric', true, 'aggregate'],
          ['min', 'int4', true, 'aggregate'],
        ])
        // without the aggregate the field is the domain
        expect(fieldsOf(plan(catalog, '/domain_items?select=amount'))[0]).toMatchObject({
          pgType: 'public.item_amount',
          baseType: 'int4',
        })
      })

      it('ignores a second cast when there is no aggregate', () => {
        // upstream parses it into aggCast, but pgFmtApplyAggregate Nothing drops it: the value stays text
        const [field] = fieldsOf(plan(catalog, '/inference_cases?select=id::text::int4'))
        expect(field).toMatchObject({ name: 'id', pgType: 'text', nullable: false })
        expect(field.provenance).toMatchObject({ kind: 'cast', to: 'text' })
        // with an aggregate the second cast applies
        expect(
          summary(fieldsOf(plan(catalog, '/inference_cases?select=id::text.count()::text')))
        ).toEqual([['count', 'text', false, 'cast']])
        expect(
          summary(fieldsOf(plan(catalog, '/inference_cases?select=price.sum()::int4')))
        ).toEqual([['sum', 'int4', true, 'cast']])
      })

      it('types a JSON path by the to_jsonb the plan applies, not by the column', () => {
        // json and jsonb columns are read as they are; every other type (a domain over json too) goes through to_jsonb
        const p = plan(
          typed,
          '/inference_cases?select=json_col->a,jb:optional_payload->a,dom_json->a,j:json_col->>a'
        )
        expect(summary(fieldsOf(p))).toEqual([
          ['a', 'json', true, 'jsonPath'],
          ['jb', 'jsonb', true, 'jsonPath'],
          ['a', 'jsonb', true, 'jsonPath'],
          ['j', 'text', true, 'jsonPath'],
        ])
        // the attributes of a standalone composite are not in dbTables: upstream applies to_jsonb to them
        const rpc = ok(
          planner.plan(typed, {
            method: 'POST',
            url: '/rpc/echo_address?select=data->x',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: { street: 's', city: 'c' } }),
          })
        )
        expect(summary(fieldsOf(rpc))).toEqual([['x', 'jsonb', true, 'jsonPath']])
      })

      it('leaves a cast to a type that does not exist unresolved, with a note, and keeps planning', () => {
        const p = plan(
          catalog,
          '/inference_cases?select=a:id::fakecolumntype,b:id::fakecolumntype.count()'
        )
        expect(summary(fieldsOf(p))).toEqual([
          ['a', null, true, 'unresolved'],
          ['b', 'int8', false, 'aggregate'],
        ])
        expect(p.degraded).toEqual(['cast-type:fakecolumntype'])
        expect(fieldsOf(p)[0].provenance).toMatchObject({
          kind: 'unresolved',
          reason: expect.stringContaining('fakecolumntype'),
        })
        expect(fieldsOf(p)[1].provenance).toMatchObject({ of: { kind: 'unresolved' } })
      })

      it('resolves a cast name like Postgres: aliases, pg_catalog, then the search path', () => {
        const p = plan(
          catalog,
          '/inference_cases?select=a:id::int,b:id::double%20precision,c:id::character%20varying,d:id::user_status,e:id::address,f:id::_int4'
        )
        expect(p.degraded).toEqual([])
        expect(fieldsOf(p).map((f) => f.pgType)).toEqual([
          'int4',
          'float8',
          'varchar',
          'public.user_status',
          'public.address',
          'int4[]',
        ])
        // the request schema comes first, then db-extra-search-path (public,extensions): personal has its own
        // user_status, which the catalog enumerates although no column of the request schema mentions it
        const personal = plan(catalog, '/users?select=s:username::user_status', {
          headers: { 'Accept-Profile': 'personal' },
        })
        expect(fieldsOf(personal)[0].pgType).toBe('personal.user_status')
      })
    })

    it('marks a field that is neither a column nor a computed field as unresolved', () => {
      const [field] = fieldsOf(plan(catalog, '/users?select=nope'))
      expect(field).toMatchObject({ name: 'nope', pgType: null, nullable: true })
      expect(field.provenance).toMatchObject({ kind: 'unresolved' })
    })

    it('degrades without the catalog: * is in dump order and computed fields are unknown', () => {
      const star = plan(handle, '/users?select=*')
      expect(star.degraded).toEqual(['column-order:public.users'])
      expect(
        fieldsOf(star)
          .map((f) => f.name)
          .sort()
      ).toEqual(['age_range', 'catchphrase', 'data', 'status', 'username'])
      // Upstream expands this one itself; the order is a guess all the same.
      expect(plan(handle, '/users?select=*,count()').degraded).toEqual([
        'column-order:public.users',
      ])

      const computed = plan(handle, '/messages?select=id,blurb_message')
      expect(computed.degraded).toEqual(['computed-field:public.messages.blurb_message'])
      expect(fieldsOf(computed)[1]).toMatchObject({ pgType: null, nullable: true })
      expect(fieldsOf(computed)[1].provenance).toMatchObject({ kind: 'unresolved' })

      // What does not depend on the catalog is exact and not degraded.
      expect(plan(handle, '/users?select=username,count()').degraded).toEqual([])
    })

    it('shapes the representation of a mutation', () => {
      const body = JSON.stringify({ message: 'hi', username: 'supabot', channel_id: 1 })
      const mutate = (url: string, prefer?: string) =>
        ok(
          planner.plan(catalog, {
            method: 'POST',
            url,
            headers: { 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
            body,
          })
        )

      const star = mutate('/messages', 'return=representation')
      expect(star).toMatchObject({ form: 'rowset', degraded: [] })
      expect(star.shape?.relation).toEqual({ schema: 'public', name: 'messages' })
      expect(summary(fieldsOf(star))).toEqual([
        ['id', 'int8', false, 'plain'],
        ['data', 'jsonb', true, 'plain'],
        ['message', 'text', true, 'plain'],
        ['username', 'text', false, 'plain'],
        ['channel_id', 'int8', false, 'plain'],
      ])

      const picked = mutate('/messages?select=id,msg:message', 'return=representation')
      expect(summary(fieldsOf(picked))).toEqual([
        ['id', 'int8', false, 'plain'],
        ['msg', 'text', true, 'plain'],
      ])
      expect(fieldsOf(picked)[1].provenance).toMatchObject({
        kind: 'plain',
        source: { schema: 'public', relation: 'messages', column: 'message' },
      })

      const noBody = mutate('/messages')
      expect(noBody).toMatchObject({ form: 'none', shape: null })

      const del = ok(
        planner.plan(catalog, {
          method: 'DELETE',
          url: '/users?username=eq.a&select=username',
          headers: { Prefer: 'return=representation' },
        })
      )
      expect(summary(fieldsOf(del))).toEqual([['username', 'text', false, 'plain']])
    })

    it('describes the empty select of a mutation as what RETURNING gives: the primary key, or 1', () => {
      // PostgREST adds the primary key to the RETURNING of a mutation (Plan.hs inferColsEmbedNeeds), in the order
      // of a Set of names, then reads the empty select as * of that: `DELETE /empty_select_pk?id=eq.2&select=`
      // answers [{"id":2}], the composite key (z, a) answers [{"a":"x","z":1}], a table without a key
      // `RETURNING 1` and answers [{"?column?":1}]
      const run = (method: 'POST' | 'PATCH' | 'DELETE', url: string) =>
        ok(
          planner.plan(catalog, {
            method,
            url,
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            ...(method === 'DELETE' ? {} : { body: JSON.stringify({}) }),
          })
        )
      for (const [method, url] of [
        ['POST', '/empty_select_pk?select='],
        ['PATCH', '/empty_select_pk?id=eq.1&select='],
        ['DELETE', '/empty_select_pk?id=eq.1&select='],
      ] as const) {
        const p = run(method, url)
        expect(p).toMatchObject({ form: 'rowset', degraded: [] })
        expect(summary(fieldsOf(p))).toEqual([['id', 'int8', false, 'plain']])
      }
      expect(summary(fieldsOf(run('DELETE', '/empty_select_cpk?z=eq.1&select=')))).toEqual([
        ['a', 'text', false, 'plain'],
        ['z', 'int4', false, 'plain'],
      ])
      for (const [method, url] of [
        ['POST', '/empty_select_nopk?select='],
        ['PATCH', '/empty_select_nopk?a=eq.1&select='],
        ['DELETE', '/empty_select_nopk?a=eq.1&select='],
      ] as const) {
        expect(summary(fieldsOf(run(method, url)))).toEqual([
          ['?column?', 'int4', false, 'constant'],
        ])
      }
      // a select that names a column keeps what it names; an embed next to nothing is not an empty select
      expect(summary(fieldsOf(run('DELETE', '/empty_select_pk?id=eq.1&select=name')))).toEqual([
        ['name', 'text', true, 'plain'],
      ])
      // without the representation there are no rows to describe
      expect(
        ok(planner.plan(catalog, { method: 'DELETE', url: '/empty_select_pk?id=eq.1&select=' }))
      ).toMatchObject({ form: 'none', shape: null })
    })
  })

  describe('result shape of embeds', () => {
    const plan = (h: number, url: string, extra: Partial<PlanRequest> = {}) =>
      ok(planner.plan(h, { method: 'GET', url, ...extra }))
    const embedsOf = (p: PlanSuccess): ShapeEmbed[] => {
      if (!p.shape) throw new Error(`no shape: ${JSON.stringify(p)}`)
      return p.shape.embeds
    }
    const only = (p: PlanSuccess): ShapeEmbed => {
      const embeds = embedsOf(p)
      expect(embeds).toHaveLength(1)
      return embeds[0]
    }
    /** [path, cardinality, nullable, reason, fkProven] */
    const verdict = (e: ShapeEmbed) => [
      e.path.join('.'),
      e.cardinality,
      e.nullable,
      e.reason,
      e.fkProven,
    ]
    const names = (fields: ShapeField[]) => fields.map((f) => [f.name, f.pgType, f.nullable])
    const mutate = (url: string, prefer = 'return=representation') =>
      ok(
        planner.plan(catalog, {
          method: 'POST',
          url,
          headers: { 'Content-Type': 'application/json', Prefer: prefer },
          body: JSON.stringify({ message: 'hi', username: 'supabot', channel_id: 1 }),
        })
      )

    it('shapes a to-many embed as an array: fields first, star in attnum order, nested embeds', () => {
      const p = plan(catalog, '/channels?select=id,messages(*,users(username))')
      expect(p.degraded).toEqual([])
      expect(p.shape?.fields.map((f) => f.name)).toEqual(['id'])
      const messages = only(p)
      expect(messages).toMatchObject({
        name: 'messages',
        alias: null,
        key: 'messages',
        spread: false,
        empty: false,
        path: ['messages'],
        outputs: [['messages']],
        join: 'left',
        cardinality: 'many',
        nullable: false,
        reason: 'array',
        fkProven: false,
        relationship: {
          kind: 'o2m',
          fkSide: 'target',
          constraint: 'messages_channel_id_fkey',
          columns: [{ from: 'id', to: 'channel_id' }],
        },
        target: { schema: 'public', name: 'messages', kind: 'table' },
      })
      expect(messages.shape.relation).toEqual({ schema: 'public', name: 'messages' })
      expect(names(messages.shape.fields)).toEqual([
        ['id', 'int8', false],
        ['data', 'jsonb', true],
        ['message', 'text', true],
        ['username', 'text', false],
        ['channel_id', 'int8', false],
      ])
      expect(messages.shape.fields[2].provenance).toEqual({
        kind: 'plain',
        source: { schema: 'public', relation: 'messages', column: 'message' },
      })
      expect(messages.shape.embeds.map((e) => e.path)).toEqual([['messages', 'users']])
      expect(messages.shape.embeds[0].outputs).toEqual([['messages', 'users']])
    })

    it('describes a many-to-many embed by its junction', () => {
      const e = only(plan(catalog, '/products?select=id,categories(name)'))
      expect(e).toMatchObject({
        cardinality: 'many',
        nullable: false,
        reason: 'array',
        relationship: {
          kind: 'm2m',
          fkSide: null,
          junction: {
            schema: 'public',
            name: 'product_categories',
            constraints: [
              'product_categories_product_id_fkey',
              'product_categories_category_id_fkey',
            ],
          },
        },
      })
    })

    it('makes a many-to-one non-null when the key is NOT NULL and validated', () => {
      const p = plan(catalog, '/messages?select=id,users(username),channels(slug)')
      expect(embedsOf(p).map(verdict)).toEqual([
        ['users', 'one', false, 'fk-proven', true],
        ['channels', 'one', false, 'fk-proven', true],
      ])
      expect(embedsOf(p)[0].relationship).toEqual({
        kind: 'm2o',
        fkSide: 'origin',
        constraint: 'messages_username_fkey',
        columns: [{ from: 'username', to: 'username' }],
        junction: null,
        function: null,
      })
      // the columns of the embed are nullable on their own account
      expect(names(embedsOf(p)[1].shape.fields)).toEqual([['slug', 'text', true]])
    })

    it('keeps a to-one nullable when a key column is nullable', () => {
      expect(verdict(only(plan(catalog, '/user_profiles?select=id,users(username)')))).toEqual([
        'users',
        'one',
        true,
        'nullable-fk-column',
        false,
      ])
      expect(verdict(only(plan(catalog, '/booking?select=id,hotel(name)')))).toEqual([
        'hotel',
        'one',
        true,
        'nullable-fk-column',
        false,
      ])
    })

    it('does not prove a key that is NOT VALID, or one the catalog does not describe', () => {
      const supp = JSON.parse(supplementaryText())
      const fk = supp.foreignKeys.find(
        (k: { constraint: string }) => k.constraint === 'messages_username_fkey'
      )
      fk.validated = false
      const notValid = loaded(planner.load({ ...baseInput(), supplementary: supp })).handle
      try {
        const p = plan(notValid, '/messages?select=id,users(username),channels(id)')
        expect(embedsOf(p).map(verdict)).toEqual([
          ['users', 'one', true, 'fk-not-validated', false],
          ['channels', 'one', false, 'fk-proven', true],
        ])
        expect(p.degraded).toEqual([])
      } finally {
        planner.freeCache(notValid)
      }

      const p = plan(handle, '/messages?select=id,users(username)')
      expect(verdict(only(p))).toEqual(['users', 'one', true, 'fk-unknown', false])
      expect(p.degraded).toContain('fk-validation:public.messages.messages_username_fkey')
    })

    describe('which keys prove an embed, whichever way the catalog reaches `load`', () => {
      type Key = { constraint: string; validated?: unknown; comparable?: unknown }
      const url = '/messages?select=id,users(username),channels(id)'
      const PROVEN = [
        ['users', 'one', false, 'fk-proven', true],
        ['channels', 'one', false, 'fk-proven', true],
      ]
      const UNPROVEN_USERS = [
        ['users', 'one', true, 'fk-not-validated', false],
        ['channels', 'one', false, 'fk-proven', true],
      ]
      /** The verdicts of `url` after `load` of the fixture with `change` applied to the key of `users`, by each route */
      const routes = (
        change: (key: Key) => void,
        config: Record<string, unknown> = baseInput().config,
        schema: string = baseInput().schema
      ): unknown[][][] =>
        ['object', 'json'].map((route) => {
          const supp = JSON.parse(supplementaryText())
          change(supp.foreignKeys.find((k: Key) => k.constraint === 'messages_username_fkey'))
          const h = loaded(
            planner.load({
              config,
              schema,
              supplementary: route === 'object' ? supp : JSON.stringify(supp),
            })
          ).handle
          try {
            return embedsOf(plan(h, url)).map(verdict)
          } finally {
            planner.freeCache(h)
          }
        })

      it('proves a validated key whose pair is compared by the equality of one type (`comparable`)', () => {
        expect(routes(() => undefined)).toEqual([PROVEN, PROVEN])
      })

      it('does not prove a key the catalog does not say is comparable, or says is not (a direct load of acquired output)', () => {
        // `comparable: false` is what acquisition says of a `text` key checked by `bpchar` equality (migration 94)
        expect(routes((k) => (k.comparable = false))).toEqual([UNPROVEN_USERS, UNPROVEN_USERS])
        // absent evidence proves nothing
        expect(routes((k) => delete k.comparable)).toEqual([UNPROVEN_USERS, UNPROVEN_USERS])
      })

      it('reads only a flag that is exactly `true`', () => {
        expect(routes((k) => (k.comparable = 'true'))).toEqual([UNPROVEN_USERS, UNPROVEN_USERS])
        expect(routes((k) => (k.validated = 'true'))).toEqual([UNPROVEN_USERS, UNPROVEN_USERS])
        expect(
          routes((k) => {
            k.validated = 'false'
            k.comparable = true
          })
        ).toEqual([UNPROVEN_USERS, UNPROVEN_USERS])
      })

      it.each([
        ['an unquoted name, last', 'public,extensions,pg_catalog'],
        ['a quoted name of another case, first', '"PG_Catalog",public,extensions'],
        ['a name among others, with blanks', 'public, pg_catalog ,extensions'],
      ])('proves no key when `db-extra-search-path` names `pg_catalog`: %s', (_, path) => {
        const config = { ...baseInput().config, 'db-extra-search-path': path }
        const none = [
          ['users', 'one', true, 'fk-not-validated', false],
          ['channels', 'one', true, 'fk-not-validated', false],
        ]
        expect(routes(() => undefined, config)).toEqual([none, none])
      })

      /** The fixture's schema dump with `settings` as the hoisted function settings of one routine of it. */
      const dumpWith = (...settings: [string, string][]): string => {
        const dump = JSON.parse(baseInput().schema)
        dump.dbRoutines[0][1][0].pdFuncSettings = settings
        return JSON.stringify(dump)
      }

      it.each([
        ['the setting alone', [['search_path', 's82_ops, public, pg_catalog']]],
        ['whatever its value', [['search_path', '""']]],
        ['another case of its name', [['Search_Path', 'public']]],
        [
          'among other settings',
          [
            ['statement_timeout', '1s'],
            ['search_path', 'public'],
          ],
        ],
      ])(
        'proves no key when a routine of the schema dump carries a hoisted `search_path`: %s',
        (_, settings) => {
          const none = [
            ['users', 'one', true, 'fk-not-validated', false],
            ['channels', 'one', true, 'fk-not-validated', false],
          ]
          const schema = dumpWith(...(settings as [string, string][]))
          expect(routes(() => undefined, undefined, schema)).toEqual([none, none])
        }
      )

      it.each([
        ['no setting', []],
        [
          'other settings',
          [
            ['statement_timeout', '1s'],
            ['work_mem', '4MB'],
          ],
        ],
        ['a value that names the setting', [['plan_filter.statement_cost_limit', 'search_path']]],
      ])('keeps proving them when the dump hoists %s', (_, settings) => {
        const schema = dumpWith(...(settings as [string, string][]))
        expect(routes(() => undefined, undefined, schema)).toEqual([PROVEN, PROVEN])
      })

      it('reads the hoisting of a catalog from its schema dump alone, not from `db-hoisted-tx-settings`', () => {
        for (const settings of ['search_path', ' ', '^search_path=.*pg_catalog$', 'search_.*']) {
          const config = { ...baseInput().config, 'db-hoisted-tx-settings': settings }
          expect(routes(() => undefined, config)).toEqual([PROVEN, PROVEN])
          const res = loaded(planner.load({ ...baseInput(), config }))
          expect(res.ignoredConfigKeys).toContain('db-hoisted-tx-settings')
          planner.freeCache(res.handle)
        }
      })

      it('keeps proving them when `pg_catalog` is only part of another name', () => {
        const config = { ...baseInput().config, 'db-extra-search-path': 'public,my_pg_catalog' }
        expect(routes(() => undefined, config)).toEqual([PROVEN, PROVEN])
      })
    })

    it('does not prove a key of a table with children by ordinary inheritance, in a read or a write', () => {
      const supp = JSON.parse(supplementaryText())
      supp.inheritanceParents = [{ schema: 'public', name: 'messages' }]
      const inherited = loaded(planner.load({ ...baseInput(), supplementary: supp })).handle
      try {
        // a foreign key is not inherited: a child row that a scan of messages returns can reference no user
        const read = plan(inherited, '/messages?select=id,users(username),channels(id)')
        expect(embedsOf(read).map(verdict)).toEqual([
          ['users', 'one', true, 'inherited-source', false],
          ['channels', 'one', true, 'inherited-source', false],
        ])
        const write = ok(
          planner.plan(inherited, {
            method: 'POST',
            url: '/messages?select=id,users(username)',
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify({ message: 'a' }),
          })
        )
        // the statement writes the children through their parent too (an update can change the key a child row joins
        // by, which the physical scan of the other relation still reads under the old one): `write` outranks the key
        expect(verdict(only(write))).toEqual(['users', 'one', true, 'write', false])
        // the key of another table is untouched
        expect(verdict(only(plan(inherited, '/channel_details?select=id,channels(slug)')))).toEqual(
          ['channels', 'one', false, 'fk-proven', true]
        )
      } finally {
        planner.freeCache(inherited)
      }
    })

    it('makes the inverse side of a one-to-one nullable and the owning side non-null', () => {
      const inverse = only(plan(catalog, '/channels?select=id,channel_details(details)'))
      expect(verdict(inverse)).toEqual(['channel_details', 'one', true, 'inverse-o2o', false])
      expect(inverse.relationship).toMatchObject({ kind: 'o2o', fkSide: 'target' })

      const owning = only(plan(catalog, '/channel_details?select=id,channels(slug)'))
      expect(verdict(owning)).toEqual(['channels', 'one', false, 'fk-proven', true])
      expect(owning.relationship).toMatchObject({ kind: 'o2o', fkSide: 'origin' })
    })

    it('makes a view target nullable', () => {
      const toOne = only(plan(catalog, '/messages?select=id,active_users(username)'))
      expect(toOne.target).toEqual({ schema: 'public', name: 'active_users', kind: 'view' })
      expect(verdict(toOne)).toEqual(['active_users', 'one', true, 'view-target', false])

      const toMany = only(plan(catalog, '/users?select=username,recent_messages(id)'))
      expect(toMany.target.kind).toBe('view')
      expect(verdict(toMany)).toEqual(['recent_messages', 'many', false, 'array', false])
    })

    it('does not prove a row from a view origin, and resolves a computed relationship by its table', () => {
      // the catalog has no NOT NULL for the columns of a view: the key is never proven here
      expect(only(plan(catalog, '/recent_messages?select=id,users(username)')).fkProven).toBe(false)
      // without the catalog the planner cannot tell a view from a materialized view
      expect(verdict(only(plan(handle, '/recent_messages?select=id,users(username)')))).toEqual([
        'users',
        'one',
        true,
        'view-origin',
        false,
      ])

      const toOne = only(plan(catalog, '/users?select=username,get_user_profile(*)'))
      expect(toOne.target).toEqual({ schema: 'public', name: 'user_profiles', kind: 'function' })
      expect(toOne.relationship).toMatchObject({
        kind: 'computed',
        function: { schema: 'public', name: 'get_user_profile' },
      })
      // the function returns ONE composite: a row always comes back, of NULLs when nothing matches
      expect(verdict(toOne)).toEqual(['get_user_profile', 'one', false, 'single-composite', false])
      // the fields are those of the table the function returns, read as function rows
      expect(toOne.shape.relation).toEqual({ schema: 'public', name: 'user_profiles' })
      expect(names(toOne.shape.fields)).toEqual([
        ['id', 'int8', true],
        ['username', 'text', true],
      ])
      expect(toOne.shape.fields.every((f) => f.reason === 'function-rows')).toBe(true)

      const toMany = only(plan(catalog, '/channels?select=id,get_messages(id)'))
      expect(verdict(toMany)).toEqual(['get_messages', 'many', false, 'array', false])
    })

    describe('the embeds of a view origin', () => {
      const withKind = (kind: string) => {
        const supp = JSON.parse(supplementaryText())
        supp.relations.find((r: { name: string }) => r.name === 'recent_messages').kind = kind
        return loaded(planner.load({ ...baseInput(), supplementary: supp })).handle
      }

      it('names the embed of a plain view to a table as one a printer can trace, and keeps its key', () => {
        const toOne = only(plan(catalog, '/recent_messages?select=id,users(username)'))
        expect(verdict(toOne)).toEqual(['users', 'one', true, 'view-origin-traceable', false])
        expect(toOne.relationship).toMatchObject({
          kind: 'm2o',
          fkSide: 'origin',
          constraint: 'messages_username_fkey',
          columns: [{ from: 'username', to: 'username' }],
        })
        expect(toOne.target).toEqual({ schema: 'public', name: 'users', kind: 'table' })
        expect(toOne.join).toBe('left')
      })

      it('lets a filter, an offset, a limit of 0 or a !inner child win over the view', () => {
        const reason = (url: string) => only(plan(catalog, url)).reason
        expect(reason('/recent_messages?select=id,users(username)&users.username=eq.x')).toBe(
          'filtered'
        )
        expect(reason('/recent_messages?select=id,users(username)&users.offset=1')).toBe('filtered')
        expect(reason('/recent_messages?select=id,users(username)&users.limit=0')).toBe('filtered')
        expect(reason('/recent_messages?select=id,users(username,messages!inner(id))')).toBe(
          'nested-inner'
        )
      })

      it('keeps !inner non-null, as for a table', () => {
        expect(
          verdict(only(plan(catalog, '/recent_messages?select=id,users!inner(username)')))
        ).toEqual(['users', 'one', false, 'inner-join', false])
      })

      it('keeps view-origin for a materialized view, and for a relation the catalog gives no kind', () => {
        for (const kind of ['m', '']) {
          const h = withKind(kind)
          try {
            expect(verdict(only(plan(h, '/recent_messages?select=id,users(username)')))).toEqual([
              'users',
              'one',
              true,
              'view-origin',
              false,
            ])
          } finally {
            planner.freeCache(h)
          }
        }
      })

      it('keeps view-origin for a view target', () => {
        const toOne = only(plan(catalog, '/recent_messages?select=id,active_users(username)'))
        expect(toOne.target.kind).toBe('view')
        expect(verdict(toOne)).toEqual(['active_users', 'one', true, 'view-origin', false])
      })

      describe('when a request-side proof is withdrawn', () => {
        const hoistedDump = () => {
          const dump = JSON.parse(baseInput().schema)
          dump.dbRoutines[0][1][0].pdFuncSettings = [['search_path', 'public']]
          return JSON.stringify(dump)
        }
        const withdrawals: [string, Partial<LoadInput>][] = [
          [
            '`pg_catalog` in `db-extra-search-path`',
            { config: { ...baseInput().config, 'db-extra-search-path': 'public,pg_catalog' } },
          ],
          ['a hoisted `search_path` in the schema dump', { schema: hoistedDump() }],
        ]

        describe.each(withdrawals)('%s', (_, change) => {
          const withdrawn = (route: string): number => {
            const supp = JSON.parse(supplementaryText())
            return loaded(
              planner.load({
                ...baseInput(),
                ...change,
                supplementary: route === 'object' ? supp : JSON.stringify(supp),
              })
            ).handle
          }
          const reasons = (url: string) => {
            const out: string[][] = []
            for (const route of ['object', 'json']) {
              const h = withdrawn(route)
              try {
                const walk = (embeds: ShapeEmbed[]): string[] =>
                  embeds.flatMap((e) => [
                    `${e.path.join('.')}:${e.reason}`,
                    ...walk(e.shape.embeds),
                  ])
                out.push(walk(ok(planner.plan(h, { method: 'GET', url })).shape!.embeds))
              } finally {
                planner.freeCache(h)
              }
            }
            expect(out[0]).toEqual(out[1])
            return out[0]
          }

          it('is no longer traceable: the embed of a plain view keeps its key out of a printer', () => {
            expect(reasons('/recent_messages?select=id,users(username)')).toEqual([
              'users:view-origin',
            ])
            // a nested embed, under a view too
            expect(reasons('/channels?select=id,recent_messages(id,users(username))')).toEqual([
              'recent_messages:array',
              'recent_messages.users:view-origin',
            ])
          })

          it('keeps what a printer may never remove: a filter, a limit of 0, an offset, a !inner child', () => {
            expect(reasons('/recent_messages?select=id,users(username)&users.limit=0')).toEqual([
              'users:filtered',
            ])
            expect(reasons('/recent_messages?select=id,users(username)&users.offset=1')).toEqual([
              'users:filtered',
            ])
            expect(
              reasons('/recent_messages?select=id,users(username)&users.username=eq.x')
            ).toEqual(['users:filtered'])
            expect(
              reasons('/recent_messages?select=id,users(username,messages!inner(id))')
            ).toEqual(['users:nested-inner', 'users.messages:array'])
          })

          it('keeps filtered and nested-inner on a table embed whose key is no longer proven', () => {
            // the key itself: not validated for the request side, so only a declaration may restore it
            expect(reasons('/messages?select=id,users(username)')).toEqual([
              'users:fk-not-validated',
            ])
            // what no declaration may remove outranks the withdrawn key
            for (const filter of ['limit=0', 'offset=1', 'username=eq.supabot']) {
              expect(reasons(`/messages?select=id,users(username)&users.${filter}`)).toEqual([
                'users:filtered',
              ])
            }
            expect(
              reasons('/messages?select=id,channels(id,channel_details!inner(details))')
            ).toEqual(['channels:nested-inner', 'channels.channel_details:inner-join'])
          })

          it('keeps an `!inner` embed as it is', () => {
            expect(reasons('/recent_messages?select=id,users!inner(username)')).toEqual([
              'users:inner-join',
            ])
          })

          it('rewrites the embeds of a mutation plan too', () => {
            const h = withdrawn('object')
            try {
              const p = ok(
                planner.plan(h, {
                  method: 'POST',
                  url: '/channels?select=id,recent_messages(id,users(username))',
                  headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
                  body: JSON.stringify({ slug: 'general' }),
                })
              )
              expect(only(p).shape.embeds.map(verdict)).toEqual([
                ['recent_messages.users', 'one', true, 'view-origin', false],
              ])
            } finally {
              planner.freeCache(h)
            }
          })
        })
      })

      it('hands the view below an embed of a mutation plan to the printer: the statement reads it like a read', () => {
        const p = ok(
          planner.plan(catalog, {
            method: 'POST',
            url: '/channels?select=id,recent_messages(id,users(username))',
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify({ slug: 'general' }),
          })
        )
        const nested = only(p).shape.embeds
        expect(nested.map(verdict)).toEqual([
          ['recent_messages.users', 'one', true, 'view-origin-traceable', false],
        ])
      })

      it('keeps the embeds of a written view nullable: the statement writes what the view reads', () => {
        const p = ok(
          planner.plan(catalog, {
            method: 'POST',
            url: '/recent_messages?select=id,users(username)',
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify({ id: 1 }),
          })
        )
        expect(verdict(only(p))).toEqual(['users', 'one', true, 'write', false])
      })
    })

    it('makes a computed relationship to a single composite non-null, not a setof one, and every field nullable', () => {
      const single = only(plan(catalog, '/users?select=username,function_using_table_returns(*)'))
      expect(verdict(single)).toEqual([
        'function_using_table_returns',
        'one',
        false,
        'single-composite',
        false,
      ])
      expect(names(single.shape.fields)).toEqual([
        ['id', 'int8', true],
        ['username', 'text', true],
      ])
      // a filter on the embed can still drop its row (reason `filtered`, whatever the relationship), !inner is non-null
      expect(
        verdict(
          only(
            plan(
              catalog,
              '/users?select=username,function_using_table_returns(*)&function_using_table_returns.id=eq.1'
            )
          )
        )
      ).toEqual(['function_using_table_returns', 'one', true, 'filtered', false])
      expect(
        verdict(
          only(plan(catalog, '/users?select=username,function_using_table_returns!inner(*)'))
        )[3]
      ).toBe('inner-join')

      // a setof function (ROWS 1) has no row when nothing matches: still nullable, columns as declared
      const setof = only(plan(catalog, '/users?select=username,function_using_setof_rows_one(*)'))
      expect(verdict(setof)).toEqual([
        'function_using_setof_rows_one',
        'one',
        true,
        'computed',
        false,
      ])
      // its rows are the rows of a function as well: the NOT NULL of the table does not hold
      expect(names(setof.shape.fields)).toEqual([
        ['id', 'int8', true],
        ['username', 'text', true],
      ])
    })

    it('matches the argument of a computed relationship to the function, not to a function of the same name', () => {
      // computed_child(computed_parents) RETURNS SETOF ... ROWS 1 has an unnamed argument, which upstream keeps out
      // of its routines (it is no RPC) but keeps as a relationship; computed_child(n integer) is the only routine
      // of the name and returns a single composite
      const setof = only(plan(catalog, '/computed_parents?select=id,computed_child(id)'))
      expect(setof.relationship).toMatchObject({
        kind: 'computed',
        function: { schema: 'public', name: 'computed_child' },
      })
      expect(verdict(setof)).toEqual(['computed_child', 'one', true, 'computed', false])
      // no routine takes the table: the catalog says what the unnamed-argument function returns
      const single = only(plan(catalog, '/computed_parents?select=id,computed_only_child(id)'))
      expect(verdict(single)).toEqual([
        'computed_only_child',
        'one',
        false,
        'single-composite',
        false,
      ])
      // without a catalog nothing proves it
      expect(
        verdict(only(plan(handle, '/computed_parents?select=id,computed_only_child(id)')))
      ).toEqual(['computed_only_child', 'one', true, 'computed', false])
    })

    it('takes the function of a computed relationship from the overload with exactly the table as its argument', () => {
      // arity_child(arity_parents) RETURNS SETOF ... ROWS 1 has an unnamed argument, which upstream keeps out of its
      // routines but keeps as a relationship; arity_child(p arity_parents, n integer) takes two arguments, so it is
      // no relationship (pronargs = 1) and does not tell what the relationship returns
      const setof = only(plan(catalog, '/arity_parents?select=id,arity_child(id)'))
      expect(setof.relationship).toMatchObject({
        kind: 'computed',
        function: { schema: 'public', name: 'arity_child' },
      })
      expect(verdict(setof)).toEqual(['arity_child', 'one', true, 'computed', false])
    })

    it('reads the rows of a computed relationship as function rows, and so its first-level to-one embeds', () => {
      // a function can return rows its table refuses: NOT NULL columns and proven keys do not hold
      const toMany = only(
        plan(
          catalog,
          '/channels?select=id,get_messages(id,message,users(username,messages(id)),channels!inner(slug))'
        )
      )
      expect(verdict(toMany)).toEqual(['get_messages', 'many', false, 'array', false])
      expect(toMany.shape.fields.map((f) => [f.name, f.nullable, f.reason])).toEqual([
        ['id', true, 'function-rows'],
        ['message', true, 'function-rows'],
      ])
      const [users, channels] = toMany.shape.embeds
      // the join keeps what proves the row, for a printer that can trace the function
      expect(users).toMatchObject({
        key: 'users',
        nullable: true,
        reason: 'function-rows',
        fkProven: true,
      })
      // the usual rules from the second level down, and a missing !inner row drops the row
      expect(users.shape.fields.map((f) => [f.name, f.nullable, f.reason])).toEqual([
        ['username', false, undefined],
      ])
      expect(users.shape.embeds[0]).toMatchObject({ nullable: false, reason: 'array' })
      expect(channels).toMatchObject({ nullable: false, reason: 'inner-join' })

      // a to-one setof function (ROWS 1) too
      const setof = only(plan(catalog, '/users?select=username,function_using_setof_rows_one(*)'))
      expect(verdict(setof)).toEqual([
        'function_using_setof_rows_one',
        'one',
        true,
        'computed',
        false,
      ])
      expect(setof.shape.fields.map((f) => [f.name, f.nullable, f.reason])).toEqual([
        ['id', true, 'function-rows'],
        ['username', true, 'function-rows'],
      ])
    })

    it('keeps a filter or a !inner child above the function rows of an embed: the row it drops is not the key', () => {
      // a first-level to-one embed of function rows is `function-rows`, which a printer that traces the function
      // restores when the key proves it: it must not be so when the embed's own row can go away
      const embed = (url: string) => only(plan(catalog, url)).shape.embeds[0]
      const computed = '/channels?select=id,get_messages(id,users(username))'
      expect(embed(computed)).toMatchObject({ reason: 'function-rows', fkProven: true })
      for (const filter of ['users.username=eq.supabot', 'users.limit=0', 'users.offset=1']) {
        expect(embed(`${computed}&get_messages.${filter}`)).toMatchObject({
          key: 'users',
          nullable: true,
          reason: 'filtered',
          fkProven: true,
        })
      }
      expect(
        embed('/channels?select=id,get_messages(id,users(username,messages!inner(id)))')
      ).toMatchObject({ key: 'users', nullable: true, reason: 'nested-inner', fkProven: true })
    })

    it('makes !inner non-null, and a filter, offset or limit of 0 on a left join nullable', () => {
      const inner = only(plan(catalog, '/booking?select=id,hotel!inner(name)'))
      expect(inner.join).toBe('inner')
      expect(verdict(inner)).toEqual(['hotel', 'one', false, 'inner-join', false])

      const url = (q: string) => `/messages?select=id,users${q}(username)`
      expect(verdict(only(plan(catalog, url('') + '&users.username=eq.supabot')))).toEqual([
        'users',
        'one',
        true,
        'filtered',
        true,
      ])
      expect(verdict(only(plan(catalog, url('') + '&users.limit=0')))[3]).toBe('filtered')
      expect(verdict(only(plan(catalog, url('') + '&users.offset=1')))[3]).toBe('filtered')
      expect(verdict(only(plan(catalog, url('!inner') + '&users.username=eq.supabot')))).toEqual([
        'users',
        'one',
        false,
        'inner-join',
        true,
      ])
    })

    it('makes a parent drop-capable when a nested !inner can remove its row', () => {
      const p = plan(catalog, '/messages?select=id,channels(id,channel_details!inner(details))')
      const channels = only(p)
      expect(verdict(channels)).toEqual(['channels', 'one', true, 'nested-inner', true])
      expect(verdict(channels.shape.embeds[0])).toEqual([
        'channels.channel_details',
        'one',
        false,
        'inner-join',
        false,
      ])
      expect(channels.shape.embeds[0].outputs).toEqual([['channels', 'channel_details']])

      // an !inner parent drops the root row instead of being null
      const inner = only(
        plan(catalog, '/messages?select=id,channels!inner(id,channel_details!inner(details))')
      )
      expect(verdict(inner)).toEqual(['channels', 'one', false, 'inner-join', true])
    })

    describe('a row-removing filter below a chain of `!inner` joins', () => {
      // the filter is applied inside the lateral subquery of the `!inner` child, so a child with no row left drops the
      // row of the embed above it: no declaration may remove the null that makes (`filtered`), though the child itself
      // stays `inner-join`
      const reasonsOf = (url: string): string[] => {
        const walk = (embeds: ShapeEmbed[]): string[] =>
          embeds.flatMap((e) => [`${e.path.join('.')}:${e.reason}`, ...walk(e.shape.embeds)])
        return walk(plan(catalog, url).shape!.embeds)
      }
      const root = '/channel_details?select=id,channels(id,channel_details!inner(id))'

      it('makes the embed `filtered` when its `!inner` child is: a limit of 0, an offset, a filter', () => {
        expect(reasonsOf(root)).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
        ])
        for (const filter of ['limit=0', 'offset=1', 'id=eq.1']) {
          expect(reasonsOf(`${root}&channels.channel_details.${filter}`)).toEqual([
            'channels:filtered',
            'channels.channel_details:inner-join',
          ])
        }
        // a limit above 0 keeps every row of a child that has one
        expect(reasonsOf(`${root}&channels.channel_details.limit=1`)).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
        ])
      })

      it('reaches the embed through a chain of consecutive `!inner` descendants only', () => {
        const chain =
          '/channel_details?select=id,channels(id,channel_details!inner(id,channels!inner(id)))'
        expect(reasonsOf(chain)).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
          'channels.channel_details.channels:inner-join',
        ])
        // the filter at the bottom of the chain
        for (const filter of ['limit=0', 'offset=1', 'slug=eq.x']) {
          expect(reasonsOf(`${chain}&channels.channel_details.channels.${filter}`)).toEqual([
            'channels:filtered',
            'channels.channel_details:inner-join',
            'channels.channel_details.channels:inner-join',
          ])
        }
        // a left-joined descendant does not remove the row of what is above it: the chain stops there
        const left =
          '/channel_details?select=id,channels(id,channel_details!inner(id,channels(id)))'
        expect(reasonsOf(`${left}&channels.channel_details.channels.limit=0`)).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
          'channels.channel_details.channels:filtered',
        ])
        // the filter stops at the left join: the left-joined child is `filtered`, the embed above it is not
        const stopped =
          '/channel_details?select=id,channels(id,channel_details(id,channels!inner(id)))'
        expect(reasonsOf(`${stopped}&channels.channel_details.channels.limit=0`)).toEqual([
          'channels:fk-proven',
          'channels.channel_details:filtered',
          'channels.channel_details.channels:inner-join',
        ])
      })
    })

    it('gives an empty embed no key and no output', () => {
      const p = plan(catalog, '/messages?select=id,users()&users.username=eq.supabot')
      const e = only(p)
      expect(e).toMatchObject({
        name: 'users',
        key: null,
        empty: true,
        outputs: [],
        path: ['users'],
      })
      expect(e.shape.fields).toEqual([])
      expect(p.shape?.fields.map((f) => f.name)).toEqual(['id'])
    })

    it('merges a to-one spread into the parent: non-null when the join cannot miss', () => {
      const e = only(plan(catalog, '/messages?select=id,...users(username,status)'))
      expect(e).toMatchObject({
        spread: true,
        key: null,
        path: ['users'],
        outputs: [['username'], ['status']],
        cardinality: 'one',
        nullable: false,
        reason: 'fk-proven',
      })
      expect(names(e.shape.fields)).toEqual([
        ['username', 'text', false],
        ['status', 'public.user_status', true],
      ])
    })

    it('ors the nullability of a to-one spread into every merged field and nested embed', () => {
      const e = only(plan(catalog, '/booking?select=id,...hotel(id,name,b:booking(id))'))
      expect(e).toMatchObject({
        spread: true,
        nullable: true,
        reason: 'nullable-fk-column',
        outputs: [['id'], ['name'], ['b']],
      })
      expect(names(e.shape.fields)).toEqual([
        ['id', 'int8', true],
        ['name', 'text', true],
      ])
      expect(e.shape.embeds.map(verdict)).toEqual([
        ['hotel.b', 'many', true, 'spread-parent', false],
      ])

      const inverse = only(
        plan(catalog, '/channels?select=id,...channel_details(*,channels(slug))')
      )
      expect(names(inverse.shape.fields)).toEqual([
        ['id', 'int8', true],
        ['details', 'text', true],
      ])
      expect(verdict(inverse.shape.embeds[0])).toEqual([
        'channel_details.channels',
        'one',
        true,
        'spread-parent',
        true,
      ])
    })

    it('spreads a to-many embed as per-field arrays', () => {
      const e = only(plan(catalog, '/users?select=username,...messages(id,message)'))
      expect(e).toMatchObject({
        spread: true,
        key: null,
        cardinality: 'many',
        nullable: false,
        reason: 'array',
        outputs: [['id'], ['message']],
      })
      // the fields are the elements of the arrays
      expect(names(e.shape.fields)).toEqual([
        ['id', 'int8', false],
        ['message', 'text', true],
      ])

      expect(
        planner.plan(catalog, { method: 'GET', url: '/users?select=username,...messages(count())' })
      ).toMatchObject({ ok: false, error: { code: 'PGRST127' } })
    })

    it('puts hoisted spread aggregates back on the fields of the spread that wrote them', () => {
      const e = only(
        plan(
          catalog,
          '/messages?select=id,...channels(slug,...channel_details(d:details.max(),c:id.count()))'
        )
      )
      expect(e.outputs).toEqual([['slug'], ['d'], ['c']])
      expect(names(e.shape.fields)).toEqual([['slug', 'text', true]])
      const nested = e.shape.embeds[0]
      expect(nested.outputs).toEqual([['d'], ['c']])
      expect(names(nested.shape.fields)).toEqual([
        ['d', 'text', true],
        ['c', 'int8', false],
      ])
      expect(nested.shape.fields[0].provenance).toEqual({
        kind: 'aggregate',
        function: 'max',
        of: {
          kind: 'plain',
          source: { schema: 'public', relation: 'channel_details', column: 'details' },
        },
      })

      // a * is one entry of the spread, not one per column
      const star = only(
        plan(catalog, '/messages?select=*,...channels(*,...channel_details(d:details.max()))')
      )
      expect(names(star.shape.fields)).toEqual([
        ['id', 'int8', false],
        ['data', 'jsonb', true],
        ['slug', 'text', true],
      ])
      expect(names(star.shape.embeds[0].shape.fields)).toEqual([['d', 'text', true]])
    })

    it('proves a to-one of a mutation like a read: only !inner and the mutated relation differ', () => {
      const get = plan(catalog, '/messages?select=id,users(username),channels!inner(slug)')
      expect(embedsOf(get).map(verdict)).toEqual([
        ['users', 'one', false, 'fk-proven', true],
        ['channels', 'one', false, 'inner-join', true],
      ])
      // another relation than the mutated one is visible to the statement: its NOT NULL validated key holds
      const post = mutate('/messages?select=id,users(username,m:messages(id)),channels!inner(slug)')
      expect(post.form).toBe('rowset')
      expect(embedsOf(post).map(verdict)).toEqual([
        ['users', 'one', false, 'fk-proven', true],
        ['channels', 'one', false, 'inner-join', true],
      ])
      expect(embedsOf(post)[0].shape.embeds.map(verdict)).toEqual([
        ['users.m', 'many', false, 'array', false],
      ])
      expect(mutate('/messages?select=id,users(username)', 'return=minimal').shape).toBeNull()
    })

    it('keeps a to-one of the mutated relation nullable: the statement cannot see its own rows', () => {
      const selfPost = (select: string) =>
        ok(
          planner.plan(catalog, {
            method: 'POST',
            url: `/collections?select=${select}`,
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify({ id: 'c1', parent_id: 'c0' }),
          })
        )
      const select = 'id,parent:parent_id(id,grand:parent_id(id))'
      const read = plan(catalog, `/collections?select=${select}`)
      expect(embedsOf(read).map(verdict)).toEqual([
        ['parent', 'one', true, 'nullable-fk-column', false],
      ])
      expect(embedsOf(selfPost(select)).map(verdict)).toEqual([
        ['parent', 'one', true, 'write', false],
      ])
      expect(embedsOf(selfPost(select))[0].shape.embeds.map(verdict)).toEqual([
        ['parent.grand', 'one', true, 'write', false],
      ])
    })

    describe('an `!inner` descendant that reads the written relation', () => {
      // an embed of a mutation reads the physical tables under the snapshot of the statement, which cannot see the
      // row the statement writes: an `!inner` descendant (through consecutive `!inner` joins) that reads the written
      // relation finds no row for it, and its INNER JOIN drops the left-joined to-one embed above the chain
      const reasonsOf = (p: PlanSuccess): string[] => {
        const walk = (embeds: ShapeEmbed[]): string[] =>
          embeds.flatMap((e) => [`${e.path.join('.')}:${e.reason}`, ...walk(e.shape.embeds)])
        return walk(p.shape!.embeds)
      }
      const post = (relation: string, select: string, extra = '', body: object = { id: 3 }) =>
        ok(
          planner.plan(catalog, {
            method: 'POST',
            url: `/${relation}?select=${select}${extra}`,
            headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify(body),
          })
        )
      const read = (relation: string, select: string, extra = '') =>
        plan(catalog, `/${relation}?select=${select}${extra}`)
      const direct = 'id,channels(id,channel_details!inner(id))'

      it('makes the embed `write`: nullable, whatever else holds', () => {
        const p = post('channel_details', direct)
        expect(verdict(only(p))).toEqual(['channels', 'one', true, 'write', true])
        expect(reasonsOf(p)).toEqual(['channels:write', 'channels.channel_details:inner-join'])
        // it outranks `filtered`, as the guard for the written relation itself does. PostgREST skips the ranges of a
        // mutation (`addRanges`), so the removal is a filter of the embed: the equivalent read is `filtered`
        const filter = '&channels.channel_details.id=eq.1'
        expect(reasonsOf(post('channel_details', direct, filter))).toEqual([
          'channels:write',
          'channels.channel_details:inner-join',
        ])
        expect(reasonsOf(read('channel_details', direct, filter))).toEqual([
          'channels:filtered',
          'channels.channel_details:inner-join',
        ])
        // a limit of 0 is no removal in a mutation: not even `filtered`
        expect(
          reasonsOf(
            post(
              'channel_details',
              'id,channels(id,messages!inner(id))',
              '&channels.messages.limit=0'
            )
          )
        ).toEqual(['channels:nested-inner', 'channels.messages:array'])
        // a read has no statement snapshot: the same select is `nested-inner`
        expect(reasonsOf(read('channel_details', direct))).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
        ])
      })

      it('reaches the embed through a chain of consecutive `!inner` descendants', () => {
        // the written relation in the middle of the chain
        expect(
          reasonsOf(
            post('channel_details', 'id,channels(id,channel_details!inner(id,channels!inner(id)))')
          )
        ).toEqual([
          'channels:write',
          'channels.channel_details:inner-join',
          'channels.channel_details.channels:inner-join',
        ])
        // and at its bottom
        const bottom =
          'id,channels(id,channel_details!inner(id,channels!inner(id,messages!inner(id))))'
        expect(reasonsOf(post('messages', bottom))).toEqual([
          'channels:write',
          'channels.channel_details:inner-join',
          'channels.channel_details.channels:inner-join',
          'channels.channel_details.channels.messages:array',
        ])
        expect(reasonsOf(read('messages', bottom))).toEqual([
          'channels:nested-inner',
          'channels.channel_details:inner-join',
          'channels.channel_details.channels:inner-join',
          'channels.channel_details.channels.messages:array',
        ])
        // a left-joined descendant stops the chain: it does not remove the row of what is above it
        expect(
          reasonsOf(
            post(
              'channel_details',
              'id,channels(id,messages!inner(id,channels(id,channel_details!inner(id))))'
            )
          )
        ).toEqual([
          'channels:nested-inner',
          'channels.messages:array',
          'channels.messages.channels:write',
          'channels.messages.channels.channel_details:inner-join',
        ])
      })

      it('leaves an ordinary write whose `!inner` descendants read other relations `nested-inner`', () => {
        const select = 'id,channels(id,messages!inner(id))'
        expect(reasonsOf(post('channel_details', select))).toEqual([
          'channels:nested-inner',
          'channels.messages:array',
        ])
        expect(reasonsOf(read('channel_details', select))).toEqual([
          'channels:nested-inner',
          'channels.messages:array',
        ])
      })

      it('makes a computed relationship `write`: its body reads tables its declared relation does not name', () => {
        // a function can read any table, the written one included, whatever relation it returns: a statement cannot
        // tell what it finds, so no declaration may call the embed present
        expect(reasonsOf(post('computed_parents', 'id,computed_child(id)'))).toEqual([
          'computed_child:write',
        ])
        expect(reasonsOf(read('computed_parents', 'id,computed_child(id)'))).toEqual([
          'computed_child:computed',
        ])
        // a function that returns one composite always yields a row, whatever it reads
        expect(reasonsOf(post('computed_parents', 'id,computed_only_child(id)'))).toEqual([
          'computed_only_child:single-composite',
        ])
      })

      it('reaches the embed above a computed `!inner` descendant', () => {
        const select = 'id,users(username,function_using_setof_rows_one!inner(id))'
        expect(reasonsOf(post('messages', select))).toEqual([
          'users:write',
          'users.function_using_setof_rows_one:inner-join',
        ])
        expect(reasonsOf(read('messages', select))).toEqual([
          'users:nested-inner',
          'users.function_using_setof_rows_one:inner-join',
        ])
        // through a chain of consecutive `!inner` joins
        expect(
          reasonsOf(
            post(
              'messages',
              'id,users(username,messages!inner(id,users!inner(function_using_setof_rows_one!inner(id))))'
            )
          )[0]
        ).toBe('users:write')
        // a function that returns one composite finds a row whatever it reads
        expect(
          reasonsOf(
            post(
              'channel_details',
              'id,channels(id,messages!inner(id,function_returning_single_row!inner(id)))'
            )
          )
        ).not.toContain('channels:write')
      })

      it('hides the `!inner` descendants of a single composite: its row can be all NULL', () => {
        // a function that returns one composite finds a row whatever it reads, but one that cannot see what the
        // statement writes returns a composite of NULLs: a required descendant joined on its attributes finds nothing
        const leaf = 'id,function_returning_single_row(username)'
        expect(reasonsOf(post('messages', leaf))).toEqual([
          'function_returning_single_row:single-composite',
        ])
        const inner = 'id,function_returning_single_row(username,user_profiles!inner(username))'
        expect(reasonsOf(post('messages', inner))).toEqual([
          'function_returning_single_row:write',
          'function_returning_single_row.user_profiles:array',
        ])
        expect(reasonsOf(read('messages', inner))).toEqual([
          'function_returning_single_row:nested-inner',
          'function_returning_single_row.user_profiles:array',
        ])
        // inside a chain of consecutive `!inner` joins, the embed above the chain is hidden
        const chain =
          'id,channels(id,messages!inner(id,function_returning_single_row!inner(username,user_profiles!inner(username))))'
        expect(reasonsOf(post('channel_details', chain))[0]).toBe('channels:write')
        expect(reasonsOf(read('channel_details', chain))[0]).toBe('channels:nested-inner')
        // a single composite that is a leaf of that chain is still no hiding
        const leafChain =
          'id,channels(id,messages!inner(id,function_returning_single_row!inner(username)))'
        expect(reasonsOf(post('channel_details', leafChain))[0]).toBe('channels:nested-inner')
      })

      it('counts the junction table of a many-to-many `!inner` descendant as read', () => {
        const select = 'product_id,products(id,categories!inner(id))'
        const row = { product_id: 1, category_id: 1 }
        expect(reasonsOf(post('product_categories', select, '', row))).toEqual([
          'products:write',
          'products.categories:array',
        ])
        expect(reasonsOf(read('product_categories', select))).toEqual([
          'products:nested-inner',
          'products.categories:array',
        ])
      })

      describe('with a table that has children by ordinary inheritance', () => {
        // a foreign key is not inherited and a scan of the parent returns the rows of its children: a row the statement
        // writes into a child is one the scan of the parent would read, and is as invisible to it
        let inherited: number
        beforeAll(() => {
          const supp = JSON.parse(supplementaryText())
          supp.inheritanceParents = [{ schema: 'public', name: 'channel_details' }]
          inherited = loaded(planner.load({ ...baseInput(), supplementary: supp })).handle
        })
        afterAll(() => planner.freeCache(inherited))
        const run = (method: 'GET' | 'POST', relation: string, select: string) =>
          ok(
            planner.plan(inherited, {
              method,
              url: `/${relation}?select=${select}`,
              headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
              ...(method === 'POST' ? { body: JSON.stringify({ id: 3 }) } : {}),
            })
          )

        it('makes every embed of a mutation of such a table `write`: a child can change its key through it', () => {
          // an update through the parent updates the child row whose key joins a relation the statement did not write,
          // and the physical scan of the child still reads the old key
          const select = 'id,channels(id,messages!inner(id))'
          expect(reasonsOf(run('POST', 'channel_details', select))).toEqual([
            'channels:write',
            'channels.messages:array',
          ])
          expect(reasonsOf(run('GET', 'channel_details', select))).toEqual([
            'channels:nested-inner',
            'channels.messages:array',
          ])
          // a mutation of a table that is not the parent is as visible as before
          expect(
            reasonsOf(run('POST', 'messages', 'id,users(username,user_profiles!inner(username))'))
          ).toEqual(['users:nested-inner', 'users.user_profiles:array'])
        })

        it('makes the embed of such a table, and the one above its `!inner` chain, `write`', () => {
          expect(reasonsOf(run('POST', 'channels', 'id,channel_details(id)'))).toEqual([
            'channel_details:write',
          ])
          expect(reasonsOf(run('GET', 'channels', 'id,channel_details(id)'))).toEqual([
            'channel_details:inverse-o2o',
          ])
          const chain = 'id,channels(id,channel_details!inner(id))'
          expect(reasonsOf(run('POST', 'messages', chain))).toEqual([
            'channels:write',
            'channels.channel_details:inner-join',
          ])
          expect(reasonsOf(run('GET', 'messages', chain))).toEqual([
            'channels:nested-inner',
            'channels.channel_details:inner-join',
          ])
        })
      })
    })

    describe('a set-returning computed field', () => {
      // an empty set in the projection (or the ordering) of a query removes its row: the row of an embed, and with
      // `!inner` the row above it. The planner cannot call such a value a column, whatever wraps it
      const friend = (items: string, extra = '') =>
        plan(catalog, `/best_friends?select=id,friend:users!second_user(${items})${extra}`)
      const friendFields = (p: PlanSuccess) =>
        embedsOf(p)[0].shape.fields.map((f) => [f.name, f.provenance.kind])

      it('stays unresolved through a cast, a JSON path and an aggregate', () => {
        expect(friendFields(friend('username,get_user_messages'))).toEqual([
          ['username', 'plain'],
          ['get_user_messages', 'unresolved'],
        ])
        for (const item of [
          'get_user_messages::text',
          'get_user_messages->a',
          'get_user_messages->>a',
          'get_user_messages.count()',
          'get_user_messages.count()::text',
        ]) {
          const fields = friendFields(friend(`username,${item}`))
          expect(fields[1][1]).toBe('unresolved')
        }
        // another computed field, and a cast of a column, are what they were
        expect(friendFields(friend('username,status::text'))[1][1]).toBe('cast')
      })

      it('removes the row of the embed it orders: `filtered`, and the embed above an `!inner` chain with it', () => {
        expect(verdict(only(friend('username')))).toEqual([
          'friend',
          'one',
          false,
          'fk-proven',
          true,
        ])
        expect(verdict(only(friend('username', '&friend.order=get_user_messages.asc')))).toEqual([
          'friend',
          'one',
          true,
          'filtered',
          true,
        ])
        // an order of columns does not remove rows, nor does a to-one related order
        expect(verdict(only(friend('username', '&friend.order=username.desc')))).toEqual([
          'friend',
          'one',
          false,
          'fk-proven',
          true,
        ])
        // the removal of an `!inner` descendant is carried to the left-joined embed above the chain
        const chain = plan(
          catalog,
          '/messages?select=id,c:channels(id,channel_details(id,channels!inner(id)))&c.channel_details.channels.order=get_messages.asc'
        )
        expect(embedsOf(chain)[0].shape.embeds.map(verdict)).toEqual([
          ['c.channel_details', 'one', true, 'filtered', false],
        ])
      })
    })

    describe('a computed field the lookup cannot place', () => {
      // a field of the select list that can be a function returning a set removes the row of the embed that selects it
      // when its set is empty, whatever the lookup finds: the planner cannot claim the embed present when the
      // function is one it only may call (VARIADIC, polymorphic, record, inheritance-compatible arguments)
      let open: number
      beforeAll(() => {
        const supp = JSON.parse(supplementaryText())
        const set = (name: string, arg: string) => ({
          name,
          schema: 'public',
          returns: { kind: 'scalar', type: 'text', setof: true },
          argTypes: [arg],
          defaults: 0,
          outColumns: null,
          volatility: 's',
        })
        supp.functions.push(
          set('empty_values', 'public.users[]'),
          set('poly_values', 'anyelement'),
          set('rec_values', 'record'),
          set('inh_values', 'public.inh_projects'),
          set('msg_values', 'public.messages'),
          // a domain over the row type: PostgreSQL coerces the row to it (the catalog does not follow that)
          set('dom_values', 'public.user_row'),
          // a function of another table is no candidate for a field of `users`
          set('other_values', 'public.channels')
        )
        open = loaded(planner.load({ ...baseInput(), supplementary: supp })).handle
      })
      afterAll(() => planner.freeCache(open))
      const friend = (items: string, extra = '') =>
        plan(open, `/best_friends?select=id,friend:users!second_user(${items})${extra}`)

      it('makes the embed `filtered` for a candidate that may be called', () => {
        for (const name of [
          'empty_values',
          'poly_values',
          'rec_values',
          'inh_values',
          'dom_values',
        ]) {
          expect(verdict(only(friend(`username,${name}::text`)))).toEqual([
            'friend',
            'one',
            true,
            'filtered',
            true,
          ])
        }
      })

      it('keeps the embed when the select list names no field a function may return', () => {
        // a column of that name wins and a star names no function
        for (const items of ['username,status::text', '*']) {
          expect(verdict(only(friend(items)))).toEqual(['friend', 'one', false, 'fk-proven', true])
        }
      })

      it('makes the embed `filtered` for a name the lookup finds nothing for (precision loss)', () => {
        // the lookup is not a resolver of the coercions PostgreSQL applies to the row (a domain over the row type, an
        // extension member the catalog leaves out): `Absent` proves no absence. A function of another table is no
        // candidate and the request fails, so the loss costs a declaration nothing that can be answered
        expect(verdict(only(friend('username,other_values::text')))).toEqual([
          'friend',
          'one',
          true,
          'filtered',
          true,
        ])
        expect(verdict(only(friend('username,no_such_field::text'))).slice(2, 4)).toEqual([
          true,
          'filtered',
        ])
        // in the order as well
        expect(
          verdict(only(friend('username', '&friend.order=other_values.asc'))).slice(2, 4)
        ).toEqual([true, 'filtered'])
      })

      it('counts a related order term and a qualified extra order projection as removing', () => {
        // the lateral alias of the related embed exposes its selected columns: a term it has none of is the function
        // PostgreSQL calls for the row of the alias, and an empty set removes the row (a column of the related
        // relation costs the same: the planner does not tell them apart)
        const related = (order: string) =>
          verdict(
            only(
              plan(
                open,
                `/messages?select=id,c:channels(id,channel_details(id))&c.order=channel_details(${order}).asc`
              )
            )
          )
        expect(related('poly_values')).toEqual(['c', 'one', true, 'filtered', true])
        expect(related('id')).toEqual(['c', 'one', true, 'filtered', true])
        // a to-many spread moves its order terms into its select list, keeping the qualifier of a related one
        const spread = (order: string) =>
          verdict(
            only(
              plan(
                open,
                `/channel_details?select=id,channels(id,...messages!inner(id,users(id)))&channels.messages.order=${order}.asc`
              )
            )
          )
        expect(spread('users(id)')).toEqual(['channels', 'one', true, 'filtered', true])
        expect(spread('id')).toEqual(['channels', 'one', true, 'nested-inner', true])
      })

      it('carries the removal to the embed above an `!inner` chain', () => {
        const chain = plan(
          open,
          '/messages?select=id,c:channels(id,channel_details(id,channels!inner(id,messages!inner(id,users!inner(username,empty_values::text)))))'
        )
        expect(embedsOf(chain)[0].shape.embeds.map(verdict)).toEqual([
          ['c.channel_details', 'one', true, 'filtered', false],
        ])
      })

      it('counts the extra order projection of a to-many spread: the `!inner` above it is `filtered`', () => {
        // addToManyOrderSelects moves the order term of a to-many spread into the select of its subquery, and clears
        // the order of the plan: an empty set in that projection removes every row of the spread
        const spread = (order: string) =>
          verdict(
            only(
              plan(
                open,
                `/channel_details?select=id,channels(id,...messages!inner(id))&channels.messages.order=${order}.asc`
              )
            )
          )
        expect(spread('msg_values')).toEqual(['channels', 'one', true, 'filtered', true])
        // a column removes nothing: the `!inner` child is what it was
        expect(spread('id')).toEqual(['channels', 'one', true, 'nested-inner', true])
      })
    })

    it('keeps a to-one whose target is a view nullable after a mutation: its base tables are unknown', () => {
      const post = mutate('/messages?select=id,active_users(username)')
      expect(embedsOf(post).map(verdict)).toEqual([['active_users', 'one', true, 'write', false]])
    })

    it('identifies aliased embeds by their keys', () => {
      const p = plan(
        catalog,
        '/messages?select=id,u:users(username),v:users(username,m:messages(id))'
      )
      expect(embedsOf(p).map((e) => [e.name, e.alias, e.key, e.path, e.outputs])).toEqual([
        ['users', 'u', 'u', ['u'], [['u']]],
        ['users', 'v', 'v', ['v'], [['v']]],
      ])
      const nested = embedsOf(p)[1].shape.embeds[0]
      expect(nested).toMatchObject({ name: 'messages', alias: 'm', path: ['v', 'm'] })
      expect(nested.outputs).toEqual([['v', 'm']])

      // the keys of a spread are those of the row it is merged into
      const spread = only(
        plan(catalog, '/messages?select=id,c:channels(slug,...channel_details(details))')
      )
      expect(spread.shape.embeds[0]).toMatchObject({
        spread: true,
        path: ['c', 'channel_details'],
        outputs: [['c', 'details']],
      })
    })
  })

  describe('rpc plans', () => {
    const post = (h: number, name: string, args: object = {}) =>
      planner.plan(h, {
        method: 'POST',
        url: `/rpc/${name}`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
    const get = (h: number, path: string) => planner.plan(h, { method: 'GET', url: `/rpc/${path}` })
    const shapeOf = (p: PlanSuccess) => {
      if (!p.shape) throw new Error(`no shape: ${JSON.stringify(p)}`)
      return p.shape
    }
    /** [name, pgType, nullable, reason] */
    const summary = (fields: ShapeField[]) =>
      fields.map((f) => [f.name, f.pgType, f.nullable, f.reason])

    it('gives a scalar function a form and no shape', () => {
      const p = ok(post(catalog, 'get_status', { name_param: 'supabot' }))
      expect(p).toMatchObject({
        form: 'single-scalar',
        shape: null,
        filters: [],
        degraded: [],
        rpc: {
          function: { schema: 'public', name: 'get_status' },
          volatility: 'immutable',
          source: null,
        },
      })
      expect(ok(post(catalog, 'void_func')).form).toBe('single-scalar')
    })

    it('gives a set of scalars its own form', () => {
      // the test database has no function that returns a set of scalars: make get_status one
      const dump = JSON.parse(readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'))
      for (const [, routines] of dump.dbRoutines) {
        for (const r of routines) {
          if (r.pdSchema === 'public' && r.pdName === 'get_status') r.pdReturnType.tag = 'SetOf'
        }
      }
      const custom = loaded(
        planner.load({
          ...baseInput(),
          schema: JSON.stringify(dump),
          supplementary: supplementaryText(),
        })
      ).handle
      try {
        expect(ok(post(custom, 'get_status', { name_param: 'supabot' }))).toMatchObject({
          form: 'setof-scalar',
          shape: null,
          rpc: { function: { name: 'get_status' }, source: null },
        })
      } finally {
        planner.freeCache(custom)
      }
    })

    it('shapes a composite type by its attributes', () => {
      const p = ok(post(catalog, 'echo_address', { address: { street: 's', city: 'c' } }))
      expect(p.form).toBe('single-composite')
      expect(p.rpc).toMatchObject({
        function: { name: 'echo_address' },
        volatility: 'immutable',
        source: { kind: 'composite', schema: 'public', name: 'address' },
      })
      const shape = shapeOf(p)
      expect(shape.relation).toEqual({ schema: 'public', name: 'address' })
      expect(summary(shape.fields)).toEqual([
        ['street', 'text', true, 'function-rows'],
        ['city', 'text', true, 'function-rows'],
      ])
      expect(shape.fields[0].provenance).toEqual({
        kind: 'compositeAttribute',
        type: { schema: 'public', name: 'address' },
        attribute: 'street',
      })
    })

    it('shapes a row of a table, and a set of rows of a table or a view', () => {
      const row = ok(post(catalog, 'function_returning_row'))
      expect(row.form).toBe('single-composite')
      expect(row.rpc?.source).toEqual({
        kind: 'relation',
        schema: 'public',
        name: 'users',
        view: false,
      })

      const set = ok(get(catalog, 'get_messages_by_username?search_username=x'))
      expect(set.form).toBe('rowset')
      expect(set.rpc).toMatchObject({
        volatility: 'stable',
        source: { kind: 'relation', schema: 'public', name: 'messages', view: false },
      })
      const direct = ok(planner.plan(catalog, { method: 'GET', url: '/messages' }))
      // the columns of the table, in attnum order, with the provenance a read gives them
      expect(shapeOf(set).fields.map((f) => [f.name, f.pgType])).toEqual(
        shapeOf(direct).fields.map((f) => [f.name, f.pgType])
      )
      // a function's rows are marked: the table's constraints do not hold for what a function returns
      expect(shapeOf(set).fields[0].provenance).toEqual({
        ...shapeOf(direct).fields[0].provenance,
        functionRows: true,
      })

      const view = ok(get(catalog, 'get_recent_messages_by_username?search_username=x&select=id'))
      expect(view.rpc?.source).toEqual({
        kind: 'relation',
        schema: 'public',
        name: 'recent_messages',
        view: true,
      })
    })

    it('makes every field of function rows nullable, whatever the column says', () => {
      const p = ok(get(catalog, 'get_messages_by_username?search_username=x'))
      const fields = shapeOf(p).fields
      expect(fields.length).toBeGreaterThan(1)
      expect(fields.every((f) => f.nullable && f.reason === 'function-rows')).toBe(true)
      // read with the same columns, the primary key is not null
      const read = ok(planner.plan(catalog, { method: 'GET', url: '/messages?select=id' }))
      expect(shapeOf(read).fields[0]).toMatchObject({ name: 'id', nullable: false })

      // a cast keeps what it casts, a JSON path and an aggregate are nullable by themselves
      const mixed = ok(
        get(catalog, 'function_returning_set_of_rows?select=username::text,data->a,status')
      )
      expect(summary(shapeOf(mixed).fields)).toEqual([
        ['username', 'text', true, 'function-rows'],
        ['a', 'jsonb', true, undefined],
        ['status', 'public.user_status', true, 'function-rows'],
      ])
    })

    it('keeps a filter on an embed of function rows above the function rows reason', () => {
      const rpc = (q: string) =>
        ok(get(catalog, `get_messages_by_username?search_username=x&select=id,users(username)${q}`))
      expect(shapeOf(rpc('')).embeds[0]).toMatchObject({ nullable: true, reason: 'function-rows' })
      expect(shapeOf(rpc('&users.username=eq.supabot')).embeds[0]).toMatchObject({
        nullable: true,
        reason: 'filtered',
      })
    })

    it('keeps the function rows on the provenance under a JSON path, a cast and an aggregate', () => {
      const p = ok(
        get(
          catalog,
          'function_returning_set_of_rows?select=a:data->>theme,b:data->theme,c:username::text,d:username.max(),username'
        )
      )
      const column = {
        kind: 'plain',
        functionRows: true,
        source: { schema: 'public', relation: 'users' },
      }
      const prov = (name: string) => shapeOf(p).fields.find((f) => f.name === name)?.provenance
      expect(prov('a')).toMatchObject({ kind: 'jsonPath', of: column })
      expect(prov('b')).toMatchObject({ kind: 'jsonPath', of: column })
      expect(prov('c')).toMatchObject({ kind: 'cast', of: column })
      expect(prov('d')).toMatchObject({ kind: 'aggregate', of: column })
      expect(prov('username')).toMatchObject(column)
      // the rows of a table are not function rows
      const table = ok(
        planner.plan(catalog, { method: 'GET', url: '/users?select=username,data->>theme' })
      )
      expect(JSON.stringify(shapeOf(table).fields.map((f) => f.provenance))).not.toContain(
        'functionRows'
      )
    })

    it('reads an empty select of a function as *', () => {
      const rows = ok(get(catalog, 'get_messages_by_username?search_username=x&select='))
      const star = ok(get(catalog, 'get_messages_by_username?search_username=x&select=*'))
      expect(shapeOf(rows).fields.length).toBeGreaterThan(0)
      expect(summary(shapeOf(rows).fields)).toEqual(summary(shapeOf(star).fields))
      const table = ok(get(catalog, 'get_username_and_status?name_param=x&select='))
      expect(shapeOf(table).fields.map((f) => f.name)).toEqual(['username', 'status'])
    })

    it('types the columns of RETURNS TABLE from the catalog', () => {
      const p = ok(get(catalog, 'get_username_and_status?name_param=x'))
      expect(p.form).toBe('rowset')
      expect(p.degraded).toEqual([])
      expect(p.rpc?.source).toEqual({
        kind: 'returnsTable',
        columns: [
          { name: 'username', pgType: 'text' },
          { name: 'status', pgType: 'public.user_status' },
        ],
      })
      const shape = shapeOf(p)
      expect(shape.relation).toEqual({ schema: 'pg_catalog', name: 'record' })
      expect(summary(shape.fields)).toEqual([
        ['username', 'text', true, 'function-rows'],
        ['status', 'public.user_status', true, 'function-rows'],
      ])
      expect(shape.fields[1].provenance).toEqual({
        kind: 'outColumn',
        function: { schema: 'public', name: 'get_username_and_status' },
        column: 'status',
      })
      // only the selected columns, under their alias
      const picked = ok(get(catalog, 'get_username_and_status?name_param=x&select=u:username'))
      expect(shapeOf(picked).fields.map((f) => f.name)).toEqual(['u'])
    })

    it('reads the single OUT, INOUT and RETURNS TABLE column of a function from the catalog', () => {
      // upstream encodes all three as a composite of the column's type: f(INOUT n int) answers {"n": 3}
      const inout = ok(get(catalog, 'out_inout?n=2'))
      expect(inout).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(inout.rpc?.source).toEqual({
        kind: 'returnsTable',
        columns: [{ name: 'n', pgType: 'int4' }],
      })
      expect(shapeOf(inout).relation).toEqual({ schema: 'pg_catalog', name: 'record' })
      expect(summary(shapeOf(inout).fields)).toEqual([['n', 'int4', true, 'function-rows']])

      const out = ok(get(catalog, 'out_single?a=2'))
      expect(out).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(summary(shapeOf(out).fields)).toEqual([['doubled', 'int8', true, 'function-rows']])

      const table = ok(get(catalog, 'out_table_one_column?a=2&select=d:doubled'))
      expect(table).toMatchObject({ form: 'rowset', degraded: [] })
      expect(summary(shapeOf(table).fields)).toEqual([['d', 'int8', true, 'function-rows']])
      expect(shapeOf(table).fields[0].provenance).toEqual({
        kind: 'outColumn',
        function: { schema: 'public', name: 'out_table_one_column' },
        column: 'doubled',
      })

      // without the catalog the columns are unknown
      expect(ok(get(handle, 'out_inout?n=2')).degraded).toEqual(['rpc-columns:public.out_inout'])
    })

    it('names the unnamed OUT arguments of a function column1, column2 by position among the outputs', () => {
      // unnamed_out(a integer, OUT integer, OUT text) answers {"column1":2,"column2":"x"}; proargnames holds ''
      // for them and PostgreSQL counts outputs only (funcapi.c)
      const p = ok(get(catalog, 'unnamed_out?a=2'))
      expect(p).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(summary(shapeOf(p).fields)).toEqual([
        ['column1', 'int4', true, 'function-rows'],
        ['column2', 'text', true, 'function-rows'],
      ])
      expect(p.rpc?.source).toEqual({
        kind: 'returnsTable',
        columns: [
          { name: 'column1', pgType: 'int4' },
          { name: 'column2', pgType: 'text' },
        ],
      })
      expect(
        shapeOf(ok(get(catalog, 'unnamed_out?a=2&select=column2'))).fields.map((f) => f.name)
      ).toEqual(['column2'])
    })

    it('leaves a named column unresolved when several OUT columns of a function have its name', () => {
      // s78_collide(OUT integer, OUT column1 text): the unnamed one is column1 by position and the other is named so.
      // A star lists both, but PostgreSQL rejects `column1` as ambiguous (parse_relation.c, scanRTEForColumn): neither
      // the first nor the last is the one named.
      const supp = JSON.parse(supplementaryText())
      supp.functions.find((f: { name: string }) => f.name === 'unnamed_out').outColumns = [
        { name: 'column1', type: 'integer' },
        { name: 'column1', type: 'text' },
      ]
      const h = loaded(planner.load({ ...baseInput(), supplementary: JSON.stringify(supp) })).handle
      try {
        const star = ok(get(h, 'unnamed_out?a=2'))
        expect(summary(shapeOf(star).fields)).toEqual([
          ['column1', 'int4', true, 'function-rows'],
          ['column1', 'text', true, 'function-rows'],
        ])
        const named = shapeOf(ok(get(h, 'unnamed_out?a=2&select=column1'))).fields
        expect(named.map((f) => [f.name, f.pgType, f.nullable])).toEqual([['column1', null, true]])
        expect(named[0].provenance).toMatchObject({ kind: 'unresolved' })
        // the reference stays the refusal under a cast, a JSON path and an aggregate: the request fails whatever is
        // applied to the name, so none of them gives it a type
        for (const select of [
          'column1::text',
          'column1->>k',
          'column1->k::text',
          'column1.count()',
          'column1.count()::text',
          'column1::text.count()',
        ]) {
          const wrapped = shapeOf(ok(get(h, `unnamed_out?a=2&select=${select}`))).fields
          expect(wrapped.map((f) => [f.pgType, f.nullable])).toEqual([[null, true]])
          expect(wrapped[0].provenance).toMatchObject({ kind: 'unresolved' })
        }
        // a filter on the name is as ambiguous
        const filtered = ok(get(h, 'unnamed_out?a=2&column1=eq.x'))
        expect(filtered.filters).toMatchObject([
          { column: 'column1', pgType: null, nullable: true },
        ])
      } finally {
        planner.freeCache(h)
      }
    })

    it('expands the row of a function whose single OUT column has a table or composite type', () => {
      // out_composite(OUT u arity_children) answers {"id":1,"parent_id":2}: a row descriptor is only built from
      // the OUT columns for a function that returns record (or a scalar), a named row type keeps its own columns
      const p = ok(get(catalog, 'out_composite'))
      expect(p).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(shapeOf(p).relation).toEqual({ schema: 'public', name: 'arity_children' })
      expect(shapeOf(p).fields.map((f) => [f.name, f.pgType, f.nullable])).toEqual([
        ['id', 'int8', true],
        ['parent_id', 'int8', true],
      ])
      expect(
        shapeOf(ok(get(catalog, 'out_composite?select=parent_id'))).fields.map((f) => f.name)
      ).toEqual(['parent_id'])
    })

    it('expands the row of a single OUT column whose type is a domain over a table or composite', () => {
      // out_domain(OUT u out_domain_row), the domain over the table out_domain_users, answers
      // {"id":1,"name":"Ada"}: Postgres builds the row descriptor from the base type of the domain (funcapi.c)
      const p = ok(get(catalog, 'out_domain'))
      expect(p).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(p.rpc?.source).toEqual({
        kind: 'relation',
        schema: 'public',
        name: 'out_domain_users',
        view: false,
      })
      expect(shapeOf(p).relation).toEqual({ schema: 'public', name: 'out_domain_users' })
      expect(shapeOf(p).fields.map((f) => [f.name, f.pgType])).toEqual([
        ['id', 'int4'],
        ['name', 'text'],
      ])
      expect(shapeOf(ok(get(catalog, 'out_domain?select=name'))).fields.map((f) => f.name)).toEqual(
        ['name']
      )
    })

    it('names a single unnamed scalar OUT column pgrst_call, as the function alias of the call', () => {
      // single_unnamed_out(OUT integer) answers {"pgrst_call":7}, with and without a select: columnN is the name
      // of an output of a record descriptor (two outputs or more), a scalar function takes the alias of the call
      // (parse_relation.c chooseScalarFunctionAlias; upstream aliases it pgrst_call)
      const p = ok(get(catalog, 'single_unnamed_out'))
      expect(p).toMatchObject({ form: 'single-composite', degraded: [] })
      expect(summary(shapeOf(p).fields)).toEqual([['pgrst_call', 'int4', true, 'function-rows']])
      expect(p.rpc?.source).toEqual({
        kind: 'returnsTable',
        columns: [{ name: 'pgrst_call', pgType: 'int4' }],
      })
      expect(
        shapeOf(ok(get(catalog, 'single_unnamed_out?select=pgrst_call'))).fields.map((f) => f.name)
      ).toEqual(['pgrst_call'])
    })

    it('says so when the columns of a function are not known', () => {
      for (const name of ['get_username_and_status?name_param=x', 'echo_address?address={}']) {
        const p = ok(get(handle, name))
        expect(p.rpc?.source).toBeNull()
        expect(p.degraded).toEqual([`rpc-columns:public.${name.split('?')[0]}`])
      }
      const p = ok(get(handle, 'get_username_and_status?name_param=x&select=username'))
      expect(shapeOf(p).fields).toMatchObject([
        { name: 'username', pgType: null, nullable: true, provenance: { kind: 'unresolved' } },
      ])
      // a table or a view row is in the dump
      expect(
        ok(get(handle, 'get_messages_by_username?search_username=x&select=id')).degraded
      ).toEqual([])
    })

    it('makes a first-level to-one embed nullable but keeps what proves it', () => {
      const p = ok(
        get(
          catalog,
          'get_messages_by_username?search_username=x&select=id,users(username,messages(id)),channels!inner(slug)'
        )
      )
      const [users, channels] = shapeOf(p).embeds
      expect(users).toMatchObject({
        key: 'users',
        cardinality: 'one',
        nullable: true,
        reason: 'function-rows',
        fkProven: true,
        relationship: {
          kind: 'm2o',
          constraint: 'messages_username_fkey',
          columns: [{ from: 'username', to: 'username' }],
        },
      })
      // below the first level the usual rules apply, and a missing !inner row drops the row
      expect(users.shape.embeds[0]).toMatchObject({ nullable: false, reason: 'array' })
      expect(channels).toMatchObject({ nullable: false, reason: 'inner-join', fkProven: true })
    })

    it('reads the volatility from the dump, and plans a GET of a volatile function as upstream does', () => {
      expect(ok(get(catalog, 'get_status?name_param=x')).rpc?.volatility).toBe('immutable')
      expect(ok(get(catalog, 'get_messages_by_username?search_username=x')).rpc?.volatility).toBe(
        'stable'
      )
      const volatile = ok(get(catalog, 'offline_user?name_param=x'))
      expect(volatile.rpc?.volatility).toBe('volatile')
      // upstream plans the GET as a read: Postgres refuses it when it runs
      expect(volatile.txMode).toBe('read')
      expect(ok(post(catalog, 'offline_user', { name_param: 'x' })).txMode).toBe('write')
      expect(ok(post(catalog, 'set_users_offline', { name_param: 'x' })).rpc?.volatility).toBe(
        'volatile'
      )
    })

    it('does not treat the arguments of a call as filters', () => {
      const p = ok(get(catalog, 'get_messages_by_username?search_username=x&username=eq.a'))
      expect(p.filters).toMatchObject([
        { kind: 'column', column: 'username', reason: 'function-rows' },
      ])
    })

    it('names the relation an embed of a function is really resolved against', () => {
      // upstream looks for the relationship from public.users, the schema of the function and the name of the table
      const p = ok(get(catalog, 'get_personal_users?select=username,messages(id)'))
      expect(shapeOf(p).relation).toEqual({ schema: 'personal', name: 'users' })
      expect(p.degraded).toEqual(['rpc-embed-relation:personal.users'])
      expect(p.rpc?.source).toMatchObject({ schema: 'personal', name: 'users' })
    })

    it('returns the dispatch errors of upstream as values', () => {
      expect(get(catalog, 'postgrest_unresolvable_function?a=1')).toMatchObject({
        ok: false,
        error: { code: 'PGRST203' },
      })
      expect(post(catalog, 'postgrest_unresolvable_function', { a: 1 })).toMatchObject({
        ok: false,
        error: { code: 'PGRST203' },
      })
      expect(get(catalog, 'nope')).toMatchObject({ ok: false, error: { code: 'PGRST202' } })
      expect(
        planner.plan(catalog, { method: 'DELETE', url: '/rpc/get_status?name_param=x' })
      ).toMatchObject({ ok: false, error: { code: 'PGRST101' } })
    })
  })

  describe('filter targets', () => {
    const filtersOf = (url: string, extra: Partial<PlanRequest> = {}, h = catalog) =>
      ok(planner.plan(h, { method: 'GET', url, ...extra })).filters
    const key = (column: string) => encodeURIComponent(column)

    it('resolves a filter on the root relation like a select item', () => {
      expect(filtersOf('/messages?select=id&username=eq.supabot&message=not.is.null')).toEqual([
        {
          kind: 'column',
          embed: [],
          column: 'username',
          jsonPath: [],
          pgType: 'text',
          nullable: false,
          provenance: {
            kind: 'plain',
            source: { schema: 'public', relation: 'messages', column: 'username' },
          },
          logic: [],
        },
        expect.objectContaining({ kind: 'column', column: 'message', embed: [] }),
      ])
      expect(filtersOf('/messages?select=id')).toEqual([])
    })

    it('resolves a filter on an embed by its key', () => {
      expect(filtersOf('/messages?select=id,channels(slug)&channels.id=gt.1')).toEqual([
        {
          kind: 'column',
          embed: ['channels'],
          column: 'id',
          jsonPath: [],
          pgType: 'int8',
          nullable: false,
          provenance: {
            kind: 'plain',
            source: { schema: 'public', relation: 'channels', column: 'id' },
          },
          logic: [],
        },
      ])
      const aliased = filtersOf('/messages?select=id,c:channels(slug)&c.slug=eq.x')
      expect(aliased).toMatchObject([{ embed: ['c'], column: 'slug', nullable: true }])
      const nested = filtersOf(
        '/channels?select=id,messages(id,users(username))&messages.users.username=eq.x'
      )
      expect(nested).toMatchObject([{ embed: ['messages', 'users'], column: 'username' }])
    })

    it('says which embed a column filter tests', () => {
      expect(filtersOf('/messages?select=id,channels(slug)&channels=not.is.null')).toEqual([
        {
          kind: 'embed',
          embed: [],
          column: 'channels',
          tested: ['channels'],
          negated: true,
          logic: [],
        },
      ])
      expect(filtersOf('/messages?select=id,channels(slug)&channels=is.null')).toMatchObject([
        { kind: 'embed', negated: false },
      ])
      expect(
        filtersOf('/channels?select=id,messages(id,users(username))&messages.users=is.null')
      ).toMatchObject([
        { kind: 'embed', embed: ['messages'], column: 'users', tested: ['messages', 'users'] },
      ])
      // upstream rewrites is.null and not.is.null only
      expect(filtersOf('/messages?select=id,channels(slug)&channels=is.not_null')).toMatchObject([
        { kind: 'column', column: 'channels', pgType: null, provenance: { kind: 'unresolved' } },
      ])
    })

    it('reports the JSON path of a column filter', () => {
      const [f] = filtersOf(`/users?select=username&${key('data->a->>b')}=eq.1`)
      expect(f).toMatchObject({
        kind: 'column',
        column: 'data',
        pgType: 'jsonb',
        jsonPath: [
          { op: '->', key: 'a' },
          { op: '->>', key: 'b' },
        ],
        provenance: { kind: 'plain', source: { relation: 'users', column: 'data' } },
      })
    })

    it('reports a column that does not exist as unresolved', () => {
      expect(filtersOf('/messages?select=id&nope=eq.1')).toMatchObject([
        {
          kind: 'column',
          column: 'nope',
          pgType: null,
          nullable: true,
          provenance: { kind: 'unresolved' },
        },
      ])
    })

    it('lists the leaves of and= and or= trees with their groups, embeds included', () => {
      const filters = filtersOf(
        '/messages?select=id,channels(slug)&or=(id.eq.1,and(username.eq.x,channels.is.null))&not.and=(message.eq.y)&channels.or=(slug.eq.a)'
      )
      expect(
        filters.map((f) => [
          f.kind,
          f.embed.join('.'),
          f.column,
          f.logic.map((l) => `${l.negated ? 'not.' : ''}${l.operator}`).join('/'),
        ])
      ).toEqual([
        ['column', '', 'id', 'or'],
        ['column', '', 'username', 'or/and'],
        ['embed', '', 'channels', 'or/and'],
        ['column', '', 'message', 'not.and'],
        ['column', 'channels', 'slug', 'or'],
      ])
    })

    it('fails the plan when a filter targets an embed that is not selected', () => {
      expect(
        planner.plan(catalog, { method: 'GET', url: '/messages?select=id&channels.slug=eq.x' })
      ).toMatchObject({ ok: false, error: { code: 'PGRST108' } })
      expect(
        planner.plan(catalog, { method: 'GET', url: '/messages?select=id&channels.or=(slug.eq.x)' })
      ).toMatchObject({ ok: false, error: { code: 'PGRST108' } })
    })

    it('reports the filters of a mutation where they were written', () => {
      const patch = ok(
        planner.plan(catalog, {
          method: 'PATCH',
          url: '/messages?id=eq.1&select=id,users(username)&users.or=(username.eq.a)',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({ message: 'x' }),
        })
      )
      expect(patch.filters.map((f) => [f.embed, f.column])).toEqual([
        [[], 'id'],
        [['users'], 'username'],
      ])
      const del = ok(
        planner.plan(catalog, { method: 'DELETE', url: '/messages?id=eq.1&username=eq.x' })
      )
      expect(del.filters.map((f) => f.column)).toEqual(['id', 'username'])
    })

    it('types the filters on function rows as function rows', () => {
      const p = ok(
        planner.plan(catalog, {
          method: 'GET',
          url: '/rpc/get_messages_by_username?search_username=x&id=gt.1',
        })
      )
      expect(p.filters).toMatchObject([
        { kind: 'column', column: 'id', pgType: 'int8', nullable: true, reason: 'function-rows' },
      ])
      const embedded = ok(
        planner.plan(catalog, {
          method: 'GET',
          url: '/rpc/get_messages_by_username?search_username=x&select=id,users(username)&users.username=eq.a',
        })
      )
      expect(embedded.filters).toMatchObject([
        { embed: ['users'], column: 'username', nullable: false },
      ])
      expect(embedded.filters[0]).not.toHaveProperty('reason')
    })
  })

  describe('custom media handlers', () => {
    // A table's `*/*` handler, or a custom `application/json` one, overrides the builtin JSON aggregate
    // (upstream Plan/Negotiate.hs): the body is whatever that function returns, so no shape is known.
    const rel = (name: string) => ({
      tag: 'RelId',
      contents: { qiSchema: 'public', qiName: name },
    })
    const custom = (mediaType: string, table: string, fn: string) => [
      [rel(table), { tag: mediaType }],
      [
        {
          tag: 'CustomFunc',
          contents: [{ qiSchema: 'public', qiName: fn }, rel(table)],
        },
        { tag: mediaType === 'MTAny' ? 'MTApplicationJSON' : mediaType },
      ],
    ]
    let handlers: number
    beforeAll(() => {
      const dump = JSON.parse(readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'))
      dump.dbMediaHandlers.push(
        custom('MTAny', 'messages', 'messages_agg'),
        custom('MTApplicationJSON', 'users', 'users_json_agg')
      )
      handlers = loaded(
        planner.load({
          ...baseInput(),
          schema: JSON.stringify(dump),
          supplementary: supplementaryText(),
        })
      ).handle
    })
    afterAll(() => planner.freeCache(handlers))

    const json = { Accept: 'application/json' }
    const get = (url: string, extra: Partial<PlanRequest> = {}) =>
      ok(planner.plan(handlers, { method: 'GET', url, ...extra }))

    it('reports no shape for a table whose application/json handler is custom', () => {
      const p = get('/users', { headers: json })
      expect(p).toMatchObject({
        form: null,
        shape: null,
        degraded: ['media-handler:public.users_json_agg'],
      })
      expect(p.filters).toEqual([])
      // no Accept header is `*/*`: the handler of `application/json` is not the one asked for
      expect(get('/users')).toMatchObject({ form: 'rowset', degraded: [] })
      // a handler of a table serves its default select only (`when' defaultSelect`, Negotiate.hs)
      expect(get('/users?select=age_range,username', { headers: json })).toMatchObject({
        form: 'rowset',
        degraded: [],
      })
      // what the request filters on is still what it is
      const filtered = get('/users?username=eq.a', { headers: json })
      expect(filtered.filters).toMatchObject([{ kind: 'column', column: 'username' }])
      expect(filtered.shape).toBeNull()
    })

    it('applies a `*/*` handler to a default select only', () => {
      expect(get('/messages')).toMatchObject({
        form: null,
        shape: null,
        degraded: ['media-handler:public.messages_agg'],
      })
      expect(get('/messages?select=*').shape).toBeNull()
      expect(get('/messages?select=id,message')).toMatchObject({
        form: 'rowset',
        degraded: [],
      })
    })

    it('keeps the builtin shape where no handler is custom', () => {
      expect(get('/channels?select=id')).toMatchObject({ form: 'rowset', degraded: [] })
      // the vnd.pgrst types cannot be overridden
      expect(
        get('/users?select=username', { headers: { Accept: 'application/vnd.pgrst.object+json' } })
      ).toMatchObject({ form: 'rowset', degraded: [] })
    })

    it('reports no shape for a mutation that returns the representation through a custom handler', () => {
      const body = JSON.stringify({ username: 'x' })
      const full = ok(
        planner.plan(handlers, {
          method: 'POST',
          url: '/users',
          headers: { ...json, Prefer: 'return=representation', 'Content-Type': 'application/json' },
          body,
        })
      )
      expect(full).toMatchObject({ form: null, shape: null })
      expect(full.degraded).toEqual(['media-handler:public.users_json_agg'])
      const minimal = ok(
        planner.plan(handlers, {
          method: 'POST',
          url: '/users',
          headers: { 'Content-Type': 'application/json' },
          body,
        })
      )
      expect(minimal).toMatchObject({ form: 'none', degraded: [] })
    })
  })

  describe('cast types and computed fields along the search path', () => {
    // The request searches its own schema (public), then db-extra-search-path. The fixture database has `cast_a.d`
    // (text, used by no column), `cast_b.d` (integer, used by cast_cases.b), `cast_c.int4` (a domain named like a
    // builtin), and `label(public.cast_cases)` in `extensions` (text) and `personal` (integer).
    // supplementary.json was generated for public,personal,graphql_public + public,extensions;
    // supplementary-search-path.json also for cast_a, cast_b and cast_c.
    const wideCatalog = () => readFileSync(join(fixtures, 'supplementary-search-path.json'), 'utf8')
    const shapeOf = (
      extraSearchPath: string,
      url: string,
      supplementary = wideCatalog(),
      schema = baseInput().schema
    ) => {
      const h = loaded(
        planner.load({
          ...baseInput(),
          schema,
          config: { ...baseInput().config, 'db-extra-search-path': extraSearchPath },
          supplementary,
        })
      ).handle
      try {
        const p = ok(planner.plan(h, { method: 'GET', url }))
        return { fields: p.shape?.fields ?? [], degraded: p.degraded }
      } finally {
        planner.freeCache(h)
      }
    }
    const typed = (
      extraSearchPath: string,
      url: string,
      supplementary?: string,
      schema?: string
    ) => {
      const { fields, degraded } = shapeOf(extraSearchPath, url, supplementary, schema)
      return { types: fields.map((f) => [f.pgType, f.baseType ?? null, f.nullable]), degraded }
    }

    it('keeps non-null through a cast only when the cast function cannot return NULL', () => {
      // timestamptz::time, timestamp::time and timestamptz::timetz return NULL for infinity (date.c)
      const { fields } = shapeOf(
        'public,extensions',
        '/cast_cases?select=a:tstz::time,b:ts::time,c:tstz::timetz,d:n::int8,e:n::text,f:tstz::text,g:n::float8,h:n::numeric,i:ts::timestamp,j:tstz::date,k:n::bool'
      )
      expect(fields.map((f) => [f.name, f.pgType, f.nullable])).toEqual([
        ['a', 'time', true],
        ['b', 'time', true],
        ['c', 'timetz', true],
        ['d', 'int8', false],
        ['e', 'text', false],
        ['f', 'text', false],
        ['g', 'float8', false],
        ['h', 'numeric', false],
        ['i', 'timestamp', false],
        ['j', 'date', true],
        ['k', 'bool', true],
      ])
      // between the types of text, and a cast from text to a number, which can fail but is not allowlisted
      expect(
        shapeOf(
          'public,extensions',
          '/users?select=a:username::varchar,b:username::int4'
        ).fields.map((f) => [f.pgType, f.nullable])
      ).toEqual([
        ['varchar', false],
        ['int4', true],
      ])
    })

    it('keeps non-null through a user type to text only when the catalog lists no cast function for it', () => {
      // `cast_mood` has CREATE CAST (cast_mood AS text) WITH FUNCTION that returns NULL; PostgreSQL uses a cast
      // function ahead of the output function, and for a domain the cast of its base type. `user_status` has none.
      const url = '/cast_cases?select=a:mood::text,b:mood_dom::text,c:status::text,d:mood::varchar'
      expect(
        shapeOf('public,extensions', url).fields.map((f) => [f.name, f.pgType, f.nullable])
      ).toEqual([
        ['a', 'text', true],
        ['b', 'text', true],
        ['c', 'text', false],
        ['d', 'varchar', false],
      ])
      // without a catalog nothing says which user casts exist: a user type is nullable
      const h = loaded(planner.load({ ...baseInput(), supplementary: undefined })).handle
      try {
        const p = ok(
          planner.plan(h, { method: 'GET', url: '/cast_cases?select=c:status::text,a:mood::text' })
        )
        expect((p.shape?.fields ?? []).map((f) => [f.name, f.nullable])).toEqual([
          ['c', true],
          ['a', true],
        ])
      } finally {
        planner.freeCache(h)
      }
    })

    it('resolves a cast to the type of the first schema of the search path that has it', () => {
      // cast_a.d is mentioned by nothing but the catalog's list of types
      expect(typed('cast_a,cast_b', '/cast_cases?select=x:id::d')).toEqual({
        types: [['cast_a.d', 'text', true]],
        degraded: [],
      })
      expect(typed('cast_b,cast_a', '/cast_cases?select=x:id::d')).toEqual({
        types: [['cast_b.d', 'int4', true]],
        degraded: [],
      })
    })

    it('does not pick a later schema when a schema of the path is not covered by the catalog', () => {
      // supplementary.json does not cover cast_a (nor cast_b): cast_a.d may exist
      const narrow = supplementaryText()
      expect(typed('cast_a,cast_b', '/cast_cases?select=x:id::d', narrow)).toEqual({
        types: [[null, null, true]],
        degraded: ['cast-type:d'],
      })
      // a type found in a schema is there whatever the schemas after it
      expect(typed('cast_b,cast_a', '/cast_cases?select=x:id::d', narrow).types).toEqual([
        ['cast_b.d', 'int4', true],
      ])
    })

    it('searches pg_catalog first only when the path does not list it', () => {
      // cast_c.int4 is a domain named like the builtin
      expect(typed('cast_c', '/cast_cases?select=x:n::int4').types).toEqual([['int4', null, false]])
      expect(typed('cast_c,pg_catalog', '/cast_cases?select=x:n::int4').types).toEqual([
        ['cast_c.int4', 'text', true],
      ])
      expect(typed('pg_catalog,cast_c', '/cast_cases?select=x:n::int4').types).toEqual([
        ['int4', null, false],
      ])
      // the SQL spelling is the builtin, wherever pg_catalog is
      expect(typed('cast_c,pg_catalog', '/cast_cases?select=x:n::integer').types).toEqual([
        ['int4', null, false],
      ])
    })

    it('stops at a type of a covered schema whose base the catalog cannot tell', () => {
      // cast_c.text is a domain over private.mid, which `private` (a schema the catalog does not cover) holds, over
      // time: `ts::text` on the path cast_c,pg_catalog is a cast to that domain, whose conversion returns NULL for
      // 'infinity' (date.c, timestamp_time). With `private.mid` described the domain is found and nullable.
      const supp = JSON.parse(wideCatalog())
      supp.types.push({
        schema: 'cast_c',
        name: 'text',
        kind: 'd',
        base: 'private.mid',
        element: null,
      })
      const url = '/cast_cases?select=x:ts::text'
      const unresolved = { types: [[null, null, true]], degraded: ['cast-type:text'] }
      expect(typed('cast_c,pg_catalog', url, JSON.stringify(supp))).toEqual(unresolved)
      // the same when the catalog lists nothing outside the covered schemas
      supp.referencedTypes = []
      supp.referencedEnums = []
      expect(typed('cast_c,pg_catalog', url, JSON.stringify(supp))).toEqual(unresolved)
      // the controls: the chain described, and a path that reaches pg_catalog first
      supp.referencedTypes = [
        { schema: 'private', name: 'mid', kind: 'd', base: 'time', element: null },
      ]
      expect(typed('cast_c,pg_catalog', url, JSON.stringify(supp))).toEqual({
        types: [['cast_c.text', 'time', true]],
        degraded: [],
      })
      expect(typed('pg_catalog,cast_c', url, JSON.stringify(supp)).types).toEqual([
        ['text', null, false],
      ])
    })

    it('picks the computed field of the first schema of the search path, extra search path schemas included', () => {
      const field = (extraSearchPath: string, supplementary?: string) => {
        const { fields } = shapeOf(extraSearchPath, '/cast_cases?select=label', supplementary)
        return [fields[0].pgType, fields[0].provenance]
      }
      expect(field('extensions,personal')).toEqual([
        'text',
        expect.objectContaining({ function: { schema: 'extensions', name: 'label' } }),
      ])
      expect(field('personal,extensions')).toEqual([
        'int4',
        expect.objectContaining({ function: { schema: 'personal', name: 'label' } }),
      ])
      // only the schemas of the path are searched
      expect(field('personal')[0]).toBe('int4')
      expect(field('public')[0]).toBeNull()
      expect(field('public')[1]).toMatchObject({ kind: 'unresolved' })
    })

    it('resolves a filter on a computed field the same way', () => {
      const filters = (extraSearchPath: string) => {
        const h = loaded(
          planner.load({
            ...baseInput(),
            config: { ...baseInput().config, 'db-extra-search-path': extraSearchPath },
            supplementary: wideCatalog(),
          })
        ).handle
        try {
          return ok(planner.plan(h, { method: 'GET', url: '/cast_cases?select=id&label=eq.1' }))
            .filters
        } finally {
          planner.freeCache(h)
        }
      }
      expect(filters('personal,extensions')).toMatchObject([
        { kind: 'column', column: 'label', pgType: 'int4' },
      ])
      expect(filters('extensions,personal')).toMatchObject([
        { kind: 'column', column: 'label', pgType: 'text' },
      ])
    })

    it('degrades a computed field when a schema of the path is not covered by the catalog', () => {
      const { fields, degraded } = shapeOf(
        'cast_a,extensions',
        '/cast_cases?select=label',
        supplementaryText()
      )
      expect(fields[0]).toMatchObject({ pgType: null })
      expect(degraded).toEqual(['computed-field:public.cast_cases.label'])
    })

    it('resolves a computed field whose extra arguments all have defaults like PostgreSQL', () => {
      // The request searches public, then extensions. A function whose extra arguments all have defaults is a
      // candidate for `t.name`; the first schema with a candidate decides, and two candidates in it find none.
      const field = (name: string) =>
        typed('public,extensions', `/default_arg_cases?select=${name}`)
      // public.da_default_first(t, n int DEFAULT 0) text hides extensions.da_default_first(t) integer
      expect(field('da_default_first')).toEqual({ types: [['text', null, true]], degraded: [] })
      expect(
        shapeOf('public,extensions', '/default_arg_cases?select=da_default_first').fields[0]
          .provenance
      ).toMatchObject({
        function: { schema: 'public', name: 'da_default_first' },
      })
      // public.da_exact_first(t) integer comes first, extensions has the defaulted text one
      expect(field('da_exact_first')).toEqual({ types: [['int4', null, true]], degraded: [] })
      // a required or only partly defaulted extra argument is no candidate: extensions answers
      expect(field('da_required')).toEqual({ types: [['int4', null, true]], degraded: [] })
      expect(field('da_partial')).toEqual({ types: [['int4', null, true]], degraded: [] })
      // two candidates in the schema that decides: PostgreSQL finds no column
      expect(field('da_same_schema')).toEqual({
        types: [[null, null, true]],
        degraded: ['computed-field:public.default_arg_cases.da_same_schema'],
      })
    })

    it('names a builtin array by its pg_type name, not by an alias of its element', () => {
      // public._integer is a text domain (`_integer` is no builtin: the array of int4 is `_int4`)
      expect(typed('public,extensions', '/cast_cases?select=x:id::_integer')).toEqual({
        types: [['public._integer', 'text', true]],
        degraded: [],
      })
      // a name no schema has is no type: PostgreSQL refuses `_bigint` (the array of int8 is `_int8`)
      const { types, degraded } = typed('public,extensions', '/cast_cases?select=x:id::_bigint')
      expect(types).toEqual([[null, null, true]])
      expect(degraded).toEqual(['cast-type:_bigint'])
      // the real names still are the builtin arrays
      expect(
        typed('public,extensions', '/cast_cases?select=x:id::_int8,y:id::_text,z:id::_int4').types
      ).toEqual([
        ['int8[]', null, true],
        ['text[]', null, true],
        ['int4[]', null, true],
      ])
    })

    it('finds no builtin array where the element type has none, and resolves the name through the catalog', () => {
      // `void` has no array type: public._void is a text domain, which is what `::_void` means
      expect(typed('public,extensions', '/cast_cases?select=x:id::_void')).toEqual({
        types: [['public._void', 'text', true]],
        degraded: [],
      })
      // pg_node_tree is a builtin type without an array type: `_pg_node_tree` names nothing
      expect(typed('public,extensions', '/cast_cases?select=x:id::_pg_node_tree')).toEqual({
        types: [[null, null, true]],
        degraded: ['cast-type:_pg_node_tree'],
      })
    })

    it('knows every non-pseudo builtin type of pg_catalog and the array type of those that have one', () => {
      const { types, degraded } = typed(
        'public,extensions',
        '/cast_cases?select=a:id::xid8,b:id::_xid8,c:id::aclitem,d:id::_aclitem,e:id::refcursor,f:id::pg_node_tree'
      )
      expect(types).toEqual([
        ['xid8', null, true],
        ['xid8[]', null, true],
        ['aclitem', null, true],
        ['aclitem[]', null, true],
        ['refcursor', null, true],
        ['pg_node_tree', null, true],
      ])
      expect(degraded).toEqual([])
    })

    it('leaves a computed field open when a function of the path may be variadic', () => {
      // arr_a.va_label(VARIADIC public.cast_cases[]) is text and arr_b.va_label(public.cast_cases) integer.
      // PostgreSQL expands the variadic argument to the row type, so `cast_cases.va_label` calls arr_a's on the
      // path arr_a,arr_b. The catalog does not say which function takes VARIADIC, so a function of one argument
      // that is an array of the row type decides nothing: the field is unresolved, never arr_b's integer.
      const unresolved = {
        types: [[null, null, true]],
        degraded: ['computed-field:public.cast_cases.va_label'],
      }
      expect(typed('arr_a,arr_b', '/cast_cases?select=va_label')).toEqual(unresolved)
      expect(typed('arr_a', '/cast_cases?select=va_label')).toEqual(unresolved)
      // arr_b comes first: its function is the only candidate that decides
      expect(typed('arr_b,arr_a', '/cast_cases?select=va_label')).toEqual({
        types: [['int4', null, true]],
        degraded: [],
      })
    })

    it('does not type an aggregate that a function of the search path shares its name with', () => {
      // arr_a.count(public.cast_mood) RETURNS text returns NULL: for `mood.count()` PostgreSQL prefers its exact
      // signature to the builtin count(any), so the output is not the non-null int8 of the builtin
      expect(typed('arr_a', '/cast_cases?select=mood.count()')).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
      expect(typed('arr_a', '/cast_cases?select=x:mood.count()::text')).toEqual({
        types: [['text', null, true]],
        degraded: ['aggregate:count'],
      })
      // the other aggregates and count() of the rows are not affected, and neither is a path without the function
      expect(typed('arr_a', '/cast_cases?select=count(),n.sum(),n.max()')).toEqual({
        types: [
          ['int8', null, false],
          ['int8', null, true],
          ['int4', null, true],
        ],
        degraded: [],
      })
      expect(typed('public,extensions', '/cast_cases?select=mood.count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
    })

    it('types an aggregate whose same-named functions of the search path cannot take its operand', () => {
      // arr_a.count(public.cast_mood) is no candidate for `n.count()` (n is an int4 and there is no implicit cast
      // to the enum): PostgreSQL calls the builtin count(any), a non-null int8
      expect(typed('arr_a', '/cast_cases?select=n.count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
      // the operand of the candidate, and a domain over it, still make the aggregate unresolved
      expect(typed('arr_a', '/cast_cases?select=mood_dom.count()')).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
    })

    it('leaves a domain entry without a base unresolved, not a type that ends there', () => {
      // public.cast_mood_dom is a domain over public.cast_mood; with its base dropped the entry still says `kind: d`, so
      // the chain cannot be followed and the cast function and the aggregate candidate of the enum may apply
      const supp = JSON.parse(wideCatalog())
      const entry = supp.types.find(
        (t: { schema: string; name: string }) => t.schema === 'public' && t.name === 'cast_mood_dom'
      )
      expect(entry.kind).toBe('d')
      for (const base of [null, '', ' ']) {
        entry.base = base
        const json = JSON.stringify(supp)
        expect(typed('public,extensions', '/cast_cases?select=mood_dom::text', json).types).toEqual(
          [['text', null, true]]
        )
        expect(typed('arr_a', '/cast_cases?select=mood_dom.count()', json)).toEqual({
          types: [[null, null, true]],
          degraded: ['aggregate:count'],
        })
      }
    })

    it('lets an implicit cast of the operand to the argument of a same-named function make the aggregate unresolved', () => {
      // agg_c.count(bigint) takes an integer through an implicit cast: PostgreSQL finds it as well as the builtin
      // count(any) and cannot choose (42725). A text operand has no cast to bigint and matches the builtin alone.
      expect(typed('agg_c', '/cast_cases?select=n.count()')).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
      expect(typed('agg_c', '/cast_cases?select=x:status::text.count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
    })

    /** The dump with the NOT NULL column `public.cast_cases.v` of the type `nominal`, which PostgREST reports as `colType` */
    const withColumnV = (
      supp: { types: unknown[]; functions: Array<Record<string, unknown>> },
      nominal: string,
      colType: string
    ) => {
      const dump = JSON.parse(baseInput().schema)
      dump.dbTables.find(
        ([qi]: [{ qiName: string }]) => qi.qiName === 'cast_cases'
      )[1].tableColumns.v = {
        colDefault: null,
        colDescription: null,
        colEnum: [],
        colMaxLen: null,
        colName: 'v',
        colNominalType: nominal,
        colNullable: false,
        colType,
      }
      return { supp, schema: JSON.stringify(dump) }
    }
    /**
     * The wide catalog and the dump with the NOT NULL column `public.cast_cases.v` of `public.chain_<links>`, the last of
     * `links` domains over `base` (`public.chain_<n>` is over `public.chain_<n-1>`). PostgREST reports a domain over
     * a type the catalog lists as its base type (`colType`), and a domain over any other type as itself.
     */
    const chainColumn = (links: number, base: string, reportedBase = false) => {
      const supp = JSON.parse(wideCatalog())
      for (let n = 1; n <= links; n++) {
        supp.types.push({
          schema: 'public',
          name: `chain_${n}`,
          kind: 'd',
          base: n === 1 ? base : `public.chain_${n - 1}`,
          element: null,
        })
      }
      return withColumnV(
        supp,
        `public.chain_${links}`,
        reportedBase ? base : `public.chain_${links}`
      )
    }
    /** `typed` of the request over a column of `chainColumn`, where `supp` may be changed first */
    const typedOver = (
      extraSearchPath: string,
      url: string,
      column: ReturnType<typeof chainColumn>,
      edit: (supp: { functions: Array<Record<string, unknown>> }) => void = () => undefined
    ) => {
      edit(column.supp)
      return typed(extraSearchPath, url, JSON.stringify(column.supp), column.schema)
    }
    const UNRESOLVED = { types: [[null, null, true]], degraded: ['aggregate:count'] }

    it('follows a domain chain of any length to the enum a user cast function is declared on', () => {
      // `cast_mood` has a cast function to text that returns NULL, and PostgreSQL resolves a domain to its base type
      // before it looks for a cast (find_coercion_pathway): `v::text` is NULL for a value of a chain over the enum,
      // whatever the chain is. `user_status` has no cast function: its output function is never NULL.
      const url = '/cast_cases?select=v::text'
      for (const links of [1, 8, 9, 10, 30]) {
        expect(typedOver('public,extensions', url, chainColumn(links, 'public.cast_mood'))).toEqual(
          {
            types: [['text', null, true]],
            degraded: [],
          }
        )
        expect(
          typedOver('public,extensions', url, chainColumn(links, 'public.user_status'))
        ).toEqual({
          types: [['text', null, false]],
          degraded: [],
        })
      }
    })

    it('follows a domain chain of any length to the operand a same-named function of the path takes', () => {
      // arr_a.count(public.cast_mood) RETURNS text returns NULL, and `count(v)` of a column of a chain over the enum
      // calls it, as PostgreSQL reduces a domain operand to its base type. The column is typed as the chain whatever
      // it is over, so the enum is found only by following the chain.
      const url = '/cast_cases?select=v.count()'
      for (const links of [1, 8, 9, 10, 30]) {
        expect(typedOver('arr_a', url, chainColumn(links, 'public.cast_mood'))).toEqual(UNRESOLVED)
        // the controls: a path without the function, and a chain over an enum it does not take
        expect(typedOver('public,extensions', url, chainColumn(links, 'public.cast_mood'))).toEqual(
          {
            types: [['int8', null, false]],
            degraded: [],
          }
        )
        expect(typedOver('arr_a', url, chainColumn(links, 'public.user_status'))).toEqual({
          types: [['int8', null, false]],
          degraded: [],
        })
      }
    })

    it('follows a domain chain of any length to the base type of a user function of the path', () => {
      // `personal.count(text)` takes a column of a chain over text, as in the mapper's SQL control: PostgreSQL calls
      // it for `count(v)` and it can return NULL. The dump reports the base type of this column (text), so the
      // operand has it however long the chain is; the argument's own chain is followed as well.
      const countOf = (arg: string) => (supp: { functions: Array<Record<string, unknown>> }) => {
        supp.functions = supp.functions.filter((f) => f.name !== 'count')
        supp.functions.push({
          schema: 'personal',
          name: 'count',
          returns: { kind: 'scalar', type: 'bigint', setof: false },
          argTypes: [arg],
          defaults: 0,
          outColumns: null,
          volatility: 'i',
        })
      }
      const url = '/cast_cases?select=v.count()'
      for (const links of [1, 8, 9, 10, 30]) {
        expect(
          typedOver('personal', url, chainColumn(links, 'text', true), countOf('text'))
        ).toEqual(UNRESOLVED)
        // the control: a path without the function
        expect(
          typedOver('public,extensions', url, chainColumn(links, 'text', true), countOf('text'))
        ).toEqual({ types: [['int8', null, false]], degraded: [] })
      }
      // a function over the chain itself, with the chain as the operand
      for (const links of [1, 8, 9, 10, 30]) {
        expect(
          typedOver(
            'personal',
            url,
            chainColumn(links, 'text', true),
            countOf(`public.chain_${links}`)
          )
        ).toEqual(UNRESOLVED)
      }
    })

    /**
     * The wide catalog and the dump with the NOT NULL column `public.cast_cases.v` of `public.outer_d`, a domain over
     * `private.mid`, which `private` (a schema the catalog does not cover) holds. `private.mid` is a domain over `base`
     * and the catalog lists it where its acquisition does: in `referencedTypes`, which `types` does not carry. With
     * `column` the column has the type `private.mid` itself. `referenced` replaces what `referencedTypes` and
     * `referencedEnums` list.
     */
    const crossSchema = (
      base: string,
      referenced: { types?: unknown[]; enums?: unknown[] } = {},
      column: 'public.outer_d' | 'private.mid' = 'public.outer_d'
    ) => {
      const supp = JSON.parse(wideCatalog())
      supp.types.push({
        schema: 'public',
        name: 'outer_d',
        kind: 'd',
        base: 'private.mid',
        element: null,
      })
      supp.referencedTypes = referenced.types ?? [
        { schema: 'private', name: 'mid', kind: 'd', base, element: null },
      ]
      if (referenced.enums) supp.referencedEnums = referenced.enums
      return withColumnV(supp, column, column)
    }

    it('follows a domain chain through a schema the catalog does not cover', () => {
      // public.outer_d -> private.mid -> public.cast_mood: `private.mid` is in `referencedTypes`, not in `types`.
      // PostgreSQL resolves the domain to the enum before it looks for a cast, so `v::text` calls the NULL-returning
      // cast function of the enum, and `v.count()` calls arr_a.count(public.cast_mood), which returns NULL too.
      const text = '/cast_cases?select=v::text'
      const count = '/cast_cases?select=v.count()'
      for (const column of ['public.outer_d', 'private.mid'] as const) {
        expect(
          typedOver('public,extensions', text, crossSchema('public.cast_mood', {}, column))
        ).toEqual({
          types: [['text', null, true]],
          degraded: [],
        })
        expect(typedOver('arr_a', count, crossSchema('public.cast_mood', {}, column))).toEqual(
          UNRESOLVED
        )
        // the controls: an enum with no cast function and no function of the path that takes it
        expect(
          typedOver('public,extensions', text, crossSchema('public.user_status', {}, column))
        ).toEqual({
          types: [['text', null, false]],
          degraded: [],
        })
        expect(typedOver('arr_a', count, crossSchema('public.user_status', {}, column))).toEqual({
          types: [['int8', null, false]],
          degraded: [],
        })
        expect(
          typedOver('public,extensions', count, crossSchema('public.cast_mood', {}, column))
        ).toEqual({
          types: [['int8', null, false]],
          degraded: [],
        })
      }
    })

    it('does not put the types a chain passes through on the search path', () => {
      // `private` is on the search path and the catalog does not cover it: a cast to `mid` is still open, whatever
      // `referencedTypes` lists, as it is without the list
      const url = '/cast_cases?select=v::mid'
      expect(typedOver('private', url, crossSchema('public.cast_mood'))).toEqual(
        typedOver('private', url, crossSchema('public.cast_mood', { types: [] }))
      )
    })

    it('leaves a chain unresolved when a link is described by neither types nor referencedTypes', () => {
      // `private.mid` is in no list: public.outer_d may be over a domain over the enum, so the cast and the aggregate
      // are not typed as those of a chain that ends there. The column of the type `private.mid` itself is the same:
      // the dump names the type, which does not say that it is no domain.
      const absent = { types: [] }
      for (const column of ['public.outer_d', 'private.mid'] as const) {
        expect(
          typedOver(
            'public,extensions',
            '/cast_cases?select=v::text',
            crossSchema('public.cast_mood', absent, column)
          )
        ).toEqual({ types: [['text', null, true]], degraded: [] })
        expect(
          typedOver(
            'arr_a',
            '/cast_cases?select=v.count()',
            crossSchema('public.cast_mood', absent, column)
          )
        ).toEqual(UNRESOLVED)
        // a candidate of the path is what the aggregate cannot be sure of: without one it is the builtin
        expect(
          typedOver(
            'public,extensions',
            '/cast_cases?select=v.count()',
            crossSchema('public.cast_mood', absent, column)
          )
        ).toEqual({ types: [['int8', null, false]], degraded: [] })
        // the same for a link past the one listed: private.mid is over private.next, which neither list has
        expect(
          typedOver(
            'public,extensions',
            '/cast_cases?select=v::text',
            crossSchema('private.next', {}, column)
          )
        ).toEqual({ types: [['text', null, true]], degraded: [] })
      }
    })

    it('leaves a chain that leaves the covered schemas unresolved when the catalog has neither referenced section', () => {
      // a snapshot taken before referencedTypes and referencedEnums existed: nothing outside the covered schemas is
      // described, so no chain that leaves them is known to end where the dump says
      for (const column of ['public.outer_d', 'private.mid'] as const) {
        const edit = (supp: object) => {
          delete (supp as Record<string, unknown>).referencedTypes
          delete (supp as Record<string, unknown>).referencedEnums
        }
        expect(
          typedOver(
            'public,extensions',
            '/cast_cases?select=v::text',
            crossSchema('public.cast_mood', {}, column),
            edit
          )
        ).toEqual({ types: [['text', null, true]], degraded: [] })
        expect(
          typedOver(
            'arr_a',
            '/cast_cases?select=v.count()',
            crossSchema('public.cast_mood', {}, column),
            edit
          )
        ).toEqual(UNRESOLVED)
      }
    })

    it('ends a chain at an enum outside the covered schemas that referencedEnums lists', () => {
      // public.outer_d -> private.mid -> private.mood: the enum has no cast function, so the cast keeps NOT NULL
      const enums = [{ schema: 'private', name: 'mood', labels: ['a'] }]
      expect(
        typedOver(
          'public,extensions',
          '/cast_cases?select=v::text',
          crossSchema('private.mood', {
            enums,
            types: [
              { schema: 'private', name: 'mid', kind: 'd', base: 'private.mood', element: null },
            ],
          })
        )
      ).toEqual({ types: [['text', null, false]], degraded: [] })
    })

    it('leaves an aggregate over a domain parameter and another integer operand unresolved', () => {
      // PostgreSQL does not choose between personal.count(public.chain_<n>) and the builtin count(any) for a bigint
      // operand (42725: input domains are reduced, and a domain parameter is never preferred), so the request fails;
      // the aggregate is not typed as the builtin whatever the chain is.
      const bigintOperand = '/cast_cases?select=x:n::bigint.count()'
      for (const links of [1, 3, 8, 9, 30]) {
        const column = chainColumn(links, 'bigint', true)
        const edit = (supp: { functions: Array<Record<string, unknown>> }) => {
          supp.functions = supp.functions.filter((f) => f.name !== 'count')
          supp.functions.push({
            schema: 'personal',
            name: 'count',
            returns: { kind: 'scalar', type: 'bigint', setof: false },
            argTypes: [`public.chain_${links}`],
            defaults: 0,
            outColumns: null,
            volatility: 'i',
          })
        }
        expect(typedOver('personal', bigintOperand, column, edit)).toEqual(UNRESOLVED)
      }
      // the control: a path without the function
      expect(
        typedOver('public,extensions', bigintOperand, chainColumn(3, 'bigint', true)).degraded
      ).toEqual([])
    })

    it('does not type an aggregate that a user aggregate of the search path shares its name with', () => {
      // agg_a.count(public.user_status) is an aggregate, which the functions of the catalog leave out: PostgreSQL
      // prefers it to the builtin count(any) for `status.count()`, and its result is a nullable text
      expect(typed('agg_a', '/cast_cases?select=status.count()')).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
      // another operand still has the builtin, and so does a path without the aggregate
      expect(typed('agg_a', '/cast_cases?select=n.count(),count()')).toEqual({
        types: [
          ['int8', null, false],
          ['int8', null, false],
        ],
        degraded: [],
      })
      expect(typed('public,extensions', '/cast_cases?select=status.count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
      // a bare `count` is count(*), which reads no argument: the user aggregate does not apply
      expect(typed('agg_a', '/cast_cases?select=count')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
    })

    it('does not type a bare count when an aggregate of the path takes the row of its table', () => {
      // `users.count` is count(users), the whole-row call: agg_b.count(public.users) is an aggregate for it, and wins
      // over the builtin count(any) on an exact match; its transition function returns NULL
      expect(typed('agg_b', '/users?select=count')).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
      expect(typed('agg_b', '/users?select=n:count,username')).toMatchObject({
        types: [
          [null, null, true],
          ['text', null, false],
        ],
      })
      // a path without it, and one whose aggregate takes another type, keep the proof; so does the count of the rows
      for (const path of ['public,extensions', 'agg_a']) {
        expect(typed(path, '/users?select=count')).toEqual({
          types: [['int8', null, false]],
          degraded: [],
        })
      }
      expect(typed('agg_b', '/users?select=count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
    })

    it('checks the count of a spread over the whole row of its parent against the aggregates taking that row', () => {
      // `...users(count())` is COUNT(users_1): an aggregate over the row of public.users, and agg_b.count(public.users)
      // is a user aggregate for it. count(*) of the rows reads no argument, and it stays the builtin.
      const spread = '/messages?select=...users(count())'
      const spreadOf = (extraSearchPath: string, url: string) => {
        const h = loaded(
          planner.load({
            ...baseInput(),
            config: { ...baseInput().config, 'db-extra-search-path': extraSearchPath },
            supplementary: wideCatalog(),
          })
        ).handle
        try {
          const p = ok(planner.plan(h, { method: 'GET', url }))
          return {
            types: (p.shape?.embeds[0]?.shape.fields ?? []).map((f) => [
              f.pgType,
              f.baseType ?? null,
              f.nullable,
            ]),
            degraded: p.degraded,
          }
        } finally {
          planner.freeCache(h)
        }
      }
      expect(spreadOf('agg_b', spread)).toEqual({
        types: [[null, null, true]],
        degraded: ['aggregate:count'],
      })
      expect(spreadOf('public,extensions', spread)).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
      // agg_a.count takes a user_status, not the row of users
      expect(spreadOf('agg_a', spread)).toEqual({ types: [['int8', null, false]], degraded: [] })
      // count() of the rows of the request itself is count(*), whatever the search path holds
      expect(typed('agg_b', '/messages?select=count()')).toEqual({
        types: [['int8', null, false]],
        degraded: [],
      })
    })

    it('resolves _name to the array type of the first schema of the path that has it', () => {
      // arr_a.d is a text domain, arr_b._d an integer domain named like the array type of arr_a.d: on the path
      // arr_a,arr_b PostgreSQL reads `_d` as arr_a._d, the array of arr_a.d
      expect(typed('arr_a,arr_b', '/cast_cases?select=x:id::_d')).toEqual({
        types: [['arr_a.d[]', null, true]],
        degraded: [],
      })
      expect(typed('arr_b,arr_a', '/cast_cases?select=x:id::_d')).toEqual({
        types: [['arr_b._d', 'int4', true]],
        degraded: [],
      })
      // the array of a builtin and of a user type of a schema without a competing name
      expect(
        typed('arr_a,arr_b', '/cast_cases?select=x:id::_int4,y:id::_user_status').types
      ).toEqual([
        ['int4[]', null, true],
        ['public.user_status[]', null, true],
      ])
    })

    it('does not pick a later schema for an array name when a schema of the path is not covered', () => {
      // supplementary.json does not cover arr_a: arr_a._d may exist
      expect(typed('arr_a,arr_b', '/cast_cases?select=x:id::_d', supplementaryText())).toEqual({
        types: [[null, null, true]],
        degraded: ['cast-type:_d'],
      })
    })

    it('does not read an enum named _name as the array of name when a routine returns it', () => {
      // und_a._mood is an enum and und_b.mood an integer domain: the dump names the return type of
      // personal.underscore_mood by its pg_type name, `_mood`. On the path und_a,und_b PostgreSQL reads `::mood`
      // as und_b.mood, and a routine returning und_a._mood must not register a type und_a.mood before it.
      const dump = JSON.parse(readFileSync(join(fixtures, 'dump-schema.json'), 'utf8'))
      dump.dbRoutines.push([
        { qiName: 'underscore_mood', qiSchema: 'personal' },
        [
          {
            pdDescription: null,
            pdFuncSettings: [],
            pdHasVariadic: false,
            pdIsoLvl: null,
            pdName: 'underscore_mood',
            pdParams: [],
            pdReturnType: {
              tag: 'Single',
              contents: { tag: 'Scalar', contents: { qiName: '_mood', qiSchema: 'und_a' } },
            },
            pdSchema: 'personal',
            pdVolatility: 'Stable',
          },
        ],
      ])
      const h = loaded(
        planner.load({
          ...baseInput(),
          schema: JSON.stringify(dump),
          config: { ...baseInput().config, 'db-extra-search-path': 'und_a,und_b' },
          supplementary: wideCatalog(),
        })
      ).handle
      try {
        const p = ok(planner.plan(h, { method: 'GET', url: '/cast_cases?select=x:id::mood' }))
        expect(p.shape?.fields.map((f) => [f.pgType, f.baseType ?? null])).toEqual([
          ['und_b.mood', 'int4'],
        ])
        expect(p.degraded).toEqual([])
      } finally {
        planner.freeCache(h)
      }
    })

    it('resolves a computed field to a function that belongs to an extension', () => {
      // ext_owned.ext_label (text) is a member of the lo extension, personal.ext_label (integer) is not: the
      // catalog does not leave the first out, PostgreSQL calls the first of the path
      const field = (extraSearchPath: string) => {
        const { fields, degraded } = shapeOf(extraSearchPath, '/ext_label_cases?select=ext_label')
        return [fields[0].pgType, fields[0].provenance, degraded]
      }
      expect(field('ext_owned,personal')).toEqual([
        'text',
        expect.objectContaining({ function: { schema: 'ext_owned', name: 'ext_label' } }),
        [],
      ])
      expect(field('personal,ext_owned')).toEqual([
        'int4',
        expect.objectContaining({ function: { schema: 'personal', name: 'ext_label' } }),
        [],
      ])
    })

    it('lists a member of an extension whose extra arguments all have defaults', () => {
      // ext_owned.ext_defaulted(t, n int DEFAULT 0) is a candidate for `t.ext_defaulted` like a function of one argument
      const field = (extraSearchPath: string) =>
        shapeOf(extraSearchPath, '/ext_label_cases?select=ext_defaulted').fields[0].pgType
      expect(field('ext_owned,personal')).toBe('text')
      expect(field('personal,ext_owned')).toBe('int4')
    })

    it('leaves a computed field open when a function of an extension may be variadic', () => {
      // ext_owned.ext_va_label(VARIADIC public.ext_label_cases[]) is a member of the lo extension and personal's is a
      // plain function of the row type: on the path ext_owned,personal PostgreSQL calls the first, so the catalog
      // must list it for the field to be open rather than personal's integer
      const field = (extraSearchPath: string) => {
        const { fields, degraded } = shapeOf(
          extraSearchPath,
          '/ext_label_cases?select=ext_va_label'
        )
        return [fields[0].pgType, degraded]
      }
      expect(field('ext_owned,personal')).toEqual([
        null,
        ['computed-field:public.ext_label_cases.ext_va_label'],
      ])
      expect(field('personal,ext_owned')).toEqual(['int4', []])
    })

    it('knows the base of a domain whose name needs quotes', () => {
      // public."Amount" is a domain over integer; format_type spells it with quotes
      const p = ok(
        planner.plan(catalog, {
          method: 'GET',
          url: '/quoted_amounts?select=amt,amount,s:amount.sum(),a:amount.avg(),t:amt.sum(),u:amt.avg()',
        })
      )
      expect(p.shape?.fields.map((f) => [f.pgType, f.baseType ?? null])).toEqual([
        ['public."Amount"', 'int4'],
        ['public."Amount"', 'int4'],
        ['int8', null],
        ['numeric', null],
        ['int8', null],
        ['numeric', null],
      ])
    })

    it('knows the base of a domain that only a computed field returns', () => {
      const p = ok(
        planner.plan(catalog, {
          method: 'GET',
          url: '/domain_items?select=return_only,t:return_only.sum()',
        })
      )
      expect(p.shape?.fields.map((f) => [f.pgType, f.baseType ?? null])).toEqual([
        ['public.return_only_amount', 'int4'],
        ['int8', null],
      ])
    })
  })

  describe('summary output names', () => {
    it('names aggregates the way PostgreSQL and the shape do', () => {
      const p = ok(
        planner.plan(catalog, {
          method: 'GET',
          url: '/inference_cases?select=price.sum(),count(),a:price.avg(),id,id.count(),optional_payload->>x',
        })
      )
      expect(p.select.map((s) => s.outputName)).toEqual(['sum', 'count', 'a', 'id', 'count', 'x'])
      expect(p.select.map((s) => s.outputName)).toEqual(p.shape?.fields.map((f) => f.name))
      const embedded = ok(
        planner.plan(catalog, { method: 'GET', url: '/users?select=username,messages(id.count())' })
      )
      expect(embedded.embeds[0].select.map((s) => s.outputName)).toEqual(['count'])
    })
  })

  it('throws when the wasm file is missing', async () => {
    await expect(loadPlanner({ wasmPath: '/nonexistent.wasm' })).rejects.toThrow(
      'nx build:wasm postgrest-planner'
    )
  })
})
