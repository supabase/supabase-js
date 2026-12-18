import { createTracer, type CatalogRelation, type TraceCatalog, type Tracer } from '../src'

/**
 * A selected expression and a grouping item are matched by their trees, every cast as written: no cast is dropped as an
 * identity and no type modifier is normalised, so two items that differ in a cast, a USING column against either side's
 * column, and anything unresolved are of unknown identity, which proves nothing and refuses nothing. Under GROUPING SETS,
 * ROLLUP and CUBE a NULL a set makes (an item some set omits, read directly or through a conversion that keeps NULL and a
 * strict operator, or the NULL of a join made below the grouping) refuses a declaration only where every SELECT between
 * the grouping and the output is a plain projection, one that cannot remove a row; a COALESCE or a CASE over grouped
 * columns is a NULL that may be made, which a declaration may remove.
 */
// `items` has the primary key `id`, so the statements below are the ones PostgreSQL accepts
const col = (name: string, type: string, notNull = false) => ({ name, notNull, type })
const items: CatalogRelation = {
  schema: 'public',
  name: 'items',
  kind: 'table',
  columns: [
    col('id', 'bigint', true),
    col('name', 'text'),
    col('price', 'numeric(10,2)', true),
    col('status', 'public.user_status'),
    col('tag', 'character varying(10)'),
  ],
}
// `notes` has two NOT NULL columns, `counts` stands for a materialized view (its contents are not followed) and `computed`
// is a view whose enum column is computed
const notes: CatalogRelation = {
  schema: 'public',
  name: 'notes',
  kind: 'table',
  columns: [
    col('id', 'bigint', true),
    col('account_id', 'bigint', true),
    col('body', 'text', true),
  ],
}
const stamps: CatalogRelation = {
  schema: 'public',
  name: 'stamps',
  kind: 'table',
  columns: [
    col('id', 'bigint', true),
    col('at', 'timestamp(3) without time zone'),
    col('scaled', 'numeric(10,-2)'),
    col('names', 'text[]'),
  ],
}
const counts: CatalogRelation = {
  schema: 'public',
  name: 'counts',
  kind: 'other',
  columns: [col('status', 'public.user_status'), col('total', 'integer')],
}
const computed: CatalogRelation = {
  schema: 'public',
  name: 'computed',
  kind: 'view',
  columns: [col('id', 'bigint'), col('status', 'public.user_status')],
  definition:
    "SELECT items.id, COALESCE(items.status, 'ONLINE'::public.user_status) AS status FROM public.items;",
}
const catalog: TraceCatalog = {
  relations: [items, notes, stamps, counts, computed],
  searchPath: ['public'],
}

let tracer: Tracer
beforeAll(async () => {
  tracer = await createTracer()
})

/** The columns as `name:nn`, `name:null` (a NULL that may be there) or `name:null!` (one the query makes). */
async function columns(
  sql: string,
  names: string[],
  of: TraceCatalog = catalog
): Promise<string[]> {
  const result = await tracer.trace({ sql, columns: names, catalog: of })
  expect(result.error).toBeUndefined()
  return result.columns.map(
    (c, i) => `${names[i]}:${c.nullable ? 'null' : 'nn'}${c.queryNull ? '!' : ''}`
  )
}

describe('two grouping items are one only when their trees are equal, a cast as written (c25a: B25 F1, F2, F3)', () => {
  // PostgreSQL drops a cast to the type a value has and converts an operand where an operator needs it, so two items that
  // differ in a cast may be one. The tracer compares every cast as written, never drops one and never normalises a type
  // modifier: such a pair is of unknown identity, which proves nothing and refuses nothing (an accepted limit)
  const proof = (a: string, b: string) =>
    columns(`select ${a} as k, count(*) as n from items group by ${b}, rollup (${a})`, ['k', 'n'])
  const refusal = (a: string, b: string) =>
    columns(`select ${a} as k, count(*) as n from items group by rollup (${b})`, ['k', 'n'])

  it('proves and refuses an item that is the very tree of the other, whatever the casts in it', async () => {
    for (const same of [
      'id',
      'id::text',
      'price::numeric(10,2)',
      'id * 2.5',
      'id::numeric + 1.5',
      'coalesce(id::numeric::numeric(12, 2), 0)',
    ])
      expect([same, await proof(same, same), await refusal(same, same)]).toEqual([
        same,
        ['k:nn', 'n:nn'],
        ['k:null!', 'n:nn'],
      ])
  })

  it('is of unknown identity where the trees differ in a cast, whichever side writes it', async () => {
    for (const [a, b] of [
      ['id * 2.5', 'id::bigint * 2.5'],
      ['id + 1.5', 'id::numeric + 1.5'],
      ['id + 1.5', 'id::int4 + 1.5'],
      ['id::numeric::numeric(12, 2)', 'id::numeric(12, 2)'],
      ['id::numeric(12, 2)', 'id::numeric(12, 3)'],
    ])
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const)
        expect([x, y, await proof(x, y), await refusal(x, y)]).toEqual([
          x,
          y,
          ['k:null', 'n:nn'],
          ['k:null', 'n:nn'],
        ])
  })

  it('proves nothing of a selection that reads the item through a cast, and refuses it: its NULL is the grand total of that item', async () => {
    // the other item is the selection written without its cast (or the one it casts again): PostgreSQL may drop the cast,
    // so the identity is unknown, but the NULL of the omitted item read through a conversion that keeps NULL is certain
    for (const [selected, item] of [
      ['id::bigint', 'id'],
      ['price::numeric(10,2)', 'price'],
      ['price::numeric', 'price'],
      ['price::numeric(10,0)', 'price'],
      ['(price::numeric(10,2))::numeric(10,2)', 'price::numeric(10,2)'],
      ['status::public.user_status', 'status'],
    ])
      expect([selected, item, await proof(selected, item), await refusal(selected, item)]).toEqual([
        selected,
        item,
        ['k:null', 'n:nn'],
        ['k:null!', 'n:nn'],
      ])
    // the selection without the cast, against the item with it: the column is no item, and the item is of unknown identity
    for (const [selected, item] of [
      ['id', 'id::bigint'],
      ['price', 'price::numeric(10,2)'],
      ['price', 'price::numeric'],
      ['price', 'price::numeric(10,0)'],
      ['price::numeric(10,2)', '(price::numeric(10,2))::numeric(10,2)'],
      ['status', 'status::public.user_status'],
    ])
      expect([selected, item, await proof(selected, item), await refusal(selected, item)]).toEqual([
        selected,
        item,
        ['k:null', 'n:nn'],
        ['k:null', 'n:nn'],
      ])
  })
})

describe('a strict conversion or operator of an omitted item keeps the NULL of the set', () => {
  it('leaves the NULL of the operand to a strict cast', async () => {
    expect(
      await columns('select id::text as label, count(*) as n from items group by rollup (id)', [
        'label',
        'n',
      ])
    ).toEqual(['label:null!', 'n:nn'])
    // the control: the operand is in every set
    expect(
      await columns(
        'select id::text as label, count(*) as n from items group by id, rollup (name)',
        ['label', 'n']
      )
    ).toEqual(['label:nn', 'n:nn'])
  })
})

describe('an expression that reads an omitted item without being strict in it', () => {
  it('is withheld from the proof, and no NULL of the query', async () => {
    expect(
      await columns(
        "select coalesce(name, 'x') as a, case when name is null then 1 else 2 end as b, name is null as c from items group by rollup (name)",
        ['a', 'b', 'c']
      )
    ).toEqual(['a:null', 'b:null', 'c:null'])
  })
})

describe('an expression that is no grouping item stays proven', () => {
  it('whatever the casts around it', async () => {
    expect(
      await columns(
        'select id, id::text as t, id * 2.5 as amount, count(*) as n from items group by id, rollup (name)',
        ['id', 't', 'amount', 'n']
      )
    ).toEqual(['id:nn', 't:nn', 'amount:nn', 'n:nn'])
    expect(
      await columns(
        'select id, id * 2 as other, count(*) as n from items group by id, rollup (id * 3)',
        ['id', 'other', 'n']
      )
    ).toEqual(['id:nn', 'other:nn', 'n:nn'])
  })
})

describe('a cast to a type that a schema of the search path defines keeps the NULL it converts (c17a: F3)', () => {
  // `int8` of a schema that comes before `pg_catalog`, as `cast_c.int4` is a text domain in the test database
  const withTypes = (names: string[] | null): TraceCatalog => ({
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: names === null ? null : [{ schema: 'shadow', names, complete: true }],
      catalogTypes: [],
    },
  })

  it('applies to the selected side', async () => {
    expect(
      await columns(
        'select id::int8 as k, count(*) as n from items group by rollup (id)',
        ['k', 'n'],
        withTypes(['int8'])
      )
      // the schema that defines `int8` is listed, so the target is a type the tracer knows, and a cast keeps a NULL (c18a)
    ).toEqual(['k:null!', 'n:nn'])
    expect(
      await columns(
        'select id::int8 as k, count(*) as n from items group by rollup (id)',
        ['k', 'n'],
        withTypes([])
      )
    ).toEqual(['k:null!', 'n:nn'])
  })
})

describe('what a grouping set that omits an item makes of an output (c17a: F6, c24a)', () => {
  const sql = (item: string, selected: string) =>
    `select ${selected} as k, count(*) as n from notes group by ${item}`
  const k = (item: string, selected: string) => columns(sql(item, selected), ['k', 'n'])

  it('refuses the item, and what reads it through a strict operator or a conversion that keeps NULL', async () => {
    expect(await k('rollup (id)', 'id')).toEqual(['k:null!', 'n:nn'])
    expect(await k('grouping sets ((id), (account_id))', 'id + account_id')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('grouping sets ((id), (account_id))', 'id::text || account_id::text')).toEqual([
      'k:null!',
      'n:nn',
    ])
  })

  it('leaves a CASE or a COALESCE over the items a NULL that may be made, whichever sets omit them (accepted limit)', async () => {
    // c24a: no per-set intersection, so no refusal and no proof: a declaration may remove the NULL
    for (const [item, selected] of [
      ['rollup (id)', 'case when id is null then 0 else id end'],
      ['rollup (id)', 'case when id is null then id else 0 end'],
      ['rollup (id)', 'case when id > 1 then id else id end'],
      ['rollup (id)', 'case when id > 1 then id else id + 1 end'],
      ['grouping sets ((id), (account_id))', 'coalesce(id, account_id)'],
      ['grouping sets ((id, account_id), (id), (account_id))', 'coalesce(id, account_id)'],
      ['rollup (id, account_id)', 'coalesce(id, account_id)'],
      ['cube (id, account_id)', 'coalesce(id, account_id)'],
      ['rollup ((id, account_id))', 'coalesce(id, account_id)'],
      ['id, rollup (account_id)', 'coalesce(id, account_id)'],
      ['grouping sets ((id), (account_id))', 'coalesce(id, account_id) + 1'],
      ['rollup (id, account_id)', 'coalesce(id, account_id) + 1'],
      ['grouping sets ((id), (account_id))', 'coalesce(id::text, account_id::text)'],
    ] as const)
      expect([item, selected, await k(item, selected)]).toEqual([
        item,
        selected,
        ['k:null', 'n:nn'],
      ])
  })

  it('degrades the NULL of a function call, which is not traced, to a possible one', async () => {
    expect(await k('rollup (id)', 'abs(id)')).toEqual(['k:null', 'n:nn'])
    expect(await k('rollup (id)', 'coalesce(abs(id), 0)')).toEqual(['k:null', 'n:nn'])
  })
})

describe('a cast function that does not return NULL for NULL (c17a: F7)', () => {
  // `public.user_status -> boolean` is a cast function; an enum to text is the output conversion
  const withCast: TraceCatalog = {
    ...catalog,
    functionCasts: [{ source: 'public.user_status', target: 'boolean' }],
  }
  const online = 'select status::boolean as k, count(*) as n from items group by rollup (status)'

  it('leaves the NULL of the operand to the function', async () => {
    expect(await columns(online, ['k', 'n'], withCast)).toEqual(['k:null', 'n:nn'])
  })

  it('keeps the NULL through the conversions that preserve it', async () => {
    const text = 'select status::text as k, count(*) as n from items group by rollup (status)'
    expect(await columns(text, ['k', 'n'], withCast)).toEqual(['k:null!', 'n:nn'])
    expect(await columns(text, ['k', 'n'])).toEqual(['k:null!', 'n:nn'])
    // builtin casts between builtin types are strict functions, and a binary-coercible one preserves NULL
    const builtin = 'select id::numeric as k, count(*) as n from items group by rollup (id)'
    expect(await columns(builtin, ['k', 'n'], withCast)).toEqual(['k:null!', 'n:nn'])
  })
})

describe('a cast to a name that a schema before pg_catalog may define keeps no certain NULL (c18a: F4)', () => {
  const shadowing = (names: string[], complete: boolean): TraceCatalog => ({
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: [{ schema: 'shadow', names, complete }],
      catalogTypes: [],
    },
  })

  it('leaves the selected side no certain NULL', async () => {
    expect(
      await columns(
        'select id::int8 as k, count(*) as n from items group by rollup (id)',
        ['k', 'n'],
        shadowing(['int4'], false)
      )
    ).toEqual(['k:null', 'n:nn'])
  })
})

describe('a type is its schema and its name, whatever dots the names hold (c18a: F2)', () => {
  // `public."a.b"` and `"public.a".b` both read `public.a.b` once joined by dots
  const dotted: CatalogRelation = {
    schema: 'public',
    name: 'dotted',
    kind: 'table',
    columns: [
      col('id', 'bigint', true),
      col('x', 'public."a.b"', true),
      col('y', '"public.a".b', true),
    ],
  }
  const dots: TraceCatalog = { ...catalog, relations: [...catalog.relations, dotted] }

  it('looks a cast function up by the two types, not by their joined spelling', async () => {
    const withCast: TraceCatalog = {
      ...dots,
      functionCasts: [{ source: 'public."a.b"', target: 'boolean' }],
    }
    const sql = (column: string) =>
      `select ${column}::boolean as k, count(*) as n from dotted group by rollup (${column})`
    expect(await columns(sql('x'), ['k', 'n'], withCast)).toEqual(['k:null', 'n:nn'])
    expect(await columns(sql('y'), ['k', 'n'], withCast)).toEqual(['k:null!', 'n:nn'])
  })

  it('looks a domain up by the two names as well', async () => {
    // `"public.a".b` is a domain over the enum, whose cast function may be called for NULL; `public."a.b"` is no domain
    const withDomain: TraceCatalog = {
      ...dots,
      relations: [
        ...dots.relations,
        {
          schema: 'public',
          name: 'wrapped',
          kind: 'table',
          columns: [col('d', '"public.a".b'), col('e', 'public."a.b"')],
        },
      ],
      aggregateOverloads: {
        unknownSchema: false,
        candidates: [],
        implicitCasts: [],
        domains: [{ schema: 'public.a', name: 'b', base: 'public.user_status' }],
      },
      functionCasts: [{ source: 'public.user_status', target: 'boolean' }],
    }
    const sql = (column: string) =>
      `select ${column}::boolean as k, count(*) as n from wrapped group by rollup (${column})`
    expect(await columns(sql('d'), ['k', 'n'], withDomain)).toEqual(['k:null', 'n:nn'])
    expect(await columns(sql('e'), ['k', 'n'], withDomain)).toEqual(['k:null!', 'n:nn'])
  })
})

describe('a cast verdict and a CASE keep the type they have (c18a: F5)', () => {
  const withCast: TraceCatalog = {
    ...catalog,
    functionCasts: [{ source: 'public.user_status', target: 'boolean' }],
  }
  const label = (selected: string, of: TraceCatalog = catalog) =>
    columns(
      `select ${selected} as label, count(*) as n from items where status is not null group by rollup (status)`,
      ['label', 'n'],
      of
    )

  it('knows the enum behind a redundant cast, so the conversion to text keeps the grouping NULL', async () => {
    expect(await label('(status::public.user_status)::text')).toEqual(['label:null!', 'n:nn'])
    // the control: the cast function of the enum, which a NULL may reach
    expect(await label('(status::public.user_status)::boolean', withCast)).toEqual([
      'label:null',
      'n:nn',
    ])
  })

  it('knows it of a CASE with an implicit ELSE', async () => {
    expect(
      await columns(
        'select (case when status is not null then status end)::text as label, count(*) as n from items group by rollup (status)',
        ['label', 'n']
      )
    ).toEqual(['label:null!', 'n:nn'])
    expect(
      await columns(
        'select (case when status is not null then status end)::boolean as label, count(*) as n from items group by rollup (status)',
        ['label', 'n'],
        withCast
      )
    ).toEqual(['label:null', 'n:nn'])
  })
})

describe('a conditional NULL of the query is no NULL of every grouping set (c18a: F6)', () => {
  const k = (selected: string, sets: string) =>
    columns(`select ${selected} as k, count(*) as n from notes group by ${sets}`, ['k', 'n'])
  const both = 'grouping sets ((id), (account_id))'

  it('keeps the branch of a CASE the set does not reach from making a COALESCE NULL', async () => {
    expect(await k('coalesce(case when id is not null then id end, account_id)', both)).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(
      await k('coalesce(case when id is not null then id else null end, account_id)', both)
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await k('coalesce(case when id is null then 0 else null end, account_id)', both)
    ).toEqual(['k:null', 'n:nn'])
  })

  it('still refuses the CASE alone', async () => {
    expect(await k('case when id is not null then id end', 'id')).toEqual(['k:null!', 'n:nn'])
    expect(await k('case when id is not null then id end', both)).toEqual(['k:null!', 'n:nn'])
  })

  it('leaves a COALESCE over the items a NULL that may be made, with a NULL constant beside them (accepted limit)', async () => {
    // c24a: no set is refused for what a COALESCE reads of the items
    expect(await k('coalesce(null, account_id)', both)).toEqual(['k:null', 'n:nn'])
    expect(await k('coalesce(null, id, account_id)', both)).toEqual(['k:null', 'n:nn'])
    expect(await k('coalesce(null, id)', 'rollup (id)')).toEqual(['k:null', 'n:nn'])
    expect(await k('coalesce(null::bigint, id)', 'rollup (id)')).toEqual(['k:null', 'n:nn'])
    expect(await k('coalesce(case when id is not null then id end, id)', 'rollup (id)')).toEqual([
      'k:null',
      'n:nn',
    ])
  })
})

describe('the base of a domain, from every list the catalog has (c18a: F7)', () => {
  const overloads = (domains: { schema: string; name: string; base: string }[]) => ({
    unknownSchema: false,
    candidates: [],
    implicitCasts: [],
    domains,
  })
  const withDomains = (
    domains: { schema: string; name: string; base: string }[],
    column: string
  ): TraceCatalog => ({
    ...catalog,
    relations: [
      ...catalog.relations,
      {
        schema: 'public',
        name: 'wrapped',
        kind: 'table',
        columns: [col('d', column)],
      },
    ],
    aggregateOverloads: overloads(domains),
    functionCasts: [{ source: 'public.user_status', target: 'boolean' }],
  })
  const sql = 'select d::boolean as k, count(*) as n from wrapped group by rollup (d)'

  it('reads a domain over the enum as the enum, so the cast function may be called for NULL', async () => {
    const domains = [{ schema: 'private', name: 'status_value', base: 'public.user_status' }]
    expect(await columns(sql, ['k', 'n'], withDomains(domains, 'private.status_value'))).toEqual([
      'k:null',
      'n:nn',
    ])
    // a domain over a domain
    const chain = [{ schema: 'private', name: 'outer', base: 'private.status_value' }, ...domains]
    expect(await columns(sql, ['k', 'n'], withDomains(chain, 'private.outer'))).toEqual([
      'k:null',
      'n:nn',
    ])
  })

  it('reads a domain over a builtin type as that type', async () => {
    const domains = [{ schema: 'private', name: 'flag', base: 'text' }]
    expect(await columns(sql, ['k', 'n'], withDomains(domains, 'private.flag'))).toEqual([
      'k:null!',
      'n:nn',
    ])
  })

  it('keeps nothing of a domain whose base it cannot read (a bare name that is no builtin type)', async () => {
    const domains = [{ schema: 'private', name: 'mystery', base: 'mystery' }]
    expect(await columns(sql, ['k', 'n'], withDomains(domains, 'private.mystery'))).toEqual([
      'k:null',
      'n:nn',
    ])
  })
})

/** Domains and relations of the common-type tests: `public.req` is a domain over text, `wrapped` has one of it */
const reqDomains = [{ schema: 'public', name: 'req', base: 'text' }]
const withReq: TraceCatalog = {
  ...catalog,
  relations: [
    ...catalog.relations,
    { schema: 'public', name: 'wrapped', kind: 'table', columns: [col('d', 'public.req')] },
  ],
  aggregateOverloads: {
    unknownSchema: false,
    candidates: [],
    implicitCasts: [],
    domains: reqDomains,
  },
}

describe('the type of a COALESCE of a domain and a literal is the base type of the domain (c19a: F1, F9)', () => {
  it('is the built-in type of a function body column that a domain and a literal make a COALESCE of', async () => {
    const body = (outputTypes: string[]) =>
      tracer.trace({
        sql: "select coalesce(d, 'none') as x from wrapped",
        columns: ['x'],
        outputTypes,
        catalog: withReq,
      })
    // the value is `text`, as declared: no coercion that may yield NULL stands between it and the caller
    expect((await body(['text'])).columns[0]).toMatchObject({ nullable: false })
    // the control: it is that type, which another declared type is a coercion of
    expect((await body(['int4'])).columns[0]).toMatchObject({
      nullable: true,
      reason: expect.stringContaining('coerced from text to the declared output type int4'),
    })
  })
})

describe('a COALESCE of the NULLs a query makes only on a condition (c19a: F10, F5)', () => {
  it('makes a COALESCE of two conditional NULLs no NULL of its own', async () => {
    const k = (selected: string, set = 'rollup (status)') =>
      columns(`select ${selected} as k, count(*) as n from items group by ${set}`, ['k', 'n'])
    const present = '(case when status is not null then status end)::text'
    const absent = "(case when status is null then 'ONLINE'::public.user_status end)::text"
    expect(await k(`coalesce(${present}, ${absent})`)).toEqual(['k:null', 'n:nn'])
    expect(
      await columns(
        'select coalesce(case when id > 1 then id end, case when id <= 1 then id end) as k, count(*) as n from notes group by id',
        ['k', 'n']
      )
    ).toEqual(['k:null', 'n:nn'])
    // the controls: the CASE alone, a NULL constant with it, and two NULL constants
    expect(await k(present)).toEqual(['k:null!', 'n:nn'])
    expect(await k(`coalesce(null, ${present})`)).toEqual(['k:null!', 'n:nn'])
    expect(await k(`coalesce(${present}, null)`)).toEqual(['k:null!', 'n:nn'])
    expect(await k('coalesce(null::text, null::text)')).toEqual(['k:null!', 'n:nn'])
    // accepted limit (c24a): the same CASE twice is a COALESCE of two conditional NULLs, which no set refuses
    expect(await k(`coalesce(${present}, ${present})`)).toEqual(['k:null', 'n:nn'])
  })
})

describe('the NULLs of outer joins are no condition NULLs, so a COALESCE of them is NULL (c19a: F5)', () => {
  // `a` and `b` each miss a row of `t` independently: where neither matches, both are NULL
  const joins = `from items t left join notes a on a.id = t.id + 1 left join notes b on b.id = t.id + 2`
  const k = (selected: string, from = joins) => columns(`select ${selected} as k ${from}`, ['k'])

  it('refuses a COALESCE of columns of two outer joins, whatever they hold', async () => {
    expect(await k('coalesce(a.body, b.body)')).toEqual(['k:null!'])
    expect(await k('coalesce(a.id, b.id)')).toEqual(['k:null!'])
    // the same through an operator, a cast and a constant
    expect(await k('coalesce(a.id + 1, b.id + 1)')).toEqual(['k:null!'])
    expect(await k('coalesce(a.id::text, b.id::text)')).toEqual(['k:null!'])
    expect(await k('coalesce(null, a.id)')).toEqual(['k:null!'])
  })

  it('refuses a COALESCE where an outer join decides one result of each CASE', async () => {
    // a CASE with a join's NULL as a result has a NULL that is not only the condition's
    expect(
      await k('coalesce(case when t.id > 0 then a.id end, case when t.id <= 0 then b.id end)')
    ).toEqual(['k:null!'])
    // an operator over a CASE and a join: the join's NULL is in both
    expect(
      await k(
        'coalesce(case when t.id > 1 then t.id end + a.id, case when t.id <= 1 then t.id end + a.id)'
      )
    ).toEqual(['k:null!'])
    // a CASE column of a CTE that is the nullable side of the join is NULL where the join missed
    expect(
      await columns(
        `with s as (select id, case when id > 1 then id end as c from notes)
         select coalesce(a.c, b.c) as k from items t left join s a on a.id = t.id + 1 left join s b on b.id = t.id + 2`,
        ['k']
      )
    ).toEqual(['k:null!'])
  })

  it('accepts what a condition can complete, as before: the NULL is no more than possible', async () => {
    // the control of F5: two CASE without an ELSE, one NULL where the other has a value
    expect(
      await k('coalesce(case when id > 1 then id end, case when id <= 1 then id end)', 'from notes')
    ).toEqual(['k:null'])
    expect(
      await k(
        'coalesce(case when id > 1 then id end + 1, case when id <= 1 then id end + 1)',
        'from notes'
      )
    ).toEqual(['k:null'])
    // through a CTE, which keeps the condition's NULL as the CASE's
    expect(
      await columns(
        `with s as (select case when id > 1 then id end as c1, case when id <= 1 then id end as c2 from notes)
         select coalesce(c1, c2) as k from s`,
        ['k']
      )
    ).toEqual(['k:null'])
    // a join's NULL with a CASE: the CASE can have a value where the join missed
    expect(await k('coalesce(a.id, case when a.id is null then t.id end)')).toEqual(['k:null'])
  })
})

describe('a type whose domain status the catalog does not give keeps no NULL through a cast (c19a: F6)', () => {
  const user = { schema: 'public', name: 'user_status' }
  const body = { schema: 'private', name: 'body_status' }
  const listing = (
    listedTypes: { schema: string; name: string }[] | undefined,
    domains: { schema: string; name: string; base: string }[] = [],
    functionCasts: { source: string; target: string }[] = []
  ): TraceCatalog => ({
    ...catalog,
    ...(listedTypes === undefined ? {} : { listedTypes }),
    aggregateOverloads: { unknownSchema: false, candidates: [], implicitCasts: [], domains },
    functionCasts,
  })
  const over = [{ ...body, base: 'public.user_status' }]
  const label = (target: string, of: TraceCatalog) =>
    columns(
      `select (status::private.body_status)::${target} as label, count(*) as n from items where status is not null group by rollup (status::private.body_status)`,
      ['label', 'n'],
      of
    )

  it('withholds the conclusion for a type that no list of the catalog has', async () => {
    expect(await label('text', listing([user]))).toEqual(['label:null', 'n:nn'])
    expect(await label('boolean', listing([user]))).toEqual(['label:null', 'n:nn'])
  })

  it('keeps it for a listed domain, a listed type that is no domain, and a builtin type', async () => {
    expect(await label('text', listing([user, body], over))).toEqual(['label:null!', 'n:nn'])
    // a domain over the enum follows the cast function of the enum
    const cast = [{ source: 'public.user_status', target: 'boolean' }]
    expect(await label('boolean', listing([user, body], over, cast))).toEqual([
      'label:null',
      'n:nn',
    ])
    expect(await label('text', listing([user, body]))).toEqual(['label:null!', 'n:nn'])
    expect(
      await columns(
        'select id::text as k, count(*) as n from items group by rollup (id)',
        ['k', 'n'],
        listing([])
      )
    ).toEqual(['k:null!', 'n:nn'])
  })

  it('reads a catalog that has no lists as one that has every type', async () => {
    expect(await label('text', listing(undefined))).toEqual(['label:null!', 'n:nn'])
  })
})

describe('the NULLs a query makes only on a condition survive a COALESCE, a set operation and VALUES (c20a: F8)', () => {
  const present = '(case when status is not null then status end)::text'
  const absent = "(case when status is null then 'ONLINE'::public.user_status end)::text"
  const both = `${present} as a, ${absent} as b`
  const k = (sql: string) => columns(sql, ['k'])

  it('keeps the condition through a nested COALESCE (F8)', async () => {
    expect(
      await k(
        `select coalesce(coalesce(${present}, null::text), coalesce(${absent}, null::text)) as k from items`
      )
    ).toEqual(['k:null'])
    // the controls: one condition alone, and a constant NULL beside it
    expect(
      await k(`select coalesce(coalesce(${present}, null::text), null::text) as k from items`)
    ).toEqual(['k:null!'])
    // an outer-join NULL is no condition: it stays refused through a nested COALESCE
    expect(
      await k(
        `select coalesce(coalesce(a.body, null::text), coalesce(b.body, null::text)) as k
         from items t left join notes a on a.id = t.id + 1 left join notes b on b.id = t.id + 2`
      )
    ).toEqual(['k:null!'])
  })

  it('keeps the condition through UNION, UNION ALL and INTERSECT (F8)', async () => {
    const arms = (op: string, second = `select ${both} from items`) =>
      k(
        `with u as materialized (select ${both} from items ${op} ${second}) select coalesce(a, b) as k from u`
      )
    expect(await arms('union all')).toEqual(['k:null'])
    expect(await arms('union')).toEqual(['k:null'])
    expect(await arms('intersect')).toEqual(['k:null'])
    // the controls: an arm of NULL constants has a row with neither (a UNION keeps its NULLs); an INTERSECT has the row of
    // NULL constants only, whatever the other arm has (c21a: F7)
    expect(await arms('union all', 'select null::text, null::text')).toEqual(['k:null!'])
    expect(await arms('union', 'select null::text, null::text')).toEqual(['k:null!'])
    expect(await arms('intersect', 'select null::text, null::text')).toEqual(['k:null!'])
    expect(
      await k(
        `with u as materialized (select null::text as a, null::text as b union all select ${both} from items) select coalesce(a, b) as k from u`
      )
    ).toEqual(['k:null!'])
  })

  it('keeps the condition through the rows of VALUES (F8)', async () => {
    const rows = (...list: string[]) =>
      k(
        `with v(a, b) as materialized (values ${list.join(', ')}) select coalesce(a, b) as k from v`
      )
    const first = "(case when 1 = 1 then 'x'::text end, case when 1 = 2 then 'y'::text end)"
    const second = "(case when 1 = 2 then 'x'::text end, case when 1 = 1 then 'y'::text end)"
    expect(await rows(first, second)).toEqual(['k:null'])
    expect(await rows(first)).toEqual(['k:null'])
    // the controls: a row of constants has neither value
    expect(await rows(first, '(null::text, null::text)')).toEqual(['k:null!'])
    expect(await rows('(null::text, null::text)', first)).toEqual(['k:null!'])
  })
})

describe('a grouped output is refused for what it reads from a set that omits it (c21a: F6, c24a)', () => {
  // `a` has a value where the status is NULL, `b` where it is not: exactly one of them has one in every row
  const labels = `with labels as materialized (
      select case when status is null then 'none'::text end as a,
             case when status is not null then 'some'::text end as b,
             id::text as c
      from items),`
  const over = (sets: string, outer: string, select = 'a, b, c') =>
    columns(
      `${labels} g as materialized (select ${select} from labels group by grouping sets (${sets})) select ${outer} as k from g`,
      ['k']
    )
  const pair = '(a, b), (c)'
  const withEmpty = '(a, b), (c), ()'

  it('refuses a column read alone, through a cast that keeps NULL, or through a strict operator', async () => {
    // a column of the sets is NULL in the rows of the set that omits it
    expect(await over(pair, 'c')).toEqual(['k:null!'])
    expect(await over(pair, 'a')).toEqual(['k:null!'])
    expect(await over(pair, "c || 'x'")).toEqual(['k:null!'])
    expect(await over(pair, 'a::varchar')).toEqual(['k:null!'])
    expect(await over(pair, "a || ''")).toEqual(['k:null!'])
  })

  it('leaves a COALESCE over the columns a NULL that may be made, whatever the sets omit (accepted limit)', async () => {
    // no per-set intersection: the grand total, a cast, an operator and a nested COALESCE or CASE change nothing
    for (const sets of [pair, withEmpty])
      for (const outer of [
        'coalesce(a, b, c)',
        'coalesce(a::varchar, b::varchar, c::varchar)',
        "coalesce(a || '', b || '', c || '')",
        'coalesce(coalesce(a, b), c)',
        'coalesce(a || b, c)',
        'coalesce(c || a, b)',
        'coalesce(case when a is null then b else a end, c)',
      ])
        expect([sets, outer, await over(sets, outer)]).toEqual([sets, outer, ['k:null']])
    expect(await over('(a), (b)', 'coalesce(a::varchar, b::varchar)', 'a, b')).toEqual(['k:null'])
  })

  it('has no label in the row an outer join makes for a row of the SELECT that has no match', async () => {
    // the nullable side of a LEFT JOIN is NULL in every column where nothing matches, whichever set a row was in
    const joined = (on: string) =>
      columns(
        `${labels} g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))
         select coalesce(g.a, g.b, g.c) as k from items t left join g on ${on}`,
        ['k']
      )
    expect(await joined('g.c = t.id::text')).toEqual(['k:null!'])
    // the control: the preserved side is the SELECT itself
    expect(
      await columns(
        `${labels} g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))
         select coalesce(g.a, g.b, g.c) as k from g left join items t on g.c = t.id::text`,
        ['k']
      )
    ).toEqual(['k:null'])
  })

  describe('where a set operation or a predicate is over the sets', () => {
    const g = `g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))`
    const run = (sql: string) => columns(`${labels} ${sql}`, ['k'])

    it('reads the columns of a UNION arm as the NULLs of the query, a column read alone among them', async () => {
      const union = (outer: string) =>
        run(
          `${g} select ${outer} as k from (select a as x, b as y, c as z from g union all select 'p'::text, 'q'::text, 'r'::text) u`
        )
      expect(await union('coalesce(u.x, u.y, u.z)')).toEqual(['k:null'])
      expect(await union('u.x')).toEqual(['k:null!'])
    })

    it('takes the NULL of the join from a LEFT JOIN a filter proves matched, and leaves the NULL of the sets', async () => {
      const gn = `g as materialized (select a, b, c, count(*) + 1 as m, count(*) as n from labels group by grouping sets ((a, b), (c)))`
      const joined = (where: string, outer = 'coalesce(g.a, g.b, g.c)') =>
        run(
          `${gn} select ${outer} as k from items i left join g on g.c = i.id::text or g.c is null ${where}`
        )
      const matched = 'where g.n is not null'
      expect(await joined(matched)).toEqual(['k:null'])
      // the column of a CASE is NULL where the CASE made it, matched or not
      expect(await joined(matched, 'g.a')).toEqual(['k:null!'])
      expect(await joined(matched, "g.a || ''")).toEqual(['k:null!'])
      // accepted limit (c24a): the filter reads the SELECT, so the NULL a set makes of `c` is a NULL that may be made
      expect(await joined(matched, 'g.c')).toEqual(['k:null'])
      // the control: a column no set omits is proven by the match, whichever column proved it
      expect(await joined(matched, 'g.n')).toEqual(['k:nn'])
      expect(await joined(matched, 'g.m')).toEqual(['k:nn'])
      // the unmatched rows have no `g` at all: every column is NULL there, and the sets are no help
      expect(await joined('')).toEqual(['k:null!'])
      expect(await joined('', 'g.a')).toEqual(['k:null!'])
      expect(await joined('', 'g.m')).toEqual(['k:null!'])
      expect(await joined('where g.a is not null or g.b is not null or g.c is not null')).toEqual([
        'k:null!',
      ])
    })

    it('takes the NULL of the join from a CASE that has a value in some rows, and leaves the NULL of the CASE', async () => {
      // `a` and `b` are NULL where the other has a value: a COALESCE of the two has one in every row, and a match proves
      // `h` is the one the CASE made
      const joined = (outer: string, where = 'where h.id is not null') =>
        run(
          `h as materialized (select id, case when status is null then 'none'::text end as a, case when status is not null then 'some'::text end as b from items)
           select ${outer} as k from items i left join h on h.id = i.id ${where}`
        )
      expect(await joined('coalesce(h.a, h.b)')).toEqual(['k:null'])
      expect(await joined('h.a')).toEqual(['k:null!'])
      expect(await joined('coalesce(h.a, h.b)', '')).toEqual(['k:null!'])
    })
  })
})

describe('an INTERSECT is as null as either arm (c21a: F7)', () => {
  const both = `case when status is not null then 'x'::text end as a, case when status is not null then 'y'::text end as b`
  const arms = (first: string, second: string, op = 'intersect') =>
    columns(
      `with u(a, b) as materialized (${first} ${op} ${second}) select coalesce(a, b) as k from u`,
      ['k']
    )

  it('has the NULL of an arm that is NULL in every row, in every row that survives', async () => {
    const constants = 'select null::text, null::text'
    // the row `(NULL, NULL)` is the only one that can be in both: the conditional arm has it where the status is NULL
    expect(await arms(constants, `select ${both} from items`)).toEqual(['k:null!'])
    expect(await arms(`select ${both} from items`, constants)).toEqual(['k:null!'])
    // the control: a column NULL in every row is no argument that can have a value, and the two conditional ones next to it
    // cover each other
    const none = "case when status is null then 'none'::text end"
    const some = "case when status is not null then 'some'::text end"
    expect(
      await columns(
        `with u(a, b, c) as materialized (select null::text, ${none}, ${some} from items
           intersect select ${some}, ${none}, ${some} from items) select coalesce(a, b, c) as k from u`,
        ['k']
      )
    ).toEqual(['k:null'])
  })

  it('keeps the condition of two conditional arms, and a value in either arm', async () => {
    // the controls: neither arm is NULL in every row, and the surviving rows have a value in one of the two columns
    const complementary = `select case when status is not null then status::text end, case when status is null then 'none'::text end from items`
    expect(await arms(complementary, complementary)).toEqual(['k:null'])
    expect(await arms(`select ${both} from items`, `select ${both} from items`)).toEqual(['k:null'])
    // the control: a column that is NULL in one arm only is not NULL in the rows that are in both (the other arm has a value)
    expect(await arms('select null::text, null::text', "select null::text, 'y'::text")).toEqual([
      'k:nn',
    ])
    // an UNION keeps both arms' rows, and the arm of constants is a row with neither
    expect(
      await arms('select null::text, null::text', `select ${both} from items`, 'union')
    ).toEqual(['k:null!'])
    // EXCEPT is as the left arm
    expect(
      await arms(`select ${both} from items`, 'select null::text, null::text', 'except')
    ).toEqual(['k:null'])
  })
})

describe('a NULL made after the grouping is not a NULL a set made (c22a: F1)', () => {
  const over = (select: string, grouped = 'select id from items group by rollup (id)') =>
    columns(`with g as materialized (${grouped}) select ${select} as k from g`, ['k'])

  it('makes no set NULL with a CASE fallback that tests the omitted column', async () => {
    // the grand total has no `id`, and the CASE gives it `0` exactly there: no row is NULL
    expect(await over('coalesce(id, case when id is null then 0::bigint end)')).toEqual(['k:null'])
    expect(
      await over(
        'coalesce(id, case when id is null then 0::bigint end)',
        'select id from items group by rollup (id)'
      )
    ).toEqual(['k:null'])
    // under an operator, and nested in another COALESCE
    expect(await over('coalesce(id, case when id is null then 0::bigint end + 0)')).toEqual([
      'k:null',
    ])
    expect(
      await over('coalesce(coalesce(id, case when id is null then 0::bigint end), 1)')
    ).toEqual(['k:nn'])
  })

  it('has a NULL in the grand total where the column is read alone', async () => {
    // the control: nothing but a NULL is left in the set the column is omitted from
    expect(await over('id')).toEqual(['k:null!'])
    // accepted limit (c24a): a COALESCE over the items is a NULL that may be made, whatever its fallback is
    expect(await over('coalesce(id, null::bigint)')).toEqual(['k:null'])
    expect(await over('coalesce(id, id + 1)')).toEqual(['k:null'])
  })
})

describe('a CASE over the items of the sets keeps the NULL its own branches make (c22a: F6, c24a)', () => {
  const over = (select: string, sets = 'rollup (id, account_id)', from = 'notes') =>
    columns(
      `with g as materialized (select id, account_id, count(*) as n from ${from} group by ${sets}) select ${select} as k from g`,
      ['k']
    )

  it('refuses the NULL a CASE makes with no ELSE, or with a NULL branch', async () => {
    expect(await over('case when n > 1 then id end')).toEqual(['k:null!'])
    expect(await over('case when n > 1 then id when n > 0 then account_id else null end')).toEqual([
      'k:null!',
    ])
  })

  it('leaves a CASE whose results are items of the sets a NULL that may be made (accepted limit)', async () => {
    // the grand total omits both columns: no set is refused, nested or under a strict operator
    for (const selected of [
      'case when n > 1 then id else account_id end',
      'case when n > 2 then case when n > 1 then id else account_id end else id end',
      'case when n > 1 then id else account_id end + 1',
      'case when n > 1 then id else 0::bigint end',
      'case when n > 1 then id else n::bigint end',
    ])
      expect([selected, await over(selected)]).toEqual([selected, ['k:null']])
    expect(
      await over(
        'case when n > 1 then id else account_id end',
        'grouping sets ((id), (account_id))'
      )
    ).toEqual(['k:null'])
  })
})

describe('an array whose elements are converted keeps a NULL array NULL (c23a: F9, c25a: F10)', () => {
  // the arrays of two domains: the elements of a NULL array are converted, and a NULL array stays NULL
  const tags: TraceCatalog = {
    ...catalog,
    arrayTypes: [
      { schema: 'public', name: '_s57_tag', element: 'public.s57_tag' },
      { schema: 'public', name: '_s57_other', element: 'public.s57_other' },
    ],
  }
  const identity = (cast: string, over: TraceCatalog = tags) =>
    columns(
      `with a as materialized (select '{}'::public._s57_tag as x),
            g as materialized (select x from a group by rollup (x))
       select ${cast} as k from g`,
      ['k'],
      over
    )

  it('keeps the NULL a grouping makes through the cast of an array to its own type or to another element', async () => {
    expect(await identity('x::public._s57_tag')).toEqual(['k:null!'])
    expect(await identity('x::public.s57_tag[]')).toEqual(['k:null!'])
    expect(await identity('x')).toEqual(['k:null!'])
    expect(await identity('x::public._s57_other')).toEqual(['k:null!'])
  })

  it('leaves the NULL to a cast function of the whole array', async () => {
    const whole: TraceCatalog = {
      ...tags,
      functionCasts: [{ source: 'public.s57_tag[]', target: 'public.s57_other[]' }],
    }
    expect(await identity('x::public._s57_other', whole)).toEqual(['k:null'])
  })

  it('keeps the NULL of a COALESCE of two NULL arrays whose second is converted', async () => {
    expect(
      await columns('select coalesce(null::text[], null::public.s57_tag[]) as k', ['k'], tags)
    ).toEqual(['k:null!'])
  })
})

describe('an INTERSECT imports the NULL of an arm that reaches the common type as a NULL (c22a: F12)', () => {
  const converting: TraceCatalog = {
    ...catalog,
    // a one-way implicit cast whose function may be called for NULL: `bytea` to `user_status`
    functionCasts: [{ source: 'public.bytea', target: 'public.user_status' }],
  }
  const k = (left: string, right: string, over: TraceCatalog = converting) =>
    columns(`select ${left} as k intersect select ${right}`, ['k'], over)

  it('has no NULL of its own through a conversion that may map NULL to a value', async () => {
    expect(await k('null::public.bytea', 'status from items')).toEqual(['k:null'])
    expect(await k('status from items', 'null::public.bytea')).toEqual(['k:null'])
  })

  it('has the NULL of an arm that reaches the common type unchanged or through a conversion that keeps NULL', async () => {
    // the controls: the same type, text among them; the cast of the same pair is no function; two builtin types
    expect(await k('null::text', 'name from items')).toEqual(['k:null!'])
    expect(await k('null::public.user_status', 'status from items')).toEqual(['k:null!'])
    expect(await k('null::public.bytea', 'status from items', catalog)).toEqual(['k:null!'])
    expect(await k('null::int2', 'total from counts')).toEqual(['k:null!'])
    // an untyped NULL takes the type of the other arm
    expect(await k('null', 'status from items')).toEqual(['k:null!'])
  })

  it('leaves an untyped NULL unknown until the arms are given their common type (c23a: F11)', async () => {
    // PostgreSQL resolves the unknown output of a leaf arm with the other arm's type, an array of an application type here:
    // both are NULL of it, and the one row is NULL. It is no `text` that converts to the array
    expect(await k('null', 'null::public.s57_tag[]')).toEqual(['k:null!'])
    expect(await k('null::public.s57_tag[]', 'null')).toEqual(['k:null!'])
    expect(await k("'{x}'", 'null::public.s57_tag[]')).toEqual(['k:nn'])
    // the control: nothing else decides it, so it is the `text` of both arms
    expect(await k('null', 'null')).toEqual(['k:null!'])
  })
})

describe('every set operation builds its columns the same way: what an arm says of its NULLs counts as it reaches the common type (c23a: F1, F4)', () => {
  const converting: TraceCatalog = {
    ...catalog,
    // a one-way implicit cast whose function may be called for NULL: `bytea` to `user_status`
    functionCasts: [{ source: 'public.bytea', target: 'public.user_status' }],
  }
  const op = (name: string, left: string, right: string) =>
    columns(`select ${left} as k ${name} select ${right}`, ['k'], converting)

  it('keeps the NULL of a left arm that reaches the common type, and drops that of one a conversion may map to a value', async () => {
    for (const name of ['except', 'union', 'union all']) {
      // the controls: the same type, or a conversion between built-in types that keeps NULL
      expect(await op(name, 'null::int4', '1::int8')).toEqual(['k:null!'])
      expect(await op(name, 'null::public.user_status', "'ONLINE'::public.user_status")).toEqual([
        'k:null!',
      ])
      // `s59_status_of_bytea` returns a value for NULL: the NULL is no NULL of the column, whatever the other arm
      expect(await op(name, 'null::public.bytea', "'ONLINE'::public.user_status")).toEqual([
        'k:null',
      ])
    }
    // an EXCEPT is its left arm, and the right one has no say in the NULL of its rows
    expect(await op('except', "'ONLINE'::public.user_status", 'null::public.bytea')).toEqual([
      'k:nn',
    ])
  })

  // the rows of the left arm that the right one leaves: a row that a LEFT JOIN did not match is NULL in the columns of the
  // joined side, which a filter on one of them says matched
  const matched = (right: string, left = "'a'::public.bytea") =>
    columns(
      `with j as materialized (
         select r.marker, r.id from items i
         left join (select ${left} as marker, id from items where status is not null) r on r.id = i.id
         except select ${right}
       )
       select id as k from j where marker is not null`,
      ['k'],
      converting
    )

  it('keeps the proof that a join matched across the columns it passes through unchanged, or converts keeping NULL', async () => {
    // the controls: the marker is of the type of the other arm, or converts to it with its NULL
    expect(await matched("'a'::public.bytea, 10150::bigint")).toEqual(['k:nn'])
    expect(await matched('1::int8, 10150::bigint', '1::int4')).toEqual(['k:nn'])
  })

  it('drops the proof that a join matched across a conversion that may map the NULL of the unmatched row to a value (c23a: F1)', async () => {
    // the marker of an unmatched row is NULL, and `s59_status_of_bytea` makes it `ONLINE`: the filter proves no match, and
    // the identifier stays what the join made it, NULL for a row that matched nothing
    expect(await matched("'ONLINE'::public.user_status, 10150::bigint")).toEqual(['k:null!'])
  })
})

describe('the shapes that carry no omission facts are a miss, never a refusal (c22a: F7)', () => {
  // an accepted limit: a set operation and a VALUES row are boundaries for what the sets of a grouping say
  const g = `g as materialized (select id, account_id, count(*) as n from notes group by %SETS%)`
  const union = (sets: string) =>
    columns(
      `with ${g.replace('%SETS%', sets)}
       select coalesce(u.id, u.account_id) as k
       from (select id, account_id from g union all select 1::bigint, 1::bigint) u`,
      ['k']
    )
  const lateral = (sets: string) =>
    columns(
      `with ${g.replace('%SETS%', sets)}
       select coalesce(u.id, u.account_id) as k
       from g cross join lateral (values (g.id, g.account_id)) u(id, account_id)`,
      ['k']
    )

  it('accepts the grand total both columns are omitted from, through UNION ALL and a lateral VALUES row', async () => {
    expect(await union('rollup (id, account_id)')).toEqual(['k:null'])
    expect(await lateral('rollup (id, account_id)')).toEqual(['k:null'])
  })

  it('does not refuse disjoint omissions through them', async () => {
    // the controls: the sets of the two columns never leave both out
    expect(await union('grouping sets ((id), (account_id))')).toEqual(['k:null'])
    expect(await lateral('grouping sets ((id), (account_id))')).toEqual(['k:null'])
  })

  // an EXCEPT is a boundary as well: its right arm may remove the only row that has both columns NULL
  const except = (sets: string, right: string, selected = 'coalesce(u.id, u.account_id)') =>
    columns(
      `with ${g.replace('%SETS%', sets)}
       select ${selected} as k
       from (select id, account_id from g except ${right}) u`,
      ['k']
    )

  it('does not refuse a declaration that an EXCEPT of the grand total makes valid (c23a: F4)', async () => {
    const total = 'select null::bigint, null::bigint'
    expect(await except('grouping sets ((id, account_id), ())', total)).toEqual(['k:null'])
    expect(
      await except(
        'grouping sets ((id, account_id), ())',
        total,
        'case u.id when 10150 then u.id else u.account_id end'
      )
    ).toEqual(['k:null'])
    // accepted limit (c25a): an EXCEPT, a join or a filter above the grouping withholds every refusal, whatever the right arm
    expect(await except('rollup (id, account_id)', 'select 1::bigint, 1::bigint')).toEqual([
      'k:null',
    ])
    expect(
      await except(
        'grouping sets ((id, account_id), ())',
        'select 1::bigint, 1::bigint',
        'case u.id when 10150 then u.id else u.account_id end'
      )
    ).toEqual(['k:null'])
    // accepted limit (c24a): the grand total read without the EXCEPT, in a COALESCE over the items, is a NULL that may be made
    expect(
      await columns(
        `with ${g.replace('%SETS%', 'grouping sets ((id, account_id), ())')}
         select coalesce(id, account_id) as k from g`,
        ['k']
      )
    ).toEqual(['k:null'])
  })

  it('does not refuse the rows an EXCEPT leaves, through a join that saved the NULL of the grand total (c24a: B24 F4)', async () => {
    // the right arm is the grand total, which the join copies: every identifier that remains has a value
    expect(
      await columns(
        `with g as materialized (select id, count(*) as n from notes group by rollup (id)),
              u as materialized (
                select g.id, g.n from (values (1)) t(x) left join g on true
                except select null::bigint, count(*) from notes)
         select id as k from u where n is not null`,
        ['k']
      )
    ).toEqual(['k:null'])
  })
})

describe('a named column projection of a join over the sets (c22a: B22 F8, c24a)', () => {
  const labelsOf = (from: string) => `with labels as materialized (
      select case when status is null then 'none'::text end as a,
             case when status is not null then 'some'::text end as b,
             id::text as c
      from ${from}),
    g as materialized (select a, b, c, count(*) as n from labels group by grouping sets ((a, b), (c)))`
  const joined = `from public.items i left join g on g.c = i.id::text or g.c is null`
  const through = (projection: string, outer: string, where = 'where n is not null') =>
    columns(
      `${labelsOf('items')}, j as materialized (select ${projection} ${joined}) select ${outer} as k from j ${where}`,
      ['k']
    )

  it('still refuses the columns of an unmatched join, and a column of the sets read alone', async () => {
    // the controls: no match is proven, and one column keeps the NULL of the set that omits it
    expect(await through('g.a, g.b, g.c, g.n', 'coalesce(a, b, c)', '')).toEqual(['k:null!'])
    expect(await through('g.*', 'coalesce(a, b, c)', '')).toEqual(['k:null!'])
    expect(await through('g.a, g.b, g.c, g.n', 'a')).toEqual(['k:null!'])
    expect(await through('g.*', 'a')).toEqual(['k:null!'])
  })

  it('keeps the match to the use of the SELECT that was filtered', async () => {
    // the filter of one use of `j` proves nothing for another
    const uses = (outer: string) =>
      columns(
        `${labelsOf('items')}, j as materialized (select g.a, g.b, g.c, g.n ${joined})
         select ${outer} as k from j x, j y where x.n is not null`,
        ['k']
      )
    expect(await uses('coalesce(x.a, x.b, x.c)')).toEqual(['k:null'])
    expect(await uses('coalesce(y.a, y.b, y.c)')).toEqual(['k:null!'])
  })

  it('reads a view that selects the columns by name as the SELECT it is', async () => {
    const matched: CatalogRelation = {
      schema: 'public',
      name: 'matched',
      kind: 'view',
      columns: [col('a', 'text'), col('b', 'text'), col('c', 'text'), col('n', 'bigint')],
      definition: `WITH labels AS MATERIALIZED (SELECT CASE WHEN items.status IS NULL THEN 'none'::text ELSE NULL::text END AS a, CASE WHEN items.status IS NOT NULL THEN 'some'::text ELSE NULL::text END AS b, items.id::text AS c FROM public.items), g AS MATERIALIZED (SELECT labels.a, labels.b, labels.c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((labels.a, labels.b), (labels.c))) SELECT g.a, g.b, g.c, g.n FROM public.items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL;`,
    }
    const over: TraceCatalog = { ...catalog, relations: [...catalog.relations, matched] }
    const view = (outer: string, where: string) =>
      columns(`select ${outer} as k from matched ${where}`, ['k'], over)
    expect(await view('coalesce(a, b, c)', 'where n is not null')).toEqual(['k:null'])
    expect(await view('coalesce(a, b, c)', '')).toEqual(['k:null!'])
    expect(await view('a', 'where n is not null')).toEqual(['k:null!'])
  })
})

describe('the NULLs of the sets, read after the grouping (c23c: B23 F3, F6, F7; c24a)', () => {
  // `stock` is the table the review reads: the identifiers have a value in every row, the status does not
  const stock: CatalogRelation = {
    schema: 'public',
    name: 'stock',
    kind: 'table',
    columns: [
      col('id', 'bigint', true),
      col('account_id', 'bigint', true),
      col('status', 'public.user_status'),
      col('name', 'text'),
    ],
  }
  const own: TraceCatalog = { ...catalog, relations: [...catalog.relations, stock] }
  const totals = `g as materialized (
      select id, account_id, status, count(*) as n from stock
      group by grouping sets ((id, account_id, status), ()))`

  describe('a predicate that reads the SELECT leaves the NULL of its sets a NULL that may be made (F3)', () => {
    const where = (outer: string, filter: string, from = 'g') =>
      columns(`with ${totals} select ${outer} as k from ${from} ${filter}`, ['k'], own)

    it('refuses the column read alone, and a CASE or a COALESCE over the items is no more than possible', async () => {
      // the grand total omits `id`
      expect(await where('id', '')).toEqual(['k:null!'])
      // accepted limit (c24a): a CASE or a COALESCE over the items is a NULL that may be made, and a predicate that reads the
      // SELECT (whichever sets it leaves) says no more about its NULLs than that
      expect(await where('case when n > 1 then id else account_id end', '')).toEqual(['k:null'])
      expect(await where('coalesce(id, account_id)', '')).toEqual(['k:null'])
      expect(await where('id', 'where status is not null')).toEqual(['k:null'])
      expect(await where('id', 'where n > 1')).toEqual(['k:null'])
    })

    it('withholds the refusal where the SELECT is joined to itself (accepted limit, c25a)', async () => {
      // a join above the grouping may remove the row of the grand total, whichever use the predicate reads
      expect(await where('x.id', 'where y.status is not null', 'g x, g y')).toEqual(['k:null'])
    })
  })

  describe('a NULL a CASE made below the grouping keeps its own reason (F6)', () => {
    const labels = `labels as materialized (
        select case when status is null then 'none'::text end as a, id::text as c from stock)`
    const over = (outer: string, select = 'a, c') =>
      columns(
        `with ${labels}, g as materialized (select ${select} from labels group by a, rollup (c)) select ${outer} as k from g`,
        ['k'],
        own
      )

    it('refuses the key alone, and a CASE over it, which keep the NULL as before', async () => {
      expect(await over('a')).toEqual(['k:null!'])
      expect(await over('case when c is null then a else a end')).toEqual(['k:null!'])
    })

    it('leaves a COALESCE of the key and the rolled-up column a NULL that may be made (accepted limit)', async () => {
      expect(await over('coalesce(a, c)')).toEqual(['k:null'])
      expect(await over('coalesce(a, c)', '*')).toEqual(['k:null'])
      expect(await over('coalesce(a, c)', 'labels.a, labels.c')).toEqual(['k:null'])
      // under a strict operator and in a nested COALESCE
      expect(await over("coalesce(a || 'x', c)")).toEqual(['k:null'])
      expect(await over('coalesce(coalesce(a, c), c)')).toEqual(['k:null'])
    })

    it('is no NULL of a set where the key has no NULL of the query, or the NULL is made after the sets', async () => {
      // the controls: the stored NULLs of `name`, and a CASE over the columns of the sets that gives the omitted rows a value
      expect(
        await columns(
          `with kept as materialized (select name as d, id::text as c from stock),
                g as materialized (select d, c from kept group by d, rollup (c))
           select coalesce(d, c) as k from g`,
          ['k'],
          own
        )
      ).toEqual(['k:null'])
      expect(
        await columns(
          `with ${labels}, g as materialized (select a, c from labels group by a, rollup (c))
           select coalesce(case when c is null then 'all'::text end, a) as k from g`,
          ['k'],
          own
        )
      ).toEqual(['k:null'])
      // a value in every row next to the NULL group
      expect(await over("coalesce(a, 'x'::text)")).toEqual(['k:nn'])
    })
  })

  describe('a named projection through the sets leaves a match no recovery of the columns the sets keep (F7)', () => {
    const joined = (
      group: string,
      outer: string,
      filter: string,
      select = 'r.id as rid, r.account_id as acct'
    ) =>
      columns(
        `with j as materialized (
           select ${select}
           from stock l left join stock r on r.id = l.id and l.status is not null
           group by ${group})
         select ${outer} as k from j ${filter}`,
        ['k'],
        own
      )

    // accepted limit (c24a): there is no join or named-projection recovery through a grouping with sets, and a predicate that
    // reads the SELECT leaves the NULLs of its sets a NULL that may be made
    it('proves nothing for the columns a set keeps where the filter says the join matched', async () => {
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'acct', 'where rid is not null')
      ).toEqual(['k:null'])
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'rid', 'where acct is not null')
      ).toEqual(['k:null'])
      expect(await joined('r.account_id, rollup (r.id)', 'acct', 'where rid is not null')).toEqual([
        'k:null',
      ])
      expect(await joined('r.account_id, rollup (r.id)', 'rid', 'where acct is not null')).toEqual([
        'k:null',
      ])
    })

    it('keeps the NULL of an unmatched join below the grouping where no filter is above it', async () => {
      // the controls: nothing between the grouping and the output removes a row
      expect(await joined('r.id, r.account_id, rollup (l.id)', 'acct', '')).toEqual(['k:null!'])
      expect(await joined('r.account_id, rollup (r.id)', 'acct', '')).toEqual(['k:null!'])
      // accepted limit (c25a): any filter above the grouping withholds the refusal, whatever it reads
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'acct', 'where l.id is not null')
      ).toEqual(['k:null'])
    })
  })
})

describe('what a grouping set makes of a column, and what is no NULL of it (c24a)', () => {
  const converting: TraceCatalog = {
    ...catalog,
    // a one-way implicit cast whose function may be called for NULL: `bytea` to `user_status`
    functionCasts: [{ source: 'public.bytea', target: 'public.user_status' }],
  }

  describe('a USING column is of unknown identity against the column of either side, and has one of its own (B24 F1, c25a: B25 F3)', () => {
    const merged = (type: string) =>
      columns(
        `with j as materialized (
           select r.id as rid, r.account_id as acct
           from (values (10170::bigint)) l(lid)
           join notes r on r.id = l.lid
           left join (values (10170::${type})) v(id) using (id)
           group by id, r.account_id, rollup (r.id))
         select rid as k from j`,
        ['k']
      )

    it('proves nothing for `r.id` whatever the type of the merged column, and refuses nothing', async () => {
      // `id` is `r.id` or the `numeric` PostgreSQL makes of it: the tracer takes a merged column for another expression
      // than either side's, so `r.id` is neither the kept item nor the rolled-up one. A missed refusal (an accepted limit)
      expect(await merged('bigint')).toEqual(['k:null'])
      expect(await merged('numeric')).toEqual(['k:null'])
    })

    it('proves the merged column by an ordinary predicate on it', async () => {
      const filtered = (where: string) =>
        columns(
          `select id as k from (values (null::bigint), (1::bigint)) a(id)
           left join (values (1::numeric)) b(id) using (id) ${where}`,
          ['k']
        )
      expect(await filtered('where id is not null')).toEqual(['k:nn'])
      // the VALUES column has a NULL the query makes: no proof, and the declaration is refused
      expect(await filtered('')).toEqual(['k:null!'])
    })
  })

  describe('a NULL the query makes is no NULL of a COALESCE or a CASE where the conversion to the result gives it a value (B24 F3)', () => {
    const coalesced =
      'select coalesce(null::public.bytea, null::public.user_status) as k from items'
    // the NULL branch is the CASE's own NULL where nothing converts it
    const cased = 'select case when id > 1 then null::public.bytea else status end as k from items'

    it('drops the NULL of a typed NULL constant that a cast function converts', async () => {
      for (const sql of [coalesced, cased])
        expect([sql, await columns(sql, ['k'], converting)]).toEqual([sql, ['k:null']])
    })

    it('keeps it where no cast function is called for NULL', async () => {
      for (const sql of [coalesced, cased])
        expect([sql, await columns(sql, ['k'])]).toEqual([sql, ['k:null!']])
    })
  })

  describe('a set operation keeps the type it resolved for the next one (B24 F5)', () => {
    it('keeps the NULL of the first arm through a second set operation over an array of an application type', async () => {
      expect(
        await columns(
          "select null as k union all select '{}'::public.s57_tag[] union all select '{x}'::public.s57_tag[]",
          ['k'],
          converting
        )
      ).toEqual(['k:null!'])
    })
  })

  describe('the NULL a CASE makes with no ELSE keeps its refusal after a predicate over the grouped output (B24 F7)', () => {
    const over = (where: string) =>
      columns(
        `with g as materialized (select id, status, count(*) as n from items group by grouping sets ((id, status), ())),
              p as materialized (select status, case when n > 1 then id end as k from g)
         select k from p ${where}`,
        ['k']
      )

    it('refuses the CASE with or without the predicate', async () => {
      expect(await over('')).toEqual(['k:null!'])
      expect(await over('where status is not null')).toEqual(['k:null!'])
    })
  })

  describe('a predicate over the sets under an outer join is a NULL that may be made (B24 F9)', () => {
    it('has no refusal where a filter on a column of the sets says the join matched (accepted limit)', async () => {
      expect(
        await columns(
          `with g as materialized (select id, name, status from items group by grouping sets ((id, name, status), ()))
           select g.id as k from (values (1)) t(x) left join g on true where g.status is not null`,
          ['k']
        )
      ).toEqual(['k:null'])
    })
  })
})

describe('a grouping NULL is refused only where nothing between the grouping and the output can remove a row (c25a: B25 F4-F8)', () => {
  // `g` is the grouping SELECT: the grand total has no `id`, and the one outside is a SELECT over it
  const g = `with g as materialized (select id, count(*) as n from notes group by rollup (id))`
  const over = (outer: string) => columns(`${g} ${outer}`, ['k'])

  it('refuses the column of a plain projection: a rename, an ORDER BY, a wrapper, a strict operator or cast', async () => {
    for (const outer of [
      'select id as k from g',
      'select id as k from g order by 1',
      'select s.k from (select id as k from g) s',
      'select k from (select id as k from g) s order by k',
      'select id + 1 as k from g',
      'select id::text as k from g',
    ])
      expect([outer, await over(outer)]).toEqual([outer, ['k:null!']])
    // the grouping SELECT is the body: its own WHERE is below the grouping, and an ORDER BY removes no row
    for (const sql of [
      'select id as k from notes group by rollup (id)',
      'select id as k from notes group by rollup (id) order by 1',
      'select id as k from notes where account_id > 0 group by rollup (id)',
    ])
      expect([sql, await columns(sql, ['k'])]).toEqual([sql, ['k:null!']])
  })

  it('withholds the refusal where a filter, a join, a limit, a DISTINCT, an aggregate or a set operation is above', async () => {
    for (const outer of [
      'select id as k from g where n > 0',
      'select id as k from g where exists (select 1)',
      'select id as k from g limit 10',
      'select id as k from g offset 1',
      'select id as k from g fetch first 5 rows only',
      'select distinct id as k from g',
      'select distinct on (n) id as k from g',
      'select id as k from g group by id',
      'select id as k from g group by id having count(*) > 0',
      'select id as k from g join (values (1)) v(x) on true',
      'select id as k from g left join (values (1)) v(x) on v.x = g.n',
      'select id as k from g cross join lateral (select 1) l',
      'select id as k from g, (values (1)) v(x)',
      'select id as k from g union all select 1',
      'select id as k from g except select 1',
      // a wrapper that has one of them strips the mark of every column it outputs
      'select k from (select id as k from g where n > 0) s',
      'select k from (select id as k from g limit 10) s order by k',
    ])
      expect([outer, await over(outer)]).toEqual([outer, ['k:null']])
  })

  it('withholds the refusal where the grouping SELECT has a HAVING of its own', async () => {
    for (const sql of [
      'select id as k from notes group by rollup (id) having count(*) > 0',
      'with g as materialized (select id from notes group by rollup (id) having count(*) > 0) select id as k from g',
    ])
      expect([sql, await columns(sql, ['k'])]).toEqual([sql, ['k:null']])
  })

  it('reads a mark inside a sublink as stripped, and keeps the NULL an independent CASE makes after a filter', async () => {
    expect(await over('select (select id from g limit 1) as k')).toEqual(['k:null'])
    // a CASE with no ELSE is a NULL of its own, not a grouping mark: the filter does not take it away
    expect(
      await columns(
        `with p as materialized (select case when n > 1 then id end as k from (select id, count(*) as n from notes group by id) s)
         select k from p where k is null or k > 0`,
        ['k']
      )
    ).toEqual(['k:null!'])
  })
})
