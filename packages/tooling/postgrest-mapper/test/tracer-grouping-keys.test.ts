import { createTracer, type CatalogRelation, type TraceCatalog, type Tracer } from '../src'

/**
 * A selected expression and a grouping item are matched as typed expressions: a cast of a value to the type it has,
 * type modifier included, is dropped from both (PostgreSQL removes it), so the match is exact and the NULL is the
 * query's own (`queryNull`). The type of a value is a fact only where the tracer knows it exactly, a catalog column's
 * declared type among them; any other cast keeps the expression another one, and a match made past it only says the NULL
 * is possible. The NULLs a grouping set makes are followed per set: a strict expression is NULL in the sets of any of
 * its operands, COALESCE and CASE where every result is.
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

describe('a cast of a value to its own type is no part of the key', () => {
  it('on the grouping item, with a selected column that is the item', async () => {
    expect(
      await columns('select name, count(*) as n from items group by rollup (name::text)', [
        'name',
        'n',
      ])
    ).toEqual(['name:null!', 'n:nn'])
  })

  it('on the selected side of a bare item, with a converting cast or not', async () => {
    expect(
      await columns(
        'select name::text as a, id::bigint as b, count(*) as n from items group by rollup (name, id)',
        ['a', 'b', 'n']
      )
    ).toEqual(['a:null!', 'b:null!', 'n:nn'])
    expect(
      await columns('select name::varchar as a, count(*) as n from items group by rollup (name)', [
        'a',
        'n',
      ])
    ).toEqual(['a:null!', 'n:nn'])
  })

  it('inside an expression, on either side', async () => {
    const sql = (item: string, selected: string) =>
      `select id, ${selected} as amount from items group by id, rollup (${item})`
    expect(await columns(sql('id::bigint * 2.5', 'id * 2.5'), ['id', 'amount'])).toEqual([
      'id:nn',
      'amount:null!',
    ])
    expect(await columns(sql('id * 2.5', 'id::bigint * 2.5'), ['id', 'amount'])).toEqual([
      'id:nn',
      'amount:null!',
    ])
  })

  it('of a schema-qualified type, behind a subquery and a star', async () => {
    const from = '(select status from items where status is not null) s'
    expect(
      await columns(
        `select s.*, count(*) as n from ${from} group by rollup (s.status::public.user_status)`,
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
    expect(
      await columns(
        `select s.status, count(*) as n from ${from} group by rollup (s.status::public.user_status)`,
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
  })
})

describe('a cast that changes the type, or its modifier, makes another expression', () => {
  it('is a possible NULL, not the query being sure of it', async () => {
    // `varchar` is not `text`: the item may be the column, and `id` fixes it in every set
    expect(
      await columns(
        'select id, name, count(*) as n from items group by id, rollup (name::varchar)',
        ['id', 'name', 'n']
      )
    ).toEqual(['id:nn', 'name:null', 'n:nn'])
    // a type modifier on the item, and none on the column
    expect(
      await columns(
        'select id, price, count(*) as n from items group by id, rollup (price::numeric(10,0))',
        ['id', 'price', 'n']
      )
    ).toEqual(['id:nn', 'price:null', 'n:nn'])
    expect(
      await columns(
        'select items.*, count(*) as n from items group by id, rollup (price::numeric(10,0))',
        ['id', 'name', 'price', 'status', 'tag', 'n']
      )
    ).toEqual(['id:nn', 'name:null', 'price:null', 'status:null', 'tag:null', 'n:nn'])
  })

  it('is an identity only when the column carries that very modifier', async () => {
    // a bare `numeric` over `numeric(10,2)` drops the modifier
    expect(
      await columns(
        'select id, price, count(*) as n from items group by id, rollup (price::numeric)',
        ['id', 'price', 'n']
      )
    ).toEqual(['id:nn', 'price:null', 'n:nn'])
    // the modifier repeated is the column's own: the cast is removed, and the item is the column
    expect(
      await columns(
        'select id, price, count(*) as n from items group by id, rollup (price::numeric(10,2))',
        ['id', 'price', 'n']
      )
    ).toEqual(['id:nn', 'price:null!', 'n:nn'])
    expect(
      await columns('select id, tag, count(*) as n from items group by id, rollup (tag::varchar)', [
        'id',
        'tag',
        'n',
      ])
    ).toEqual(['id:nn', 'tag:null', 'n:nn'])
  })

  it('is not an identity when a bare name is no pg_catalog type', async () => {
    expect(
      await columns(
        'select status, count(*) as n from items group by rollup (status::user_status)',
        ['status', 'n']
      )
    ).toEqual(['status:null', 'n:nn'])
  })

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

describe('the exact type of a derived value, modifier included (c17a: F2, F4, F5)', () => {
  const cte = (item: string) =>
    `with s as materialized (select price::numeric(10,0) as x from items)
     select x, count(*) as n from s group by ${item}, rollup (x)`

  it('keeps the modifier of a CTE column, so a cast that removes it makes another item', async () => {
    expect(await columns(cte('x::numeric'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
    // the controls: the modifier repeated is the column, and another modifier is another expression
    expect(await columns(cte('x::numeric(10,0)'), ['x', 'n'])).toEqual(['x:nn', 'n:nn'])
    expect(await columns(cte('x::numeric(12,0)'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
  })

  it('keeps it through a subquery and a star', async () => {
    const sub = '(select price::numeric(10,0) as x from items) s'
    expect(
      await columns(`select s.*, count(*) as n from ${sub} group by x::numeric, rollup (x)`, [
        'x',
        'n',
      ])
    ).toEqual(['x:null!', 'n:nn'])
    expect(
      await columns(`select x, count(*) as n from ${sub} group by rollup (x::numeric(10,0))`, [
        'x',
        'n',
      ])
    ).toEqual(['x:null!', 'n:nn'])
  })

  it('removes every cast of a nested identity, and keeps the one that is not', async () => {
    const nested = (item: string) =>
      columns(`select id, price, count(*) as n from items group by id, rollup (${item})`, [
        'id',
        'price',
        'n',
      ])
    expect(await nested('(price::numeric(10,2))::numeric(10,2)')).toEqual([
      'id:nn',
      'price:null!',
      'n:nn',
    ])
    // the inner cast removes the modifier, so the outer one is no identity
    expect(await nested('(price::numeric)::numeric(10,2)')).toEqual(['id:nn', 'price:null', 'n:nn'])
    expect(await nested('(price::numeric(10,2))::numeric')).toEqual(['id:nn', 'price:null', 'n:nn'])
  })

  it('knows the absence of a modifier where the expression cannot carry one', async () => {
    const sub = '(select price * 2 as x from items) s'
    // an operator's result has none: the cast to the bare type is an identity, and one with a modifier is not
    expect(
      await columns(`select x, count(*) as n from ${sub} group by rollup (x::numeric)`, ['x', 'n'])
    ).toEqual(['x:null!', 'n:nn'])
    expect(
      await columns(`select x, count(*) as n from ${sub} group by rollup (x::numeric(10,2))`, [
        'x',
        'n',
      ])
    ).toEqual(['x:null', 'n:nn'])
    // a function call is not known to carry none
    expect(
      await columns(
        'select x, count(*) as n from (select abs(price) as x from items) s group by rollup (x::numeric)',
        ['x', 'n']
      )
    ).toEqual(['x:null', 'n:nn'])
  })

  it('keeps it through a UNION only where both arms have it', async () => {
    const union = (right: string) =>
      `select x, count(*) as n from (select price::numeric(10,0) as x from items union all select ${right} as x from items) s
       group by rollup (x::numeric(10,0))`
    expect(await columns(union('price::numeric(10,0)'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
    expect(await columns(union('price::numeric(12,0)'), ['x', 'n'])).toEqual(['x:null', 'n:nn'])
    expect(await columns(union('abs(price)'), ['x', 'n'])).toEqual(['x:null', 'n:nn'])
  })

  it('is the declared type of a catalog column, whatever its modifier is written like', async () => {
    const at = (cast: string) =>
      columns(`select at, count(*) as n from stamps group by rollup (at::${cast})`, ['at', 'n'])
    expect(await at('timestamp(3)')).toEqual(['at:null!', 'n:nn'])
    expect(await at('timestamp(6)')).toEqual(['at:null', 'n:nn'])
    expect(await at('timestamp')).toEqual(['at:null', 'n:nn'])
    expect(await at('timestamptz(3)')).toEqual(['at:null', 'n:nn'])
    const names = (cast: string) =>
      columns(`select names, count(*) as n from stamps group by rollup (names::${cast})`, [
        'names',
        'n',
      ])
    expect(await names('text[]')).toEqual(['names:null!', 'n:nn'])
    expect(await names('varchar[]')).toEqual(['names:null', 'n:nn'])
    expect(await names('text')).toEqual(['names:null', 'n:nn'])
    // a modifier the tracer cannot read is no known absence: `scaled` may be the item, and is not proven to be
    expect(
      await columns('select scaled, count(*) as n from stamps group by rollup (scaled::numeric)', [
        'scaled',
        'n',
      ])
    ).toEqual(['scaled:null', 'n:nn'])
  })

  it('is the declared type of a column whose contents are not followed', async () => {
    // a materialized view: opaque, and its enum column is still `public.user_status`
    const from = '(select status from counts where status is not null) s'
    expect(
      await columns(
        `select s.*, count(*) as n from ${from} group by rollup (s.status::public.user_status)`,
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
    expect(
      await columns(
        `select s.status, count(*) as n from ${from} group by rollup (s.status::public.user_status)`,
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
    expect(
      await columns(
        'select status, count(*) as n from counts group by rollup (status::public.user_status)',
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
    // the control: the bare name is no pg_catalog type
    expect(
      await columns(
        'select status, count(*) as n from counts group by rollup (status::user_status)',
        ['status', 'n']
      )
    ).toEqual(['status:null', 'n:nn'])
    // a view column computed from an enum value
    expect(
      await columns(
        'select status, count(*) as n from computed group by rollup (status::public.user_status)',
        ['status', 'n']
      )
    ).toEqual(['status:null!', 'n:nn'])
  })
})

describe('a bare cast target that the search path of a function body can resolve to another type (c17a: F3)', () => {
  // `int4` of a schema that comes before `pg_catalog`, as `cast_c.int4` is a text domain in the test database
  const withTypes = (names: string[] | null): TraceCatalog => ({
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: names === null ? null : [{ schema: 'shadow', names, complete: true }],
    },
  })
  const sql = (target: string) =>
    `select id, count(*) as n from items group by ${target}, rollup (id)`

  it('keeps the cast where a schema before pg_catalog defines the name', async () => {
    expect(await columns(sql('id::int8'), ['id', 'n'], withTypes(['int8']))).toEqual([
      'id:null!',
      'n:nn',
    ])
    // the path cannot be read: the name may be shadowed, which no proof may rest on either way (c18a: F4)
    expect(await columns(sql('id::int8'), ['id', 'n'], withTypes(null))).toEqual([
      'id:null',
      'n:nn',
    ])
  })

  it('drops it where no such schema does, or the spelling cannot be shadowed', async () => {
    for (const types of [[], ['text'], ['int8']]) {
      for (const target of ['pg_catalog.int8', 'bigint']) {
        expect(await columns(sql(`id::${target}`), ['id', 'n'], withTypes(types))).toEqual([
          'id:nn',
          'n:nn',
        ])
      }
    }
    expect(await columns(sql('id::int8'), ['id', 'n'], withTypes([]))).toEqual(['id:nn', 'n:nn'])
    // a view has no search path of its own: pg_get_viewdef qualifies the names
    expect(await columns(sql('id::int8'), ['id', 'n'])).toEqual(['id:nn', 'n:nn'])
  })

  it('applies to the selected side as well', async () => {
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

describe('the NULLs a grouping set makes, per set (c17a: F6)', () => {
  const sql = (item: string, selected: string) =>
    `select ${selected} as k, count(*) as n from notes group by ${item}`
  const k = (item: string, selected: string) => columns(sql(item, selected), ['k', 'n'])

  it('keeps a CASE branch that does not read the omitted column from making the result NULL', async () => {
    expect(await k('rollup (id)', 'case when id is null then 0 else id end')).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(await k('rollup (id)', 'case when id is null then id else 0 end')).toEqual([
      'k:null',
      'n:nn',
    ])
    // the controls: every result is NULL where the column is omitted
    expect(await k('rollup (id)', 'case when id > 1 then id else id end')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('rollup (id)', 'case when id > 1 then id else id + 1 end')).toEqual([
      'k:null!',
      'n:nn',
    ])
  })

  it('keeps COALESCE of columns that no set omits together from being NULL', async () => {
    expect(await k('grouping sets ((id), (account_id))', 'coalesce(id, account_id)')).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(
      await k('grouping sets ((id, account_id), (id), (account_id))', 'coalesce(id, account_id)')
    ).toEqual(['k:null', 'n:nn'])
    // the controls: a set that omits both
    expect(await k('rollup (id, account_id)', 'coalesce(id, account_id)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('cube (id, account_id)', 'coalesce(id, account_id)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('grouping sets ((id), (account_id), ())', 'coalesce(id, account_id)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('rollup ((id, account_id))', 'coalesce(id, account_id)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    // a column every set keeps: COALESCE stays withheld from the proof, but no set makes it NULL
    expect(await k('id, rollup (account_id)', 'coalesce(id, account_id)')).toEqual([
      'k:null',
      'n:nn',
    ])
  })

  it('takes the union of the sets for a strict expression, and the intersection for COALESCE inside it', async () => {
    expect(await k('grouping sets ((id), (account_id))', 'id + account_id')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('grouping sets ((id), (account_id))', 'coalesce(id, account_id) + 1')).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(await k('rollup (id, account_id)', 'coalesce(id, account_id) + 1')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(
      await k('grouping sets ((id), (account_id))', 'coalesce(id::text, account_id::text)')
    ).toEqual(['k:null', 'n:nn'])
    expect(await k('grouping sets ((id), (account_id))', 'id::text || account_id::text')).toEqual([
      'k:null!',
      'n:nn',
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

describe('an identity the tracer cannot read never shows two expressions to differ (c18a: F4)', () => {
  const shadowing = (names: string[], complete: boolean): TraceCatalog => ({
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: [{ schema: 'shadow', names, complete }],
    },
  })
  const sql = (target: string) =>
    `select id, count(*) as n from items group by ${target}, rollup (id)`

  it('is unknown where the schema before pg_catalog is not listed entirely and lacks the name', async () => {
    // `shadow.int8` may exist, so the item may be `id` itself (PostgreSQL drops the cast to the builtin): no certain NULL
    expect(await columns(sql('id::int8'), ['id', 'n'], shadowing(['int4'], false))).toEqual([
      'id:null',
      'n:nn',
    ])
    expect(await columns(sql('id::int8'), ['id', 'n'], shadowing([], false))).toEqual([
      'id:null',
      'n:nn',
    ])
  })

  it('is a certain difference where the catalog says what the name is', async () => {
    // the schema lists `int8`: it is a user type, so the item is another expression and the omitted `id` is NULL
    expect(await columns(sql('id::int8'), ['id', 'n'], shadowing(['int8'], false))).toEqual([
      'id:null!',
      'n:nn',
    ])
    // the schema is listed entirely and has no such type: the builtin, so the cast is the identity
    expect(await columns(sql('id::int8'), ['id', 'n'], shadowing(['int4'], true))).toEqual([
      'id:nn',
      'n:nn',
    ])
    // a spelling that cannot be shadowed
    expect(
      await columns(sql('id::pg_catalog.int8'), ['id', 'n'], shadowing(['int4'], false))
    ).toEqual(['id:nn', 'n:nn'])
  })

  it('is unknown where the operand has no exact type, a modifier of a kind the tracer does not read', async () => {
    const scaled = (item: string) =>
      columns(`select scaled, count(*) as n from stamps group by ${item}, rollup (scaled)`, [
        'scaled',
        'n',
      ])
    expect(await scaled('scaled::numeric')).toEqual(['scaled:null', 'n:nn'])
    // the control: a column whose exact type is known is a certain difference
    expect(
      await columns(
        'select price, count(*) as n from items group by price::numeric, rollup (price)',
        ['price', 'n']
      )
    ).toEqual(['price:null!', 'n:nn'])
  })

  it('leaves the selected side no certain NULL either', async () => {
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

  it('does not take a cast to the other type for an identity', async () => {
    const sql = (target: string) =>
      `select x, count(*) as n from dotted group by x::${target}, rollup (x)`
    expect(await columns(sql('"public.a".b'), ['x', 'n'], dots)).toEqual(['x:null!', 'n:nn'])
    // the control: the type itself is the identity, and the item is the column in every set
    expect(await columns(sql('public."a.b"'), ['x', 'n'], dots)).toEqual(['x:nn', 'n:nn'])
  })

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

describe('the exact type of what the tracer knows the type of (c18a: F3)', () => {
  const cte = (body: string, item: string) =>
    `with s as materialized (${body}) select x, count(*) as n from s group by ${item}`

  it('is the type of count(), so a cast to it is the identity', async () => {
    const count = 'select count(*) as x from items'
    expect(await columns(cte(count, 'rollup (x::bigint)'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
    expect(await columns(cte(count, 'x::bigint, rollup (x)'), ['x', 'n'])).toEqual(['x:nn', 'n:nn'])
    // the control: another type is another expression
    expect(await columns(cte(count, 'x::int4, rollup (x)'), ['x', 'n'])).toEqual([
      'x:null!',
      'n:nn',
    ])
    expect(await columns(cte(count, 'rollup (x::numeric)'), ['x', 'n'])).toEqual(['x:null', 'n:nn'])
  })

  it('is the type of a VALUES column whose rows agree', async () => {
    const values = 'select * from (values (1::bigint), (2::bigint)) as v(x)'
    expect(await columns(cte(values, 'rollup (x::bigint)'), ['x', 'n'])).toEqual([
      'x:null!',
      'n:nn',
    ])
    expect(await columns(cte(values, 'x::bigint, rollup (x)'), ['x', 'n'])).toEqual([
      'x:nn',
      'n:nn',
    ])
    // rows of two numeric types are of the wider one (c19a: F9, the tracer settled it as unknown before)
    const mixed = 'select * from (values (1), (2::bigint)) as v(x)'
    expect(await columns(cte(mixed, 'x::bigint, rollup (x)'), ['x', 'n'])).toEqual(['x:nn', 'n:nn'])
  })

  it('is the type of a builtin aggregate with an established result type', async () => {
    const aggregate = 'select bool_and(id > 1) as x from items group by name'
    expect(await columns(cte(aggregate, 'rollup (x::boolean)'), ['x', 'n'])).toEqual([
      'x:null!',
      'n:nn',
    ])
    expect(await columns(cte(aggregate, 'x::boolean, rollup (x)'), ['x', 'n'])).toEqual([
      'x:nn',
      'n:nn',
    ])
    const array = 'select array_agg(id) as x from items group by name'
    expect(await columns(cte(array, 'x::bigint[], rollup (x)'), ['x', 'n'])).toEqual([
      'x:nn',
      'n:nn',
    ])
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

  it('still refuses the CASE alone, and a NULL that every set makes', async () => {
    expect(await k('case when id is not null then id end', 'id')).toEqual(['k:null!', 'n:nn'])
    expect(await k('case when id is not null then id end', both)).toEqual(['k:null!', 'n:nn'])
    // a NULL constant is NULL in every set: with the set that omits the column, COALESCE is NULL there
    expect(await k('coalesce(null, account_id)', both)).toEqual(['k:null!', 'n:nn'])
    expect(await k('coalesce(null, id, account_id)', both)).toEqual(['k:null', 'n:nn'])
    expect(await k('coalesce(null, id)', 'rollup (id)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('coalesce(null::bigint, id)', 'rollup (id)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('coalesce(case when id is not null then id end, id)', 'rollup (id)')).toEqual([
      'k:null!',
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

describe('the exact type of VALUES, COALESCE and CASE inputs is the common type, not the first one (c19a: F1, F9)', () => {
  const cte = (body: string, item: string, selected = 'x') =>
    `with s(x) as materialized (${body}) select ${selected}, count(*) as n from s group by ${item}`

  it('is the base type of a domain that meets an input of no type', async () => {
    // `x` is `text`, not the domain: a cast to the domain is another expression, and `x is not null` is the rollup item
    const items = '(x::public.req is not null), rollup (x is not null)'
    expect(
      await columns(
        cte("values ('a'::public.req), ('b')", items, 'x is not null as present'),
        ['present', 'n'],
        withReq
      )
    ).toEqual(['present:null!', 'n:nn'])
    // the control: when every row is the domain, it is the type, and the cast to it the identity
    expect(
      await columns(
        cte("values ('a'::public.req), ('b'::public.req)", items, 'x is not null as present'),
        ['present', 'n'],
        withReq
      )
    ).toEqual(['present:nn', 'n:nn'])
    // the cast to the base type is the identity of the first, not of the second
    expect(
      await columns(cte("values ('a'::public.req), ('b')", 'rollup (x::text)'), ['x', 'n'], withReq)
    ).toEqual(['x:null!', 'n:nn'])
    expect(
      await columns(
        cte("values ('a'::public.req), ('b'::public.req)", 'rollup (x::text)'),
        ['x', 'n'],
        withReq
      )
    ).toEqual(['x:null', 'n:nn'])
  })

  it('is text for inputs that are all of no type', async () => {
    const strings = "values ('one'), ('two')"
    expect(await columns(cte(strings, 'rollup (x::text)'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
    expect(await columns(cte(strings, 'x::text, rollup (x)'), ['x', 'n'])).toEqual(['x:nn', 'n:nn'])
    // the control: another type is another expression
    expect(await columns(cte(strings, 'rollup (x::varchar)'), ['x', 'n'])).toEqual([
      'x:null',
      'n:nn',
    ])
  })

  it('is the wider of two numeric types', async () => {
    const mixed = 'values (1), (2::bigint)'
    expect(await columns(cte(mixed, 'rollup (x::bigint)'), ['x', 'n'])).toEqual(['x:null!', 'n:nn'])
    expect(await columns(cte(mixed, 'rollup (x::numeric)'), ['x', 'n'])).toEqual(['x:null', 'n:nn'])
    // numeric converts to float4 implicitly and float4 to numeric does not: the common type is float4, float8 another
    expect(
      await columns(cte('values (1.5), (2::float4)', 'rollup (x::float4)'), ['x', 'n'])
    ).toEqual(['x:null!', 'n:nn'])
    expect(
      await columns(cte('values (1.5), (2::float4)', 'rollup (x::float8)'), ['x', 'n'])
    ).toEqual(['x:null', 'n:nn'])
  })

  it('is the type of the first of two text types: the order decides (c20a: F2, F11)', async () => {
    // select_common_type keeps the first type that is no unknown one, and text, varchar and bpchar convert to each other
    // implicitly: the cast to the first type is the identity (`x` is the item, NULL in the grand total), the other one
    // converts
    for (const [first, second] of [
      ['varchar', 'text'],
      ['text', 'varchar'],
      ['bpchar', 'text'],
      ['text', 'bpchar'],
      ['bpchar', 'varchar'],
    ]) {
      const rows = `values ('a'::${first}), ('b'::${second})`
      expect(await columns(cte(rows, `rollup (x::${first})`), ['x', 'n'])).toEqual([
        'x:null!',
        'n:nn',
      ])
      expect(await columns(cte(rows, `rollup (x::${second})`), ['x', 'n'])).toEqual([
        'x:null',
        'n:nn',
      ])
    }
  })

  it('is the type of the first argument of a COALESCE, and of the ELSE of a CASE before its results', async () => {
    const pair = (first: string, second: string) =>
      `(values ('a'::${first}, 'b'::${second})) v(a, b)`
    const settled = async (select: string, target: string) =>
      columns(
        `with s(x) as materialized (select ${select}) select x, count(*) as n from s group by rollup (x::${target})`,
        ['x', 'n']
      )
    for (const [first, second] of [
      ['varchar', 'text'],
      ['text', 'varchar'],
    ]) {
      const from = `from ${pair(first, second)}`
      expect(await settled(`coalesce(a, b) ${from}`, first)).toEqual(['x:null!', 'n:nn'])
      expect(await settled(`coalesce(a, b) ${from}`, second)).toEqual(['x:null', 'n:nn'])
      // the ELSE is read first, then the results in order
      expect(await settled(`case when a is null then b else a end ${from}`, first)).toEqual([
        'x:null!',
        'n:nn',
      ])
      expect(await settled(`case when a is null then b else a end ${from}`, second)).toEqual([
        'x:null',
        'n:nn',
      ])
      expect(await settled(`case when a is null then a else b end ${from}`, second)).toEqual([
        'x:null!',
        'n:nn',
      ])
      expect(await settled(`case when a is null then a else b end ${from}`, first)).toEqual([
        'x:null',
        'n:nn',
      ])
      // without an ELSE the results are read in order: the NULL an absent ELSE is has no type
      expect(
        await settled(`case when a is null then a when b is null then b end ${from}`, first)
      ).toEqual(['x:null!', 'n:nn'])
    }
  })

  it('is no first-type rule for names beyond the text types: a name and a text keep no type', async () => {
    // name converts to text and text to name implicitly, but the rule is read for text, varchar and bpchar only
    const rows = "values ('a'::name), ('b'::text)"
    for (const target of ['name', 'text']) {
      expect(await columns(cte(rows, `rollup (x::${target})`), ['x', 'n'])).toEqual([
        'x:null',
        'n:nn',
      ])
    }
  })

  it('is the type of a COALESCE and a CASE by the same rule, a modifier only where every input has it', async () => {
    const wrapped = (selected: string, item: string) =>
      columns(
        `with s as materialized (select ${selected} as x from wrapped) select x, count(*) as n from s group by ${item}`,
        ['x', 'n'],
        withReq
      )
    // a domain and a string literal are text
    expect(await wrapped("coalesce(d, 'x')", 'rollup (x::text)')).toEqual(['x:null!', 'n:nn'])
    expect(await wrapped('case when d is not null then d end', 'rollup (x::text)')).toEqual([
      'x:null!',
      'n:nn',
    ])
    // the control: the domain alone is the domain
    expect(await wrapped('coalesce(d, d)', 'rollup (x::text)')).toEqual(['x:null', 'n:nn'])
    expect(await wrapped('coalesce(d, d)', 'rollup (x::public.req)')).toEqual(['x:null!', 'n:nn'])
    // a literal takes the modifier from the column: there is none left
    const tagged = (item: string) =>
      columns(
        `with s as materialized (select coalesce(tag, 'x') as x from items) select x, count(*) as n from s group by ${item}`,
        ['x', 'n']
      )
    expect(await tagged('rollup (x::varchar)')).toEqual(['x:null!', 'n:nn'])
    expect(await tagged('rollup (x::varchar(10))')).toEqual(['x:null', 'n:nn'])
  })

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

describe('an aggregate has the result type its arguments, all of them, give it (c19a: F2)', () => {
  const label = (call: string, grouped: boolean) =>
    columns(
      `with s as materialized (select ${call} as x from notes ${grouped ? 'group by account_id' : ''}) select x::text as label, count(*) as n from s group by x, rollup (x::text)`,
      ['label', 'n']
    )

  it('is bytea for a bytea delimiter or value, whichever argument has no type', async () => {
    for (const grouped of [true, false]) {
      expect(await label("string_agg('x', ','::bytea)", grouped)).toEqual(['label:null!', 'n:nn'])
      expect(await label("string_agg('x'::bytea, ',')", grouped)).toEqual(['label:null!', 'n:nn'])
      expect(await label("string_agg('x'::bytea, ','::bytea)", grouped)).toEqual([
        'label:null!',
        'n:nn',
      ])
    }
  })

  it('is text for arguments of text types or of no type', async () => {
    // `x::text` is the identity: `x` is in every set, whether the aggregate is proven non-null or not
    for (const grouped of [true, false]) {
      expect((await label("string_agg('x', ',')", grouped))[0]).toBe(
        grouped ? 'label:nn' : 'label:null'
      )
      expect((await label("string_agg(body, ',')", grouped))[0]).toBe(
        grouped ? 'label:nn' : 'label:null'
      )
      expect((await label("string_agg('x', ','::text)", grouped))[0]).toBe(
        grouped ? 'label:nn' : 'label:null'
      )
    }
  })

  it('is no type for a pair no overload takes', async () => {
    // the statement is no valid one: the tracer proves nothing about the type
    for (const grouped of [true, false]) {
      expect((await label("string_agg('x'::bytea, ','::text)", grouped))[0]).toBe('label:null')
      expect((await label("string_agg('x'::text, ','::bytea)", grouped))[0]).toBe('label:null')
    }
  })
})

describe('an array type has no written rank (c19a: F11)', () => {
  const missing = (item: string, selected = 'x::bigint[] is null') =>
    columns(
      `with s as materialized (select array_agg(id) as x from notes) select (${selected}) as missing, count(*) as n from s group by ${item}`,
      ['missing', 'n']
    )

  it('reads `bigint[][]` as `bigint[]`, so the cast is the identity', async () => {
    expect(await missing('(x::bigint[][] is null), rollup (x is null)')).toEqual([
      'missing:nn',
      'n:nn',
    ])
    expect(await missing('rollup (x::bigint[][] is null)')).toEqual(['missing:null!', 'n:nn'])
  })

  it('keeps the cast to another element type another expression, whatever the rank', async () => {
    // the plain item is another expression, the rollup item the selected one
    expect(await missing('(x::int4[][] is null), rollup (x is null)')).toEqual([
      'missing:null!',
      'n:nn',
    ])
    // the control: the same element type at another rank is the item
    expect(await missing('(x::int4[] is null), rollup (x is null)', 'x::int4[][] is null')).toEqual(
      ['missing:nn', 'n:nn']
    )
  })
})

describe('a bare type name that the definitions of the search path give (c19a: F7)', () => {
  const types = (
    ...path: { schema: string; names: string[]; complete: boolean }[]
  ): TraceCatalog => ({
    ...catalog,
    userDefinitions: { unknownSchema: false, operators: [], functions: [], types: path },
  })
  const query = 'select id, count(*) as n from items group by id::item_amount, rollup (id)'
  const amount = { schema: 'public', names: ['item_amount'], complete: true }

  it('is the type of the first schema that defines it, a different one from the column', async () => {
    expect(await columns(query, ['id', 'n'], types(amount))).toEqual(['id:null!', 'n:nn'])
    expect(
      await columns(
        query,
        ['id', 'n'],
        types({ schema: 'shadow', names: [], complete: true }, amount)
      )
    ).toEqual(['id:null!', 'n:nn'])
  })

  it('is unknown where an earlier schema may define it, or the path is not read', async () => {
    expect(
      await columns(
        query,
        ['id', 'n'],
        types({ schema: 'shadow', names: [], complete: false }, amount)
      )
    ).toEqual(['id:null', 'n:nn'])
    // a schema the catalog lists entirely that lacks the name, and no other: no builtin type has it
    expect(
      await columns(query, ['id', 'n'], types({ schema: 'public', names: [], complete: true }))
    ).toEqual(['id:null', 'n:nn'])
    const unread: TraceCatalog = {
      ...catalog,
      userDefinitions: { unknownSchema: false, operators: [], functions: [], types: null },
    }
    expect(await columns(query, ['id', 'n'], unread)).toEqual(['id:null', 'n:nn'])
    expect(await columns(query, ['id', 'n'])).toEqual(['id:null', 'n:nn'])
  })

  describe('where pg_catalog is searched first, or before the schema that has the name', () => {
    // the schemas the path searches after `pg_catalog`: all of it where the path does not name it
    const after = (
      ...path: { schema: string; names: string[]; complete: boolean }[]
    ): TraceCatalog => ({
      ...catalog,
      userDefinitions: {
        unknownSchema: false,
        operators: [],
        functions: [],
        types: [],
        typesAfter: path,
      },
    })

    it('is the first schema after it that defines a name no builtin type has', async () => {
      expect(await columns(query, ['id', 'n'], after(amount))).toEqual(['id:null!', 'n:nn'])
      expect(
        await columns(
          query,
          ['id', 'n'],
          after({ schema: 'shadow', names: [], complete: true }, amount)
        )
      ).toEqual(['id:null!', 'n:nn'])
    })

    it('is unknown where an earlier schema may define it', async () => {
      expect(
        await columns(
          query,
          ['id', 'n'],
          after({ schema: 'shadow', names: [], complete: false }, amount)
        )
      ).toEqual(['id:null', 'n:nn'])
    })

    it('is the builtin type for a builtin name, whichever schema after pg_catalog has the name', async () => {
      // `shadow.int8` is never reached: the item is `id` and is in every set
      const builtin = 'select id, count(*) as n from items group by id::int8, rollup (id)'
      expect(
        await columns(
          builtin,
          ['id', 'n'],
          after({ schema: 'shadow', names: ['int8'], complete: true })
        )
      ).toEqual(['id:nn', 'n:nn'])
    })

    // (c20a: F1) the names pg_catalog has are its own, the ones the tracer reads as a type or not, arrays included
    const unread = ['xid8', '_xid8', 'pg_node_tree', '_pg_node_tree', '_regtype']
    const cast = (name: string) =>
      `select id, count(*) as n from items group by id::${name}, rollup (id)`
    const defining = (name: string) => ({ schema: 'public', names: [name], complete: true })

    it('is unknown for a name pg_catalog owns whichever schema after it defines the name', async () => {
      // `id::xid8` is no type of `public`: PostgreSQL finds the type of pg_catalog first, which the tracer does not read
      for (const name of unread) {
        expect(await columns(cast(name), ['id', 'n'], after(defining(name)))).toEqual([
          'id:null',
          'n:nn',
        ])
      }
    })

    it('is the type of pg_catalog for an owned name that the tracer reads, a type of the schema after it or not', async () => {
      // `regtype` is a builtin: `id` (bigint) converts to it, whichever schema defines the name
      expect(await columns(cast('regtype'), ['id', 'n'], after(defining('regtype')))).toEqual([
        'id:null!',
        'n:nn',
      ])
      expect(await columns(cast('regtype'), ['id', 'n'])).toEqual(['id:null!', 'n:nn'])
    })

    it('is the type of the schema that the path lists before pg_catalog', async () => {
      // the control: the same names are the types of `public` where the path lists it first
      for (const name of unread) {
        expect(await columns(cast(name), ['id', 'n'], types(defining(name)))).toEqual([
          'id:null!',
          'n:nn',
        ])
      }
    })

    it('is a type of the schema after pg_catalog for a name pg_catalog does not own, close as it is', async () => {
      // a second underscore, a lookalike prefix and a name that only ends like an owned one
      for (const name of ['__xid8', 'pgxid8', '_item_amount', 'my_xid8']) {
        expect(await columns(cast(name), ['id', 'n'], after(defining(name)))).toEqual([
          'id:null!',
          'n:nn',
        ])
      }
    })
  })
})

describe('an uncertainty both expressions share hides no difference between them (c19a: F8)', () => {
  // `abs(price)` has no type the tracer knows: a cast of it may be the identity. `+ 1` and `float8` are known
  const shared = 'abs(price)::numeric + 1'
  const sql = (item: string) =>
    `select ${shared} as k, count(*) as n from items group by ${item}, rollup (${shared})`

  it('shows an outer conversion to another type to be another expression', async () => {
    expect(await columns(sql(`(${shared})::float8`), ['k', 'n'])).toEqual(['k:null!', 'n:nn'])
    expect(await columns(sql(`(${shared})::text`), ['k', 'n'])).toEqual(['k:null!', 'n:nn'])
    // the control: the same type is the identity, and the item is the expression: no NULL is the query's
    expect(await columns(sql(`(${shared})::numeric`), ['k', 'n'])).toEqual(['k:null', 'n:nn'])
  })

  it('stays unknown where the difference is in the subtree that may be the identity', async () => {
    const maybe = 'select abs(price) as k, count(*) as n from items group by '
    // `abs(price)::numeric` may be `abs(price)` (when it is numeric)
    expect(await columns(`${maybe} abs(price)::numeric, rollup (abs(price))`, ['k', 'n'])).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(await columns(`${maybe} abs(price), rollup (abs(price)::numeric)`, ['k', 'n'])).toEqual([
      'k:null',
      'n:nn',
    ])
    // two casts of it to different types, either of which may be the identity: below the root an operator may supply the
    // conversion itself (`abs(numcol)::numeric + 1.5::float8` is `abs(numcol)::float8 + 1.5::float8` where `abs` is
    // numeric), so only the root pair is shown to differ by its types (c20a: F7)
    expect(
      await columns(
        `select abs(price)::numeric + 1 as k, count(*) as n from items group by abs(price)::float8 + 1, rollup (abs(price)::numeric + 1)`,
        ['k', 'n']
      )
    ).toEqual(['k:null', 'n:nn'])
  })

  it('shows two casts the tracer reads to differ, whatever else is uncertain', async () => {
    expect(
      await columns(
        `select abs(price)::numeric + price::float8 as k, count(*) as n from items group by abs(price)::numeric + price::numeric, rollup (abs(price)::numeric + price::float8)`,
        ['k', 'n']
      )
    ).toEqual(['k:null!', 'n:nn'])
  })
})

describe('what is NULL for every row, and what only conditionally (c19a: F10, F5)', () => {
  const sets = 'grouping sets ((id), (fallback))'
  const fallback = (source: string, selected = 'coalesce(id, fallback)') =>
    columns(
      `with s as materialized (${source}) select ${selected} as k, count(*) as n from s group by ${sets}`,
      ['k', 'n']
    )

  it('is carried through a CTE and a subquery of the FROM clause, with the NULL constant', async () => {
    expect(await fallback('select id, null::bigint as fallback from notes')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(
      await columns(
        'select coalesce(id, fallback) as k, count(*) as n from (select id, null::bigint as fallback from notes) s group by grouping sets ((id), (fallback))',
        ['k', 'n']
      )
    ).toEqual(['k:null!', 'n:nn'])
    // the controls: a value that is not NULL, and a NULL only some rows have
    expect(await fallback('select id, 0::bigint as fallback from notes')).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(
      await fallback('select id, case when id > 1 then id end as fallback from notes')
    ).toEqual(['k:null', 'n:nn'])
  })

  it('is carried through what makes nothing but NULL of it', async () => {
    for (const nothing of [
      'null::bigint + 1',
      'case when id > 0 then null::bigint else null end',
      '(null::bigint)::numeric',
    ]) {
      expect(await fallback(`select id, ${nothing} as fallback from notes`)).toEqual([
        'k:null!',
        'n:nn',
      ])
    }
    expect(
      await fallback(
        'select id, null::bigint as fallback from notes union all select id, null::bigint from notes'
      )
    ).toEqual(['k:null!', 'n:nn'])
    expect(
      await fallback(
        'select * from (values (1::bigint, null::bigint), (2::bigint, null)) as v(id, fallback)'
      )
    ).toEqual(['k:null!', 'n:nn'])
    // the controls: one arm, or one row, or one branch that has a value
    expect(
      await fallback(
        'select id, null::bigint as fallback from notes union all select id, 0::bigint from notes'
      )
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await fallback(
        'select * from (values (1::bigint, null::bigint), (2::bigint, 3)) as v(id, fallback)'
      )
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await fallback(
        'select id, case when id > 0 then null::bigint else 1 end as fallback from notes'
      )
    ).toEqual(['k:null', 'n:nn'])
  })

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
    // the controls: the CASE alone, a NULL constant with it, and two that every set makes NULL
    expect(await k(present)).toEqual(['k:null!', 'n:nn'])
    expect(await k(`coalesce(null, ${present})`)).toEqual(['k:null!', 'n:nn'])
    expect(await k(`coalesce(${present}, null)`)).toEqual(['k:null!', 'n:nn'])
    expect(await k(`coalesce(${present}, ${present})`)).toEqual(['k:null!', 'n:nn'])
    expect(await k('coalesce(null::text, null::text)')).toEqual(['k:null!', 'n:nn'])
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

describe('what an operator may convert on its own differs by no cast (c20a: F6, F7)', () => {
  const sql = (selected: string, item: string, set = selected) =>
    `select ${selected} as k, count(*) as n from items group by ${item}, rollup (${set})`

  it('shows two casts to different types to be two expressions, whatever each converts (F7)', async () => {
    // `abs(price)` has no type the tracer reads: either cast may be the identity. The types of the two expressions differ
    const k = (item: string) => columns(sql('abs(price)::numeric', item), ['k', 'n'])
    expect(await k('abs(price)::float8')).toEqual(['k:null!', 'n:nn'])
    expect(await k('abs(price)::text')).toEqual(['k:null!', 'n:nn'])
    // the controls: the same type, or a modifier only (which the type does not tell), and a target the tracer cannot read
    expect(await k('abs(price)::numeric')).toEqual(['k:null', 'n:nn'])
    expect(await k('abs(price)::numeric(10,2)')).toEqual(['k:null', 'n:nn'])
    expect(await k('abs(price)::some_type')).toEqual(['k:null', 'n:nn'])
  })

  it('reads a conversion the operator may supply as the expression without it (F6)', async () => {
    // `id + 1.5` converts `id` to numeric itself: it is `id::numeric + 1.5`
    expect(await columns(sql('id::numeric + 1.5', 'id + 1.5'), ['k', 'n'])).toEqual([
      'k:null',
      'n:nn',
    ])
    expect(await columns(sql('id + 1.5', 'id::numeric + 1.5'), ['k', 'n'])).toEqual([
      'k:null',
      'n:nn',
    ])
  })

  it('keeps a conversion no operator supplies another expression (F6)', async () => {
    // int8 to int4 is no implicit cast, nor numeric to text: the written cast is a difference
    expect(await columns(sql('id::int4 + 1.5', 'id + 1.5'), ['k', 'n'])).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await columns(sql("id::text || 'x'", "id || 'x'"), ['k', 'n'])).toEqual([
      'k:null!',
      'n:nn',
    ])
    // the root is no operand: `id::numeric` and `id` are two expressions
    expect(
      await columns(
        'select id::numeric as k, count(*) as n from items group by id, rollup (id::numeric)',
        ['k', 'n']
      )
    ).toEqual(['k:null!', 'n:nn'])
    // two casts to different types stay two expressions below the root too
    expect(await columns(sql('id::numeric + 1.5', 'id::float8 + 1.5'), ['k', 'n'])).toEqual([
      'k:null!',
      'n:nn',
    ])
  })
})

describe('the NULLs a query makes only on a condition survive a COALESCE, a set operation, VALUES and grouping (c20a: F8, F9, F12)', () => {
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
    // the controls: an arm of NULL constants has a row with neither (a UNION keeps its NULLs); an INTERSECT is as its arm
    expect(await arms('union all', 'select null::text, null::text')).toEqual(['k:null!'])
    expect(await arms('union', 'select null::text, null::text')).toEqual(['k:null!'])
    expect(await arms('intersect', 'select null::text, null::text')).toEqual(['k:null'])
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

  it("has the NULL of a grouping set no condition: it is the query's (F9)", async () => {
    const grouped = (sets: string, select = 'a, b, count(*) as n') =>
      k(
        `with labels as materialized (select ${both} from items),
         g as materialized (select ${select} from labels group by grouping sets (${sets}))
         select coalesce(a, b) as k from g`
      )
    // the grand total row has neither
    expect(await grouped('(a, b), ()')).toEqual(['k:null!'])
    expect(await grouped('(a, b), ()', 'labels.*, count(*) as n')).toEqual(['k:null!'])
    // the controls: every set keeps both columns, which stay conditional
    expect(await grouped('(a, b)')).toEqual(['k:null'])
    expect(await grouped('(a, b)', 'labels.*, count(*) as n')).toEqual(['k:null'])
  })

  it('keeps the NULL both arms of an INTERSECT have (F12)', async () => {
    const sets = 'grouping sets ((id), (fallback))'
    const fallback = (arms: string) =>
      columns(
        `with s as materialized (${arms}) select coalesce(id, fallback) as k, count(*) as n from s group by ${sets}`,
        ['k', 'n']
      )
    expect(
      await fallback(
        'select id, null::bigint as fallback from notes intersect select 1::bigint, null::bigint'
      )
    ).toEqual(['k:null!', 'n:nn'])
    // the controls: a value in either arm, and NULL in one only (the arm without it decides)
    expect(
      await fallback(
        'select id, null::bigint as fallback from notes intersect select 1::bigint, 0::bigint'
      )
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await fallback(
        'select id, 0::bigint as fallback from notes intersect select 1::bigint, null::bigint'
      )
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await fallback(
        'select id, 0::bigint as fallback from notes intersect select 1::bigint, 0::bigint'
      )
    ).toEqual(['k:null', 'n:nn'])
  })
})

describe('an aggregate is resolved by the exact type of every argument, a domain included (c20a: F10)', () => {
  const docs: CatalogRelation = {
    schema: 'public',
    name: 'docs',
    kind: 'table',
    columns: [
      col('id', 'bigint', true),
      col('account_id', 'bigint', true),
      col('d', 'public.req', true),
      col('raw', 'public.blob', true),
    ],
  }
  const withBlob: TraceCatalog = {
    ...withReq,
    relations: [...withReq.relations, docs],
    aggregateOverloads: {
      ...withReq.aggregateOverloads!,
      domains: [...reqDomains, { schema: 'public', name: 'blob', base: 'bytea' }],
    },
  }
  // the aggregate of a group is never NULL for a text `x` of `notes` or `docs`, which `x::text` leaves as it is; a bytea one
  // the cast converts
  const label = (call: string, from: 'notes' | 'docs') =>
    columns(
      `with s as materialized (select ${call} as x from ${from} group by account_id) select x::text as label, count(*) as n from s group by x, rollup (x::text)`,
      ['label', 'n'],
      withBlob
    )

  it('is text for a delimiter or a value of a domain over text', async () => {
    expect(await label("string_agg(body, ','::public.req)", 'notes')).toEqual(['label:nn', 'n:nn'])
    expect(await label("string_agg(d, ',')", 'docs')).toEqual(['label:nn', 'n:nn'])
    expect(await label("string_agg(d, ','::public.req)", 'docs')).toEqual(['label:nn', 'n:nn'])
    // the control: a delimiter that is a text
    expect(await label("string_agg(body, ','::text)", 'notes')).toEqual(['label:nn', 'n:nn'])
  })

  it('is bytea for a domain over bytea, which the cast to text converts', async () => {
    expect(await label("string_agg(raw, ','::public.blob)", 'docs')).toEqual([
      'label:null!',
      'n:nn',
    ])
    expect(await label("string_agg(raw, ',')", 'docs')).toEqual(['label:null!', 'n:nn'])
    expect(await label("string_agg('x', ','::public.blob)", 'docs')).toEqual([
      'label:null!',
      'n:nn',
    ])
  })

  it('is no type for a pair of types no overload takes, a domain included', async () => {
    expect((await label('string_agg(raw, d)', 'docs'))[0]).toBe('label:null')
    expect((await label("string_agg(body, ','::public.blob)", 'notes'))[0]).toBe('label:null')
  })
})
