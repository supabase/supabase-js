import { createTracer, type CatalogRelation, type TraceCatalog, type Tracer } from '../src'

/**
 * A selected expression and a grouping item are matched as typed expressions: a cast of a value to the type it has,
 * type modifier included, is dropped from both (PostgreSQL removes it), so the match is exact and the NULL is the
 * query's own (`queryNull`). The type of a value is a fact only where the tracer knows it exactly, a catalog column's
 * declared type among them; any other cast keeps the expression another one, and a match made past it only says the NULL
 * is possible. The NULLs a grouping set makes are followed per set: a strict expression is NULL in the sets of any of
 * its operands, COALESCE and CASE where every result is.
 */
// the names of the types of `pg_catalog` that the tests below name (the inventory `Supplementary.catalogTypes` is on a server)
const CATALOG_TYPES = [
  ...['xid8', 'int8', 'int4', 'int2', 'regtype', 'text', 'numeric', 'float8', 'bytea'].flatMap(
    (name) => [name, `_${name}`]
  ),
  // `pg_node_tree` and `void` have no array type: `_pg_node_tree` and `_void` are names `pg_catalog` does not own
  'pg_node_tree',
]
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
      catalogTypes: [],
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
      catalogTypes: [],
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
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: path,
      catalogTypes: [],
    },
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
      userDefinitions: {
        unknownSchema: false,
        operators: [],
        functions: [],
        types: null,
        catalogTypes: [],
      },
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
        catalogTypes: CATALOG_TYPES,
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
    const unread = ['xid8', '_xid8', 'pg_node_tree']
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

    it('is the array type of a builtin type for the array name pg_catalog lists, whichever schema after it defines the name (c21a: F5)', async () => {
      // `_regtype` is `regtype[]`: the item is the very cast of the selected expression, a type of `public` or not, and
      // another cast than that to `int4[]`
      const item = (selected: string, over?: TraceCatalog) =>
        columns(
          `select ARRAY[id::regtype]::${selected} as k, count(*) as n from items group by ARRAY[id::regtype]::_regtype, rollup (ARRAY[id::regtype]::${selected})`,
          ['k', 'n'],
          over
        )
      const shadow = { schema: 'shadow', names: [], complete: true }
      for (const over of [after(defining('_regtype')), after(shadow)]) {
        expect(await item('regtype[]', over)).toEqual(['k:null', 'n:nn'])
        expect(await item('int4[]', over)).toEqual(['k:null!', 'n:nn'])
      }
      // the control: the type of the schema the path lists first is another type than `regtype[]`
      expect(await item('regtype[]', types(defining('_regtype')))).toEqual(['k:null!', 'n:nn'])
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
      // a second underscore, a lookalike prefix, a name that only ends like an owned one and the array names of the two
      // types of `pg_catalog` that have none (c22a: F10)
      for (const name of [
        '__xid8',
        'pgxid8',
        '_item_amount',
        'my_xid8',
        '_pg_node_tree',
        '_void',
      ]) {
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
    // numeric), so only the root pair is shown to differ by its types (c20a: F7). The sums here have one type (float8)
    expect(
      await columns(
        `select abs(price)::numeric + 1.5::float8 as k, count(*) as n from items group by abs(price)::float8 + 1.5::float8, rollup (abs(price)::numeric + 1.5::float8)`,
        ['k', 'n']
      )
    ).toEqual(['k:null', 'n:nn'])
    // the sums of `+ 1` are of different types (numeric and float8), whatever `abs(price)` is: two expressions (c21a: F3)
    expect(
      await columns(
        `select abs(price)::numeric + 1 as k, count(*) as n from items group by abs(price)::float8 + 1, rollup (abs(price)::numeric + 1)`,
        ['k', 'n']
      )
    ).toEqual(['k:null!', 'n:nn'])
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

/**
 * c21a (B21). What makes two grouping expressions differ is their PostgreSQL types: the aggregate family of a type is
 * that of a `pg_catalog` one, the result types of the enclosing operators outrank a conversion an operand may be given,
 * a function supplies the conversion a written cast of a cast ends in, one array type has many spellings, and the NULLs of
 * a grouping set and an INTERSECT are carried by what they say, not by the markers they leave. Every case has the control
 * that keeps the mechanism from being replaced by a constant answer.
 */
describe('the result types of the enclosing operators outrank an operand conversion (c21a: F3)', () => {
  const sql = (selected: string, item: string, set = selected) =>
    `select ${selected} as k, count(*) as n from items group by ${item}, rollup (${set})`
  const k = (selected: string, item: string) => columns(sql(selected, item), ['k', 'n'])

  it('shows two arithmetic results of different types to differ, whichever operand is cast', async () => {
    // `id + 1` is bigint, `id::numeric + 1` is numeric: the conversion PostgreSQL gives the `1` cannot make them one
    expect(await k('id::numeric + 1', 'id + 1')).toEqual(['k:null!', 'n:nn'])
    expect(await k('id + 1', 'id::numeric + 1')).toEqual(['k:null!', 'n:nn'])
    expect(await k('id::float8 * 2', 'id * 2')).toEqual(['k:null!', 'n:nn'])
    // two levels down: the sum of the products is the enclosing expression with a known result type
    expect(await k('(id::numeric * 2) + 1', '(id * 2) + 1')).toEqual(['k:null!', 'n:nn'])
  })

  it('leaves the operand the operator converts itself unknown where the results are one type', async () => {
    // the controls: `id + 1.5` converts `id` to numeric itself, whichever side writes it
    expect(await k('id::numeric + 1.5', 'id + 1.5')).toEqual(['k:null', 'n:nn'])
    expect(await k('id + 1.5', 'id::numeric + 1.5')).toEqual(['k:null', 'n:nn'])
    expect(await k('(id::numeric * 2.5) + 1', '(id * 2.5) + 1')).toEqual(['k:null', 'n:nn'])
  })
})

describe('a function supplies the conversion a stacked cast ends in (c21a: F4)', () => {
  const k = (selected: string, item: string) =>
    columns(
      `select ${selected} as k, count(*) as n from items group by ${item}, rollup (${selected})`,
      ['k', 'n']
    )

  it('reads the outer cast of a stacked cast as the conversion `sin` supplies, on either side', async () => {
    // `sin` takes float8: `sin(id::numeric)` is `sin(id::numeric::float8)`
    expect(await k('sin(id::numeric::float8)', 'sin(id::numeric)')).toEqual(['k:null', 'n:nn'])
    expect(await k('sin(id::numeric)', 'sin(id::numeric::float8)')).toEqual(['k:null', 'n:nn'])
    expect(await k('sin(id::int4::float8)', 'sin(id::int4)')).toEqual(['k:null', 'n:nn'])
  })

  it('keeps a pair no function conversion explains two expressions', async () => {
    // int8 to int4 is no implicit cast, nor is numeric to text: the written cast is a difference
    expect(await k('sin(id::int4)', 'sin(id::float8)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('sin(id::numeric::float8)', 'sin(id::numeric::text::float8)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    // another operand under the same stack
    expect(await k('sin(id::numeric::float8)', 'sin(price::numeric)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('sin(id::numeric::float8)', 'cos(id::numeric)')).toEqual(['k:null!', 'n:nn'])
  })
})

describe('an array type is the type, not its spelling (c21a: F5)', () => {
  // the names of the array types are those the server lists for `pg_catalog` (`UserDefinitions.catalogTypes`)
  const inventory: TraceCatalog = {
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: [],
      typesAfter: [],
      catalogTypes: CATALOG_TYPES,
    },
  }
  const k = (item: string, over: TraceCatalog = inventory) =>
    columns(
      `select ARRAY[id]::bigint[] as k, count(*) as n from items group by ${item}, rollup (ARRAY[id]::bigint[])`,
      ['k', 'n'],
      over
    )

  it('reads the internal name of an array type and its bracket spelling as one type', async () => {
    // `pg_catalog._int8` is OID 1016, `bigint[]`: the cast of the item is the one of the selected expression
    for (const same of [
      'pg_catalog._int8',
      '_int8',
      'int8[]',
      'pg_catalog.int8[]',
      'bigint[]',
      'int8[][]',
    ])
      expect(await k(`ARRAY[id]::${same}`)).toEqual(['k:null', 'n:nn'])
  })

  it('keeps the array types of other elements other expressions, whichever spelling names them', async () => {
    for (const other of ['pg_catalog._int4', '_int4', 'int4[]', 'pg_catalog._text', 'text[]'])
      expect(await k(`ARRAY[id]::${other}`)).toEqual(['k:null!', 'n:nn'])
  })

  it('reads the array name by the catalog, not by the spelling: no inventory, no array type', async () => {
    // a name the tracer cannot find in the catalog's list of `pg_catalog` is unknown, whichever it looks like
    expect(await k('ARRAY[id]::_int4', catalog)).toEqual(['k:null', 'n:nn'])
    expect(await k('ARRAY[id]::pg_catalog._int8', catalog)).toEqual(['k:null', 'n:nn'])
    expect(await k('ARRAY[id]::_nothing')).toEqual(['k:null', 'n:nn'])
    expect(await k('ARRAY[id]::pg_catalog._nothing')).toEqual(['k:null', 'n:nn'])
    // an array of an array is no type PostgreSQL has
    expect(await k('ARRAY[id]::pg_catalog._int8[]')).toEqual(['k:null', 'n:nn'])
  })
})

describe('an aggregate family belongs to a pg_catalog type, and array_agg has the exact type of its input (c21a: F1, F11)', () => {
  const missing = (call: string, item: string, over: TraceCatalog = catalog, from = 'notes') =>
    columns(
      `with s as materialized (select ${call} as x from ${from}) select x is null as missing, count(*) as n from s group by (${item}), rollup (x is null)`,
      ['missing', 'n'],
      over
    )

  it('is no built-in family for a type of an application named like one (F1)', async () => {
    // `public.bytea` is an enum: `string_agg` over it is the text overload, so the cast to bytea converts
    expect(
      await missing("string_agg('a'::public.bytea, ',')", 'x::pg_catalog.bytea is null')
    ).toEqual(['missing:null', 'n:nn'])
    expect(
      await missing("string_agg('a', ','::public.bytea)", 'x::pg_catalog.bytea is null')
    ).toEqual(['missing:null', 'n:nn'])
    expect(
      await missing("string_agg('a'::public.text, ',')", 'x::pg_catalog.text is null')
    ).toEqual(['missing:null', 'n:nn'])
  })

  it('is the built-in family for the built-in types, so the cast to it is the identity (F1)', async () => {
    // the controls: a qualified or bare name of the built-in type, and a text one
    for (const spelling of ['pg_catalog.bytea', 'bytea'])
      expect(
        await missing(
          `string_agg('a'::${spelling}, ','::${spelling})`,
          `x::pg_catalog.bytea is null`
        )
      ).toEqual(['missing:nn', 'n:nn'])
    expect(await missing("string_agg(body, ',')", 'x::pg_catalog.text is null')).toEqual([
      'missing:nn',
      'n:nn',
    ])
  })

  const docs: CatalogRelation = {
    schema: 'public',
    name: 'docs',
    kind: 'table',
    columns: [col('id', 'bigint', true), col('d', 'public.req', true), col('e', 'public.req')],
  }
  const withDocs: TraceCatalog = { ...withReq, relations: [...withReq.relations, docs] }

  it('is the array of the domain for array_agg over a domain (F11)', async () => {
    // the cast to `public.req[]` is the identity of `x`: `missing` is in every set
    expect(await missing('array_agg(d)', 'x::public.req[] is null', withDocs, 'docs')).toEqual([
      'missing:nn',
      'n:nn',
    ])
    expect(await missing('array_agg(e)', 'x::public.req[] is null', withDocs, 'docs')).toEqual([
      'missing:nn',
      'n:nn',
    ])
    // the controls: the array of the base type is another type, and so is another domain's
    expect(await missing('array_agg(d)', 'x::text[] is null', withDocs, 'docs')).toEqual([
      'missing:null!',
      'n:nn',
    ])
    expect(await missing('array_agg(d)', 'x::public.other[] is null', withDocs, 'docs')).toEqual([
      'missing:null!',
      'n:nn',
    ])
  })

  it('keeps the array of a built-in type and the unknown for an array input (F11)', async () => {
    expect(await missing('array_agg(id)', 'x::bigint[] is null', catalog, 'notes')).toEqual([
      'missing:nn',
      'n:nn',
    ])
    // the array name of the catalog's list is the type of `array_agg(id)`
    const listed: TraceCatalog = {
      ...catalog,
      userDefinitions: {
        unknownSchema: false,
        operators: [],
        functions: [],
        types: [],
        typesAfter: [],
        catalogTypes: CATALOG_TYPES,
      },
    }
    expect(await missing('array_agg(id)', 'x::_int8 is null', listed, 'notes')).toEqual([
      'missing:nn',
      'n:nn',
    ])
    expect(await missing('array_agg(id)', 'x::int4[] is null', catalog, 'notes')).toEqual([
      'missing:null!',
      'n:nn',
    ])
    // an array input has an array of one more dimension: PostgreSQL has one array type, so the type is not read
    expect(
      await missing('array_agg(names)', 'x::text[] is null', { ...catalog }, 'stamps')
    ).toEqual(['missing:null', 'n:nn'])
  })
})

describe('the sets of a grouping that omit complementary columns (c21a: F6)', () => {
  // `a` has a value where the status is NULL, `b` where it is not: exactly one of them has one in every row
  const labels = `with labels as materialized (
      select case when status is null then 'none'::text end as a,
             case when status is not null then 'some'::text end as b,
             id::text as c
      from items),`
  const grouped = (sets: string, select: string, outer = 'coalesce(a, b, c)') =>
    columns(
      `${labels} g as materialized (select ${select} from labels group by grouping sets (${sets})) select ${outer} as k from g`,
      ['k']
    )

  it('has a label in every set when one set keeps the complementary pair and another keeps the identifier', async () => {
    // set `(a, b)` has one of the two CASE values, set `(c)` the identifier
    expect(await grouped('(a, b), (c)', 'a, b, c')).toEqual(['k:null'])
    expect(await grouped('(a, b), (c)', 'labels.*')).toEqual(['k:null'])
    expect(await grouped('(a, b), (c)', 'a, b, c', 'coalesce(c, a, b)')).toEqual(['k:null'])
  })

  it('has no label in a set that omits every argument, or the one a set keeps has none', async () => {
    // the controls: the empty set omits all three; the sets that keep one CASE each have no value where its condition fails
    expect(await grouped('(a, b), (c), ()', 'a, b, c')).toEqual(['k:null!'])
    expect(await grouped('(a, b), (c), ()', 'labels.*')).toEqual(['k:null!'])
    expect(await grouped('(a), (b)', 'a, b', 'coalesce(a, b)')).toEqual(['k:null!'])
    expect(await grouped('(a), (b)', 'a, b', 'coalesce(a, b)')).toEqual(['k:null!'])
    expect(await grouped('(a), (b)', 'labels.a, labels.b', 'coalesce(a, b)')).toEqual(['k:null!'])
    // a set that keeps none of the three, next to ones that keep all of them
    expect(await grouped('(a, b, c), ()', 'a, b, c')).toEqual(['k:null!'])
  })

  it('keeps a NULL another SELECT made out of the sets of this one', async () => {
    // the sets of the inner SELECT mean nothing to the one around it: a COALESCE of its columns is its own
    const nested = columns(
      `${labels} g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c))),
       h as materialized (select a, b, c from g group by grouping sets ((a, b, c), ()))
       select coalesce(a, b, c) as k from h`,
      ['k']
    )
    expect(await nested).toEqual(['k:null!'])
  })

  it('keeps the NULL of a column read alone, and the sets of one use of the SELECT apart from another use', async () => {
    // the controls: a column of the sets is NULL in the rows of the set that omits it, on its own and under an operator
    expect(await grouped('(a, b), (c)', 'a, b, c', 'c')).toEqual(['k:null!'])
    expect(await grouped('(a, b), (c)', 'a, b, c', 'a')).toEqual(['k:null!'])
    expect(await grouped('(a, b), (c)', 'a, b, c', "c || 'x'")).toEqual(['k:null!'])
    // two uses of the SELECT pair every row of the one with every row of the other: the row of set `(a, b)` of the first
    // has no `c`, next to a row of the second that has neither `a` nor `b`. The sets of one use mean nothing for the
    // other, so this is a NULL the trace does not claim: a missed refusal, and no refusal of a valid declaration
    expect(
      await columns(
        `${labels} g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))
         select coalesce(x.c, y.a, y.b) as k from g x, g y`,
        ['k']
      )
    ).toEqual(['k:null'])
    // the control: the three of one use
    expect(
      await columns(
        `${labels} g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))
         select coalesce(x.a, x.b, x.c) as k from g x, g y`,
        ['k']
      )
    ).toEqual(['k:null'])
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
})

describe('the sets of a grouping, read through what is no column of them (c21a: F6)', () => {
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

  it('carries the sets of a column through a cast that keeps NULL', async () => {
    // a cast of a column is NULL where the column is: the two sets still have one of the three each
    expect(await over(pair, 'coalesce(a::varchar, b::varchar, c::varchar)')).toEqual(['k:null'])
    expect(await over(pair, 'coalesce(a, b, c::varchar)')).toEqual(['k:null'])
    expect(await over(pair, 'coalesce(a::text, b, c)')).toEqual(['k:null'])
  })

  it('carries the sets of a column through a strict operator', async () => {
    // a set omits the result of the operator if it omits one of the operands
    expect(await over(pair, "coalesce(a || '', b || '', c || '')")).toEqual(['k:null'])
    expect(await over(pair, "coalesce(a, b, c || '')")).toEqual(['k:null'])
    expect(await over(pair, "coalesce(a || '', b, c)")).toEqual(['k:null'])
  })

  it('carries the sets of a column through a COALESCE of its own', async () => {
    expect(await over(pair, 'coalesce(coalesce(a, b), c)')).toEqual(['k:null'])
    expect(await over(pair, 'coalesce(a, coalesce(b, c))')).toEqual(['k:null'])
  })

  it('reads a CASE over the columns of a set as a conditional NULL', async () => {
    // a CASE outside the projection makes no claim of its own about the columns it reads
    expect(await over(pair, 'coalesce(case when a is null then b else a end, c)')).toEqual([
      'k:null',
    ])
  })

  it('still refuses the set that omits every argument, through the cast, the operator and the COALESCE', async () => {
    // the controls: the empty set omits all three columns, and the result is NULL in its row whatever wraps them
    expect(await over(withEmpty, 'coalesce(a::varchar, b::varchar, c::varchar)')).toEqual([
      'k:null!',
    ])
    expect(await over(withEmpty, "coalesce(a || '', b || '', c || '')")).toEqual(['k:null!'])
    expect(await over(withEmpty, 'coalesce(coalesce(a, b), c)')).toEqual(['k:null!'])
    // the two sets that omit each other's column: the row of `(b)` has no `a`, the row of `(a)` has no `b`
    expect(await over('(a), (b)', 'coalesce(a::varchar, b::varchar)', 'a, b')).toEqual(['k:null!'])
  })

  it('still refuses a column read alone through a cast or an operator', async () => {
    expect(await over(pair, 'a::varchar')).toEqual(['k:null!'])
    expect(await over(pair, "a || ''")).toEqual(['k:null!'])
    // the operands of one operator come from the sets as they are: the set `(c)` has no `a`, and `(a, b)` no `c`
    expect(await over(pair, 'coalesce(a || b, c)')).toEqual(['k:null!'])
    expect(await over(pair, 'coalesce(c || a, b)')).toEqual(['k:null!'])
  })

  describe('where the sets cannot be carried the column is a conditional NULL: a refusal may be missed, never made', () => {
    const g = `g as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))`
    const run = (sql: string) => columns(`${labels} ${sql}`, ['k'])

    it('does not refuse a COALESCE over the arms of a UNION, a set operation of the SELECT', async () => {
      const union = (outer: string) =>
        run(
          `${g} select ${outer} as k from (select a as x, b as y, c as z from g union all select 'p'::text, 'q'::text, 'r'::text) u`
        )
      expect(await union('coalesce(u.x, u.y, u.z)')).toEqual(['k:null'])
      // the control: a column read alone is still a NULL of the query
      expect(await union('u.x')).toEqual(['k:null!'])
    })

    it('does not refuse a COALESCE over the columns of two SELECTs with different sets', async () => {
      // the mixed origins: `a` and `b` of one SELECT, `c` of the other
      expect(
        await run(
          `${g}, h as materialized (select a, b, c from labels group by grouping sets ((a, b), (c)))
           select coalesce(g.a, g.b, h.c) as k from g join h on g.c is not distinct from h.c`
        )
      ).toEqual(['k:null'])
    })

    it('does not refuse a COALESCE over a column of two uses of the SELECT', async () => {
      // the sets of one use mean nothing for the other: a row of `x` has the `c` its partner `y` has
      expect(
        await run(
          `${g} select coalesce(x.a, x.b, y.c) as k from g x join g y on x.c is not distinct from y.c`
        )
      ).toEqual(['k:null'])
    })

    it('does not refuse a COALESCE over the columns of a lateral VALUES', async () => {
      expect(
        await run(
          `${g} select coalesce(v.x, v.y, v.z) as k from g, lateral (values (g.a, g.b, g.c)) v(x, y, z)`
        )
      ).toEqual(['k:null'])
    })

    it('takes the NULL of the join from a LEFT JOIN a filter proves matched, and leaves the NULL of the sets', async () => {
      const gn = `g as materialized (select a, b, c, count(*) + 1 as m, count(*) as n from labels group by grouping sets ((a, b), (c)))`
      const joined = (where: string, outer = 'coalesce(g.a, g.b, g.c)') =>
        run(
          `${gn} select ${outer} as k from items i left join g on g.c = i.id::text or g.c is null ${where}`
        )
      const matched = 'where g.n is not null'
      // the sets are read as before the join: a label in every set
      expect(await joined(matched)).toEqual(['k:null'])
      // a column read alone is NULL in the sets that omit it, matched or not, and so is a column of a conditional NULL
      expect(await joined(matched, 'g.a')).toEqual(['k:null!'])
      expect(await joined(matched, 'g.c')).toEqual(['k:null!'])
      expect(await joined(matched, "g.a || ''")).toEqual(['k:null!'])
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

describe('the names pg_catalog owns are the names it has (c21a: F8)', () => {
  const path = (
    ...types: { schema: string; names: string[]; complete: boolean }[]
  ): TraceCatalog => ({
    ...catalog,
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: [],
      typesAfter: types,
      catalogTypes: CATALOG_TYPES,
    },
  })
  const defining = (name: string) => ({ schema: 'public', names: [name], complete: true })
  const cast = (name: string) =>
    `select id, count(*) as n from items group by id::${name}, rollup (id)`

  it('reads a bare name of an application as its own type, whatever it starts with', async () => {
    // `pg_` and `_pg_` start names of the types an application defines; `_void` is no array type of pg_catalog
    for (const name of ['pg_s57_tag', '_pg_s57_tag', 'pg_node_trees', '_void'])
      expect(await columns(cast(name), ['id', 'n'], path(defining(name)))).toEqual([
        'id:null!',
        'n:nn',
      ])
  })

  it('proves the identity of a cast to a domain named like a catalog type, and its refusal under ROLLUP', async () => {
    const domain = path(defining('pg_s57_tag'))
    const values = "with s(x) as materialized (values ('a'::public.pg_s57_tag))"
    expect(
      await columns(
        `${values} select x is null as missing, count(*) as n from s group by (x::pg_s57_tag is null), rollup (x is null)`,
        ['missing', 'n'],
        domain
      )
    ).toEqual(['missing:nn', 'n:nn'])
    expect(
      await columns(
        `${values} select x is null as missing, count(*) as n from s group by rollup (x::pg_s57_tag is null)`,
        ['missing', 'n'],
        domain
      )
    ).toEqual(['missing:null!', 'n:nn'])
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

  it('has a NULL in the grand total where the fallback is a NULL constant or the column alone', async () => {
    // the controls: nothing but a NULL is left in the set the column is omitted from
    expect(await over('coalesce(id, null::bigint)')).toEqual(['k:null!'])
    expect(await over('id')).toEqual(['k:null!'])
    expect(await over('coalesce(id, id + 1)')).toEqual(['k:null!'])
  })
})

describe('a nested COALESCE keeps the facts of the sets its arguments left (c22a: F5)', () => {
  const labels = `with labels as materialized (
      select case when status is null then 'none'::text end as a,
             case when status is not null then 'some'::text end as b,
             id::text as c,
             name as d
      from items),`
  const over = (sets: string, outer: string, select = 'a, b, c') =>
    columns(
      `${labels} g as materialized (select ${select} from labels group by grouping sets (${sets})) select ${outer} as k from g`,
      ['k']
    )

  it('is NULL in the set that keeps only the argument a CASE left without a value, nested or flat', async () => {
    // set `(a)` has the NULL group of `a`, with `b` and `c` omitted
    expect(await over('(a), (b, c)', 'coalesce(a, c, b)')).toEqual(['k:null!'])
    expect(await over('(a), (b, c)', 'coalesce(coalesce(a, c), b)')).toEqual(['k:null!'])
    expect(await over('(a), (b, c)', 'coalesce(a, coalesce(c, b))')).toEqual(['k:null!'])
    expect(await over('(a), (b, c)', 'coalesce(coalesce(coalesce(a, c), b), null::text)')).toEqual([
      'k:null!',
    ])
    // through a strict operator over the nested COALESCE
    expect(await over('(a), (b, c)', "coalesce(coalesce(a, c) || 'x', b)")).toEqual(['k:null!'])
  })

  it('keeps the NULL of the nested COALESCE to the sets it was found in', async () => {
    // the control: `coalesce(a, c)` has a value in set `(b, c)`, which `a` leaves out: a strict operator over it is no
    // NULL there, so the only set that keeps nothing else of the outer COALESCE has a value
    expect(await over('(a), (b, c)', "coalesce(coalesce(a, c) || 'x', a)")).toEqual(['k:null'])
    expect(await over('(a), (b, c)', 'coalesce(coalesce(a, c), a)')).toEqual(['k:null'])
  })

  it('has no NULL of its own where no argument has one the query made', async () => {
    // the controls: the same nesting over the data's own NULLs (`d` is a stored column), flat and nested
    expect(await over('(d), (c)', 'coalesce(d, c)', 'c, d')).toEqual(['k:null'])
    expect(await over('(d), (c)', 'coalesce(coalesce(d, c), d)', 'c, d')).toEqual(['k:null'])
    // and a set that keeps a value for the CASE-made NULL of the other argument
    expect(await over('(a, c), (b, c)', 'coalesce(coalesce(a, c), b)')).toEqual(['k:nn'])
  })
})

describe('the omissions of the results of a CASE are those of the CASE (c22a: F6)', () => {
  const over = (select: string, sets = 'rollup (id, account_id)', from = 'notes') =>
    columns(
      `with g as materialized (select id, account_id, count(*) as n from ${from} group by ${sets}) select ${select} as k from g`,
      ['k']
    )

  it('is NULL in a set every result is omitted from', async () => {
    // the grand total omits both columns, the condition cannot pick a value there
    expect(await over('case when n > 1 then id else account_id end')).toEqual(['k:null!'])
    expect(await over('case when n > 1 then id end')).toEqual(['k:null!'])
    expect(await over('case when n > 1 then id when n > 0 then account_id else null end')).toEqual([
      'k:null!',
    ])
    // nested in another CASE, and under a strict operator
    expect(
      await over('case when n > 2 then case when n > 1 then id else account_id end else id end')
    ).toEqual(['k:null!'])
    expect(await over('case when n > 1 then id else account_id end + 1')).toEqual(['k:null!'])
  })

  it('is no more than a condition where a result has a value, or the omissions share no set', async () => {
    // the controls: a result with a value in every set, results omitted from different sets, and a result of another SELECT
    expect(await over('case when n > 1 then id else 0::bigint end')).toEqual(['k:null'])
    expect(
      await over(
        'case when n > 1 then id else account_id end',
        'grouping sets ((id), (account_id))'
      )
    ).toEqual(['k:null'])
    expect(
      await columns(
        `with g as materialized (select id, count(*) as n from notes group by rollup (id)),
              h as materialized (select account_id from notes group by rollup (account_id))
         select case when g.n > 1 then g.id else h.account_id end as k from g, h`,
        ['k']
      )
    ).toEqual(['k:null'])
    // a result that is not a column of the SELECT at all
    expect(await over('case when n > 1 then id else n::bigint end')).toEqual(['k:null'])
  })
})

describe('a COALESCE and a CASE are expressions of the type they result in (c22a: F4)', () => {
  const k = (selected: string, item: string) =>
    columns(
      `select ${selected} as k, count(*) as n from items group by ${item}, rollup (${selected})`,
      ['k', 'n']
    )

  it('shows a COALESCE of another result type to be another expression, however its operands are cast', async () => {
    // float8 against numeric: the extra conversion inside is no way for the two to be one
    expect(await k('coalesce(id::numeric::float8, 0)', 'coalesce(id::numeric, 0)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('coalesce(id::numeric, 0)', 'coalesce(id::numeric::float8, 0)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(
      await k(
        'case when id > 0 then id::numeric::float8 else 0 end',
        'case when id > 0 then id::numeric else 0 end'
      )
    ).toEqual(['k:null!', 'n:nn'])
  })

  it('shows two of one result type to differ where the cast both write has another conversion path below it', async () => {
    // both arguments are written `::float8`: the cast takes its operand as written, so `id::numeric` is no conversion the
    // function supplies, and the two paths from `bigint` to `float8` are two expressions
    expect(await k('coalesce(id::numeric::float8, 0)', 'coalesce(id::float8, 0)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('coalesce(id::float8, 0)', 'coalesce(id::numeric::float8, 0)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(
      await k(
        'case when id > 0 then id::numeric::float8 else 0 end',
        'case when id > 0 then id::float8 else 0 end'
      )
    ).toEqual(['k:null!', 'n:nn'])
  })

  it('leaves two of one result type unknown where an operand conversion may be what the other has', async () => {
    // the controls: both are float8, and `coalesce` converts its `id::numeric` itself (to `float8`) where the other writes it
    expect(
      await k('coalesce(id::numeric::float8, 0.5::float8)', 'coalesce(id::numeric, 0.5::float8)')
    ).toEqual(['k:null', 'n:nn'])
    expect(
      await k(
        'case when id > 0 then id::numeric::float8 else 0::float8 end',
        'case when id > 0 then id::numeric else 0::float8 end'
      )
    ).toEqual(['k:null', 'n:nn'])
  })
})

describe('a conversion path is compared as written below the argument that supplies one (c22a: F2)', () => {
  const k = (selected: string, item: string) =>
    columns(
      `select ${selected} as k, count(*) as n from items group by ${item}, rollup (${selected})`,
      ['k', 'n']
    )

  it('keeps two different intermediate types two expressions, one conversion each way', async () => {
    // `bigint` reaches `float8` through `numeric` on one side and `float4` on the other
    expect(await k('sin(id::numeric::float8)', 'sin(id::float4)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('sin(id::float4)', 'sin(id::numeric::float8)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('sin(id::numeric::float8)', 'sin(id::float4::float8)')).toEqual([
      'k:null!',
      'n:nn',
    ])
    expect(await k('abs(id::numeric::float8)', 'abs(id::float4)')).toEqual(['k:null!', 'n:nn'])
  })

  it('keeps a conversion below the cast both sides write a difference, as it is not the one the function supplies', async () => {
    expect(await k('sin(id::numeric::float8)', 'sin(id::float8)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('sin(id::float8)', 'sin(id::numeric::float8)')).toEqual(['k:null!', 'n:nn'])
    expect(await k('abs(id::numeric::float8)', 'abs(id::float8)')).toEqual(['k:null!', 'n:nn'])
  })

  it('still reads the one conversion the function supplies as no difference', async () => {
    // the controls: one side writes the conversion the function makes itself, once
    expect(await k('sin(id::numeric::float8)', 'sin(id::numeric)')).toEqual(['k:null', 'n:nn'])
    expect(await k('sin(id::numeric)', 'sin(id::numeric::float8)')).toEqual(['k:null', 'n:nn'])
    expect(await k('sin(id::float4::float8)', 'sin(id::float4)')).toEqual(['k:null', 'n:nn'])
  })
})

describe('an array type of the application is the array of its element (c22a: F3)', () => {
  const tagged: CatalogRelation = {
    schema: 'public',
    name: 'tagged',
    kind: 'table',
    columns: [col('account_id', 'bigint', true), col('tag', 'public.s57_tag')],
  }
  const links = (
    arrayTypes: { schema: string; name: string; element: string }[]
  ): TraceCatalog => ({
    relations: [...catalog.relations, tagged],
    searchPath: ['public'],
    arrayTypes,
  })
  const tags = links([
    { schema: 'public', name: '_s57_tag', element: 'public.s57_tag' },
    { schema: 'public', name: '_s57_other', element: 'public.s57_other' },
  ])
  const missing = (item: string, over: TraceCatalog = tags) =>
    columns(
      `with s as materialized (select array_agg(tag) as x from tagged group by account_id)
       select x is null as missing, count(*) as n from s group by (${item} is null), rollup (x is null)`,
      ['missing', 'n'],
      over
    )

  it('proves the identity of a cast to the array type, spelled `_name` or `name[]`', async () => {
    expect(await missing('x::public._s57_tag')).toEqual(['missing:nn', 'n:nn'])
    expect(await missing('x::public.s57_tag[]')).toEqual(['missing:nn', 'n:nn'])
    expect(await missing('x')).toEqual(['missing:nn', 'n:nn'])
  })

  it('reads a bare `_name` along the search path of a function body', async () => {
    const body = (names: string[], complete = true): TraceCatalog => ({
      ...tags,
      userDefinitions: {
        unknownSchema: false,
        operators: [],
        functions: [],
        types: [],
        typesAfter: [{ schema: 'public', names, complete }],
        catalogTypes: CATALOG_TYPES,
      },
    })
    expect(await missing('x::_s57_tag', body(['_s57_tag', 's57_tag']))).toEqual([
      'missing:nn',
      'n:nn',
    ])
    // the control: the name is no type the catalog lists, which a schema may define
    expect(await missing('x::_s57_tag', body([], false))).toEqual(['missing:null', 'n:nn'])
  })

  it('keeps the array of another element, and a `_name` the catalog lists with no element, another type', async () => {
    // the controls
    expect(await missing('x::public._s57_other')).toEqual(['missing:null!', 'n:nn'])
    expect(await missing('x::public.s57_other[]')).toEqual(['missing:null!', 'n:nn'])
    // a type the catalog lists and links to no element is no array of any: a type of its own
    expect(
      await missing('x::public._s57_tag', {
        ...links([]),
        listedTypes: [
          { schema: 'public', name: 's57_tag' },
          { schema: 'public', name: '_s57_tag' },
        ],
      })
    ).toEqual(['missing:null!', 'n:nn'])
  })

  it('reads a `_name` the catalog does not tell of as unknown: it may be the array of the element (c23a: F10)', async () => {
    // no link and no listing: the type may be the array type of `s57_tag`, which a snapshot that holds the domain alone
    // does not link, so the cast is the identity or not and no difference is proven
    expect(await missing('x::public._s57_tag', links([]))).toEqual(['missing:null', 'n:nn'])
    expect(await missing('x::public.s57_tag[]', links([]))).toEqual(['missing:nn', 'n:nn'])
  })

  it('reads the `_name` of a domain the snapshot lists alone as unknown, and the linked one as the array (c23a: F10)', async () => {
    // a domain of a schema outside the covered ones: the snapshot lists it, and its array type only where it is linked
    const labelled: CatalogRelation = {
      schema: 'public',
      name: 'labelled',
      kind: 'table',
      columns: [col('id', 'bigint', true), col('label', 's50_private.label_value')],
    }
    const of = (arrayTypes: { schema: string; name: string; element: string }[]): TraceCatalog => ({
      relations: [labelled],
      searchPath: ['public'],
      listedTypes: [{ schema: 's50_private', name: 'label_value' }],
      ...(arrayTypes.length > 0 ? { arrayTypes } : {}),
    })
    const labels = (over: TraceCatalog) =>
      columns(
        `with s as materialized (select array_agg(label) as x from labelled group by id)
         select x is null as missing, count(*) as n from s
         group by (x::s50_private._label_value is null), rollup (x is null)`,
        ['missing', 'n'],
        over
      )
    expect(await labels(of([]))).toEqual(['missing:null', 'n:nn'])
    // the control: the array type is linked to its element, so the cast is the identity
    expect(
      await labels(
        of([{ schema: 's50_private', name: '_label_value', element: 's50_private.label_value' }])
      )
    ).toEqual(['missing:nn', 'n:nn'])
  })

  it('keeps the NULL a grouping makes through the cast of an array to its own type (c23a: F9)', async () => {
    const identity = (cast: string) =>
      columns(
        `with a as materialized (select '{}'::public._s57_tag as x),
              g as materialized (select x from a group by rollup (x))
         select ${cast} as k from g`,
        ['k'],
        tags
      )
    expect(await identity('x::public._s57_tag')).toEqual(['k:null!'])
    expect(await identity('x::public.s57_tag[]')).toEqual(['k:null!'])
    expect(await identity('x')).toEqual(['k:null!'])
    // the control: the array of another element is a conversion that a function may make
    expect(await identity('x::public._s57_other')).toEqual(['k:null'])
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
    expect(await k("'x'", 'null::public.s57_tag[]')).toEqual(['k:nn'])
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
    // the controls: the grand total stays where the right arm cannot have a NULL row, and `g` read without the EXCEPT has it
    expect(await except('rollup (id, account_id)', 'select 1::bigint, 1::bigint')).toEqual([
      'k:null',
    ])
    expect(
      await except(
        'grouping sets ((id, account_id), ())',
        'select 1::bigint, 1::bigint',
        'case u.id when 10150 then u.id else u.account_id end'
      )
    ).toEqual(['k:null!'])
    expect(
      await columns(
        `with ${g.replace('%SETS%', 'grouping sets ((id, account_id), ())')}
         select coalesce(id, account_id) as k from g`,
        ['k']
      )
    ).toEqual(['k:null!'])
  })
})

describe('a named column projection keeps what a matched join recovers (c22a: B22 F8)', () => {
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

  it('proves the match of the filter for the columns of the sets, as `g.*` does', async () => {
    // the filter on `n` says the join matched: the sets are then read as before the join, a label in every row
    expect(await through('g.a, g.b, g.c, g.n', 'coalesce(a, b, c)')).toEqual(['k:null'])
    expect(await through('g.a as a, g.b as b, g.c as c, g.n as n', 'coalesce(a, b, c)')).toEqual([
      'k:null',
    ])
    // the control: the star, which kept it already
    expect(await through('g.*', 'coalesce(a, b, c)')).toEqual(['k:null'])
    expect(await through('g.n', 'n')).toEqual(['k:nn'])
  })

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

describe('the NULLs of the sets, read after the grouping (c23c: B23 F2, F3, F5, F6, F7)', () => {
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
  // a one-way implicit cast whose function may be called for NULL: `bytea` to `user_status`
  const converting: TraceCatalog = {
    ...own,
    functionCasts: [{ source: 'public.bytea', target: 'public.user_status' }],
  }
  const totals = `g as materialized (
      select id, account_id, status, count(*) as n from stock
      group by grouping sets ((id, account_id, status), ()))`

  describe('a NULL made after the grouping is no NULL of any set, joined or not (F2)', () => {
    const joined = (outer: string) =>
      columns(
        `with ${totals} select ${outer} as k from g left join (values (0::bigint)) d(v) on g.id is null`,
        ['k'],
        own
      )

    it('does not count the NULL an outer join makes after the sets as the NULL of the grand total', async () => {
      // the grand total has no `id`, and the join gives it `0` exactly there: every row has a value
      expect(
        await joined(
          'coalesce(case when n > 1 then id else account_id end, case when g.id is null then d.v end)'
        )
      ).toEqual(['k:null'])
      expect(await joined('coalesce(case when n > 1 then id else account_id end, d.v)')).toEqual([
        'k:null',
      ])
      // under a strict operator, which carries the sets of its operands
      expect(
        await joined('coalesce(case when n > 1 then id else account_id end, d.v + 1)')
      ).toEqual(['k:null'])
    })

    it('has a NULL in the grand total where the other argument is a NULL constant or none', async () => {
      // the controls: nothing but a NULL is left in the set both columns are omitted from
      expect(
        await joined('coalesce(case when n > 1 then id else account_id end, null::bigint)')
      ).toEqual(['k:null!'])
      expect(await joined('case when n > 1 then id else account_id end')).toEqual(['k:null!'])
      expect(await joined('coalesce(id, null::bigint)')).toEqual(['k:null!'])
    })
  })

  describe('a predicate that proves a column of the sets removes the sets that omit it (F3)', () => {
    const where = (outer: string, filter: string, from = 'g') =>
      columns(`with ${totals} select ${outer} as k from ${from} ${filter}`, ['k'], own)

    it('has no grand total in the rows a filter on the status leaves', async () => {
      // the status is omitted from the grand total alone: every row that remains has both identifiers
      expect(
        await where('case when n > 1 then id else account_id end', 'where status is not null')
      ).toEqual(['k:null'])
      expect(await where('coalesce(id, account_id)', 'where status is not null')).toEqual([
        'k:null',
      ])
      expect(await where('id', 'where status is not null')).toEqual(['k:null'])
    })

    it('keeps the grand total where nothing proves a column of the sets', async () => {
      // the controls: no filter, a filter on a column no set omits, one that proves nothing, and the other columns of
      // the SELECT that a filter on one use leaves alone
      expect(await where('case when n > 1 then id else account_id end', '')).toEqual(['k:null!'])
      expect(await where('coalesce(id, account_id)', '')).toEqual(['k:null!'])
      expect(await where('case when n > 1 then id else account_id end', 'where n > 1')).toEqual([
        'k:null!',
      ])
      expect(
        await where('case when n > 1 then id else account_id end', 'where status is null')
      ).toEqual(['k:null!'])
      expect(
        await where(
          'case when x.n > 1 then x.id else x.account_id end',
          'where y.status is not null',
          'g x, g y'
        )
      ).toEqual(['k:null!'])
    })
  })

  describe('a CASE and a COALESCE import the NULL of a set through a conversion that keeps NULL only (F5)', () => {
    const src = `src as materialized (select status, 'a'::public.bytea as tag from stock where status is not null),
      h as materialized (
        select status, tag, grouping(status) as subtotal from src group by grouping sets ((status, tag), ()))`
    const over = (outer: string, of: TraceCatalog) =>
      columns(`with ${src} select ${outer} as k from h`, ['k'], of)

    it('has no NULL in the grand total where the cast function of an argument gives its NULL a value', async () => {
      // the grand total omits both, and `bytea` becomes `ONLINE` there: every row has a value
      expect(await over('case when subtotal = 1 then tag else status end', converting)).toEqual([
        'k:null',
      ])
      expect(await over('case when subtotal = 1 then status else tag end', converting)).toEqual([
        'k:null',
      ])
      expect(await over('coalesce(tag, status)', converting)).toEqual(['k:null'])
      expect(await over('coalesce(status, tag)', converting)).toEqual(['k:null'])
    })

    it('has the NULL of the grand total where every conversion keeps NULL', async () => {
      // the controls: the same query where no cast function is called for NULL, and arguments of one type
      expect(await over('case when subtotal = 1 then tag else status end', own)).toEqual([
        'k:null!',
      ])
      expect(await over('coalesce(tag, status)', own)).toEqual(['k:null!'])
      expect(await over('coalesce(status, status)', converting)).toEqual(['k:null!'])
      expect(await over('case when subtotal = 1 then status else status end', converting)).toEqual([
        'k:null!',
      ])
    })

    it('reads the sets of the SELECT the expression is in the same way', async () => {
      const direct = (outer: string, of: TraceCatalog) =>
        columns(
          `with ${src.split(',\n')[0]} select ${outer} as k from src group by grouping sets ((status, tag), ())`,
          ['k'],
          of
        )
      expect(await direct('coalesce(tag, status)', converting)).toEqual(['k:null'])
      expect(await direct('coalesce(tag, status)', own)).toEqual(['k:null!'])
    })
  })

  describe('a NULL a CASE made below the grouping stays one when its key is kept in every set (F6)', () => {
    const labels = `labels as materialized (
        select case when status is null then 'none'::text end as a, id::text as c from stock)`
    const over = (outer: string, select = 'a, c') =>
      columns(
        `with ${labels}, g as materialized (select ${select} from labels group by a, rollup (c)) select ${outer} as k from g`,
        ['k'],
        own
      )

    it('is NULL in the subtotal of the NULL group, which has no `c`', async () => {
      expect(await over('coalesce(a, c)')).toEqual(['k:null!'])
      expect(await over('coalesce(a, c)', '*')).toEqual(['k:null!'])
      expect(await over('coalesce(a, c)', 'labels.a, labels.c')).toEqual(['k:null!'])
      // under a strict operator and in a nested COALESCE
      expect(await over("coalesce(a || 'x', c)")).toEqual(['k:null!'])
      expect(await over('coalesce(coalesce(a, c), c)')).toEqual(['k:null!'])
      // the key alone, and a CASE over it, which keep the NULL as before
      expect(await over('a')).toEqual(['k:null!'])
      expect(await over('case when c is null then a else a end')).toEqual(['k:null!'])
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

  describe('a named projection recovers a column a set keeps, and leaves the rest to the match (F7)', () => {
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

    it('proves the columns a set keeps non-null where the filter says the join matched', async () => {
      // every set keeps both columns of `r`, and the rollup is of another column
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'acct', 'where rid is not null')
      ).toEqual(['k:nn'])
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'rid', 'where acct is not null')
      ).toEqual(['k:nn'])
      // the column that is rolled up proves the match for the one the sets keep, as the star does
      expect(await joined('r.account_id, rollup (r.id)', 'acct', 'where rid is not null')).toEqual([
        'k:nn',
      ])
    })

    it('keeps the NULL of an unmatched join, and the NULL of a column that a set leaves out', async () => {
      // the controls: no filter says the join matched, and the match gives no value to the column a set omits
      expect(await joined('r.id, r.account_id, rollup (l.id)', 'acct', '')).toEqual(['k:null!'])
      expect(
        await joined('r.id, r.account_id, rollup (l.id)', 'acct', 'where l.id is not null')
      ).toEqual(['k:null!'])
      expect(await joined('r.account_id, rollup (r.id)', 'rid', 'where acct is not null')).toEqual([
        'k:null!',
      ])
      expect(await joined('r.account_id, rollup (r.id)', 'acct', '')).toEqual(['k:null!'])
    })
  })
})
