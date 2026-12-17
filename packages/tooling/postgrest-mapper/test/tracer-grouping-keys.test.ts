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
  const withTypes = (types: string[] | null): TraceCatalog => ({
    ...catalog,
    userDefinitions: { unknownSchema: false, operators: [], functions: [], types },
  })
  const sql = (target: string) =>
    `select id, count(*) as n from items group by ${target}, rollup (id)`

  it('keeps the cast where a schema before pg_catalog defines the name', async () => {
    expect(await columns(sql('id::int8'), ['id', 'n'], withTypes(['int8']))).toEqual([
      'id:null!',
      'n:nn',
    ])
    // the path cannot be read: the name may be shadowed
    expect(await columns(sql('id::int8'), ['id', 'n'], withTypes(null))).toEqual([
      'id:null!',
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
    ).toEqual(['k:null', 'n:nn'])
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
