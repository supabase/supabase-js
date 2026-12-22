import type { ResultShape, ShapeEmbed, ShapeField } from '@supabase/postgrest-planner'
import {
  createSelectsContext,
  printOperands,
  printRpcEntry,
  printSelects,
  type CallPlan,
  type SelectsContext,
} from '../src'
import { columnKey } from '../src/keys'
import { PrintedOverrides } from '../src/printer/overrides'
import { column, supplementary, table } from './support/printer'

/** Error and raw entries never read the database, so the printer's ordering rules need no context but the overrides. */
const context = { overrides: new PrintedOverrides('./supabase.overrides.js', []) } as SelectsContext

describe('printSelects', () => {
  it('prints nothing without entries', () => {
    expect(printSelects(context, [])).toBe('')
  })

  it('sorts entries by key and keeps the first of a duplicated key', () => {
    const text = printSelects(context, [
      { key: 'r|public|users|b', error: 'second' },
      { key: 'r|public|users|a', error: 'first' },
      { key: 'r|public|users|b', error: 'dropped' },
    ])
    expect(text).toBe(
      [
        '  interface SupabaseSelects {',
        "    'r|public|users|a': {",
        '      error: "first"',
        '    }',
        "    'r|public|users|b': {",
        '      error: "second"',
        '    }',
        '  }',
      ].join('\n')
    )
  })

  it('prints a raw entry body as given: the place RPC calls entries plug into', () => {
    const text = printSelects(context, [
      { key: 'c|public|f|{}', body: '      calls: { kind: "raw" }' },
    ])
    expect(text).toContain('\'c|public|f|{}\': {\n      calls: { kind: "raw" }\n    }')
  })

  it('escapes quotes in keys and error messages', () => {
    const text = printSelects(context, [{ key: "r|public|users|data->>'a'", error: 'it\'s "bad"' }])
    expect(text).toContain("'r|public|users|data->>\\'a\\'': {")
    expect(text).toContain('error: "it\'s \\"bad\\""')
  })
})

describe('the rows of a planned entry', () => {
  const plain = (
    relation: string,
    name: string,
    pgType: string,
    nullable: boolean
  ): ShapeField => ({
    name,
    pgType,
    nullable,
    provenance: { kind: 'plain', source: { schema: 'public', relation, column: name } },
  })
  const embed = (
    name: string,
    relation: string,
    cardinality: 'one' | 'many',
    nullable: boolean,
    shape: ResultShape
  ): ShapeEmbed => ({
    name,
    alias: null,
    key: name,
    spread: false,
    empty: false,
    path: [name],
    outputs: [[name]],
    join: 'left',
    cardinality,
    relationship: null,
    target: { schema: 'public', name: relation, kind: 'table' },
    nullable,
    reason: 'array',
    fkProven: false,
    shape,
  })
  const shapeOf = (
    relation: string,
    fields: ShapeField[],
    embeds: ShapeEmbed[] = []
  ): ResultShape => ({
    relation: { schema: 'public', name: relation },
    fields,
    embeds,
  })

  const context = createSelectsContext({
    supplementary: supplementary({
      relations: [
        table('public', 'books', [column('id', 'integer', 1)]),
        table('public', 'authors', [column('id', 'integer', 1), column('settings', 'jsonb', 2)]),
      ],
    }),
    plans: new Map(),
    traces: new Map(),
    // a column value that is an object literal
    jsonSchemas: new Map([
      [
        columnKey({ schema: 'public', relation: 'authors', column: 'settings' }),
        '{ theme: string }',
      ],
    ]),
  })
  const authors = shapeOf('authors', [
    plain('authors', 'id', 'int4', false),
    plain('authors', 'settings', 'jsonb', true),
  ])
  const books = shapeOf(
    'books',
    [plain('books', 'id', 'int4', false)],
    [
      embed('author', 'authors', 'one', false, authors),
      embed('editor', 'authors', 'one', true, authors),
      embed('chapters', 'authors', 'many', false, authors),
    ]
  )

  it('wraps the row, a nested embed, an array embed and a nullable embed, and not the value of a column', () => {
    const text = printSelects(context, [{ key: 'r|public|books|*', shape: books }])
    const row = /row: (.*)\n/.exec(text)?.[1]
    const settings = 'settings: { theme: string } | null'
    const author = `PgrstObject<{ id: number; ${settings} }>`
    expect(row).toBe(
      `PgrstObject<{ id: number; author: ${author}; editor: ${author} | null; chapters: ${author}[] }>`
    )
  })

  it('wraps an empty row', () => {
    const text = printSelects(context, [{ key: 'r|public|books|x', shape: shapeOf('books', []) }])
    expect(text).toContain('row: PgrstObject<{}>\n')
  })

  it('inherits the base of the builder in every planned entry', () => {
    const text = printSelects(context, [
      { key: 'r|public|books|*', shape: books },
      { key: 'w|public|books|id', shape: shapeOf('books', [plain('books', 'id', 'int4', false)]) },
    ])
    expect(text.match(/^ {6}row: .*\n {6}base: 'inherit'\n {6}sources: /gm)).toHaveLength(2)
  })
})

describe('the rows of an rpc call', () => {
  const context = createSelectsContext({
    supplementary: supplementary({}),
    plans: new Map(),
    traces: new Map(),
    jsonSchemas: new Map(),
  })
  const field = (name: string, pgType: string): ShapeField => ({
    name,
    pgType,
    nullable: false,
    provenance: { kind: 'aggregate', function: 'count', of: null },
  })
  const rowset = (names: string[]): CallPlan => ({
    form: 'rowset',
    shape: {
      relation: { schema: 'pg_catalog', name: 'record' },
      fields: names.map((n) => field(n, 'int4')),
      embeds: [],
    },
    rpc: null,
    routine: null,
    filters: [],
    degraded: [],
  })

  it('wraps the row and the row of the source, whose base the call keeps to itself', () => {
    const entry = printRpcEntry(context, 'f|public|f|a', 'a', [
      {
        keys: [],
        method: 'POST',
        outcome: { plan: rowset(['a']) },
        star: { plan: rowset(['a', 'b']) },
      },
    ])
    expect(entry?.body).toContain('row: PgrstObject<{ a: number }>\n')
    expect(entry?.body).toContain(
      'source: { row: PgrstObject<{ a: number; b: number }>; sources: {} }'
    )
    expect(entry?.body).not.toContain('base:')
  })

  it('wraps the row of a call that selects everything', () => {
    const entry = printRpcEntry(context, 'f|public|f|*', '*', [
      { keys: [], method: 'POST', outcome: { plan: rowset(['a']) } },
    ])
    expect(entry?.body).toContain('row: PgrstObject<{ a: number }>\n')
    expect(entry?.body).toContain('source: { row: PgrstObject<{ a: number }>; sources: {} }')
  })
})

describe('a computed relationship that returns a table of another schema than the request', () => {
  // `public.related(public.users) returns setof <schema>.messages`: upstream finds the keys and the computed
  // relationships under the rows by (the request's schema, `messages`), so for a table of another schema the trace of
  // the function does not speak for what the planner proved
  const field = (schema: string, name: string): ShapeField => ({
    name,
    pgType: 'int4',
    nullable: true,
    reason: 'function-rows',
    provenance: {
      kind: 'plain',
      functionRows: true,
      source: { schema, relation: 'messages', column: name },
    },
  })
  const relation = (name: string, schema = 'public') => ({ schema, name })
  const embedOf = (
    name: string,
    over: Partial<ShapeEmbed> & { shape: ResultShape; target: ShapeEmbed['target'] }
  ): ShapeEmbed => ({
    name,
    alias: null,
    key: name,
    spread: false,
    empty: false,
    path: [name],
    outputs: [[name]],
    join: 'left',
    cardinality: 'one',
    relationship: null,
    nullable: true,
    reason: 'function-rows',
    fkProven: true,
    ...over,
  })

  /** `public.<name>(<argType>) returns setof <returns>`, a SQL function */
  const routine = (name: string, argType: string, returns: string) => ({
    schema: 'public',
    name,
    signature: `public.${name}(${argType})`,
    argTypes: [argType],
    volatility: 's',
    returns: { kind: 'composite' as const, setof: true, type: returns },
    outColumns: null,
    language: 'sql',
    source: null,
    argNames: ['a'],
    argModes: ['in' as const],
    nullDefaults: [false],
    strict: false,
    defaults: 0,
    searchPath: null,
  })

  function printedRow(returned: string): string {
    const messages = (name: string): ShapeField => field(returned, name)
    const context = createSelectsContext({
      supplementary: supplementary({
        functions: [
          routine('related', 'public.users', `${returned}.messages`),
          routine('message_channel', `${returned}.messages`, 'public.channels'),
        ],
        relations: [
          table('public', 'users', [column('id', 'integer', 1)]),
          table(returned, 'messages', [
            column('id', 'integer', 1),
            column('channel_id', 'integer', 2),
          ]),
          table('public', 'channels', [column('id', 'integer', 1)]),
        ],
      }),
      plans: new Map(),
      traces: new Map(),
      jsonSchemas: new Map(),
      functions: new Map([
        [
          'public.related(public.users)',
          {
            signature: 'public.related(public.users)',
            setof: true,
            snapshot: true,
            adaptation: 'positional',
            columns: [
              {
                ordinal: 1,
                name: 'id',
                column: {
                  nullable: false,
                  source: { schema: returned, relation: 'messages', column: 'id' },
                },
              },
              {
                ordinal: 2,
                name: 'channel_id',
                column: {
                  nullable: false,
                  source: { schema: returned, relation: 'messages', column: 'channel_id' },
                },
              },
            ],
          },
        ],
        [
          // the one the trace would take for a parent of the returned table, were it matched by its schema
          `public.message_channel(${returned}.messages)`,
          {
            signature: `public.message_channel(${returned}.messages)`,
            setof: true,
            snapshot: true,
            adaptation: 'positional',
            columns: [
              {
                ordinal: 1,
                name: 'id',
                column: {
                  nullable: false,
                  source: { schema: 'public', relation: 'channels', column: 'id' },
                },
              },
            ],
          },
        ],
      ]),
    })
    const channels = shapeOfRelation('channels', [
      {
        ...field('public', 'id'),
        provenance: {
          kind: 'plain',
          source: { schema: 'public', relation: 'channels', column: 'id' },
        },
        nullable: false,
        reason: undefined,
      },
    ])
    const channelEmbed = embedOf('channels', {
      target: { schema: 'public', name: 'channels', kind: 'table' },
      relationship: {
        kind: 'm2o',
        fkSide: 'origin',
        constraint: 'messages_channel_id_fkey',
        columns: [{ from: 'channel_id', to: 'id' }],
        junction: null,
        function: null,
      },
      shape: channels,
    })
    const computedChannel = embedOf('message_channel', {
      target: { schema: 'public', name: 'channels', kind: 'function' },
      cardinality: 'many',
      nullable: false,
      reason: 'array',
      fkProven: false,
      relationship: {
        kind: 'computed',
        fkSide: null,
        constraint: null,
        columns: [],
        junction: null,
        function: { schema: 'public', name: 'message_channel' },
      },
      shape: shapeOfRelation('channels', [
        {
          ...field('public', 'id'),
          provenance: {
            kind: 'plain',
            functionRows: true,
            source: { schema: 'public', relation: 'channels', column: 'id' },
          },
        },
      ]),
    })
    const related = embedOf('related', {
      target: { schema: returned, name: 'messages', kind: 'function' },
      cardinality: 'many',
      nullable: false,
      reason: 'array',
      fkProven: false,
      relationship: {
        kind: 'computed',
        fkSide: null,
        constraint: null,
        columns: [],
        junction: null,
        function: { schema: 'public', name: 'related' },
      },
      shape: {
        relation: relation('messages', returned),
        fields: [messages('id')],
        embeds: [channelEmbed, computedChannel],
      },
    })
    const text = printSelects(context, [
      {
        key: 'r|public|users|id,related(id,channels(id),message_channel(id))',
        shape: shapeOfRelation(
          'users',
          [
            {
              ...field('public', 'id'),
              provenance: {
                kind: 'plain',
                source: { schema: 'public', relation: 'users', column: 'id' },
              },
              nullable: false,
              reason: undefined,
            },
          ],
          [related]
        ),
      },
    ])
    return /row: (.*)\n/.exec(text)![1]!
  }

  function shapeOfRelation(
    name: string,
    fields: ShapeField[],
    embeds: ShapeEmbed[] = []
  ): ResultShape {
    return { relation: relation(name), fields, embeds }
  }

  it('restores the key and traces the function of a table of the request schema', () => {
    const row = printedRow('public')
    // the key is on a stored column of `public.messages`, and so is the overload the parent row selects
    expect(row).toContain('channels: PgrstObject<{ id: number }>;')
    expect(row).toContain('message_channel: PgrstObject<{ id: number }>[]')
  })

  it('leaves the embed nullable and the nested function untraced for a table of another schema', () => {
    const row = printedRow('archive')
    expect(row).toMatch(/channels: PgrstObject<\{[^}]*\}> \| null/)
    expect(row).toContain('message_channel: PgrstObject<{ id: number | null }>[]')
  })
})

describe('printOperands on a set-returning computed field', () => {
  // the planner's reason names the function as stored: a quoted name may hold spaces
  const unresolved = (column: string, name: string) => ({
    plan: {
      form: null,
      shape: null,
      rpc: null,
      routine: null,
      degraded: [],
      filters: [
        {
          kind: 'column' as const,
          embed: [],
          column,
          jsonPath: [],
          pgType: null,
          nullable: true,
          provenance: {
            kind: 'unresolved' as const,
            reason: `function public.${name} returns a set`,
          },
          logic: [],
        },
      ],
    },
  })

  it('accepts it as an order column, whatever the function is named, and rejects it as a filter', () => {
    const outcome = unresolved('rank values', 'rank values')
    const text = printOperands(context, [
      {
        key: 'order|r|public|messages|id|rank values',
        operand: 'rank values',
        outcome,
        order: true,
      },
      { key: 'r|public|messages|id|rank values', operand: 'rank values', outcome },
    ])
    expect(text).toContain("'order|r|public|messages|id|rank values': { ok: true }")
    expect(text).toContain(
      '\'r|public|messages|id|rank values\': { error: "unresolved filter `rank values`: function public.rank values returns a set" }'
    )
  })
})

describe('printRpcEntry on the calls of a signature', () => {
  const signature = { allowed: ['a', 'b', 'id'], body: false }
  const body = { allowed: [''], body: true }
  // the two ends of the signature, planned alone, then the answers they got
  const ends = (method: 'GET' | 'POST', low: string, high = low) => [
    { keys: ['id'], method, outcome: { error: low }, signature },
    { keys: ['a', 'b', 'id'], method, outcome: { error: high }, signature },
  ]
  const printed = (calls: Parameters<typeof printRpcEntry>[3]) =>
    printRpcEntry(context, 'f|public|f|*', '*', calls)!.body

  it('prints the ends that agree as one call, whatever the keys between them', () => {
    expect(printed(ends('POST', 'same'))).toBe(
      [
        '      calls: [',
        '        {',
        "          allowed: 'a' | 'b' | 'id'",
        "          method: 'POST'",
        '          error: "same"',
        '        },',
        '      ]',
      ].join('\n')
    )
  })

  it('keeps the ends as the key sets they are when their answers differ', () => {
    const text = printed(ends('POST', 'low', 'high'))
    expect(text).not.toContain('allowed:')
    expect(text).toContain("keys: 'a' | 'b' | 'id'")
    expect(text).toContain("keys: 'id'")
  })

  it('collapses each method on its own, after the calls that name their keys', () => {
    const text = printed([
      ...ends('POST', 'post'),
      ...ends('GET', 'get'),
      { keys: ['nope'], method: 'POST', outcome: { error: 'named' } },
    ])
    expect(text.match(/allowed: 'a' \| 'b' \| 'id'/g)).toHaveLength(2)
    expect(text.indexOf("keys: 'nope'")).toBeLessThan(text.indexOf('allowed:'))
    expect(text.indexOf("method: 'GET'")).toBeLessThan(text.lastIndexOf("method: 'POST'"))
  })

  it('prints a POST body overload as taking any keys, and drops the named POST calls it answers the same', () => {
    const text = printed([
      { keys: [''], method: 'POST', outcome: { error: 'x' }, signature: body },
      { keys: ['a'], method: 'POST', outcome: { error: 'x' } },
      { keys: ['a'], method: 'GET', outcome: { error: 'get' } },
    ])
    expect(text).toContain('allowed: string')
    expect(text.match(/method: 'POST'/g)).toHaveLength(1)
    expect(text).toContain("keys: 'a'")
    expect(text).toContain("method: 'GET'")
  })
})
