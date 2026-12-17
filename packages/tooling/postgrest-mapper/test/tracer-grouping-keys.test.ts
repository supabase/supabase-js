import { createTracer, type CatalogRelation, type TraceCatalog, type Tracer } from '../src'

/**
 * A selected expression and a grouping item are matched as typed expressions: a cast of a value to the type it has,
 * with no type modifier on either side, is dropped from both (PostgreSQL removes it), so the match is exact and the
 * NULL is the query's own (`queryNull`). Any other cast keeps the expression another one, and a match made past it
 * only says the NULL is possible. The catalog's column types are what the comparison reads.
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
const catalog: TraceCatalog = { relations: [items], searchPath: ['public'] }

let tracer: Tracer
beforeAll(async () => {
  tracer = await createTracer()
})

/** The columns as `name:nn`, `name:null` (a NULL that may be there) or `name:null!` (one the query makes). */
async function columns(sql: string, names: string[]): Promise<string[]> {
  const result = await tracer.trace({ sql, columns: names, catalog })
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

  it('is not an identity when the column carries a modifier', async () => {
    // a bare `numeric` over `numeric(10,2)` drops the modifier; `numeric(10,2)` over it is left to PostgreSQL
    expect(
      await columns(
        'select id, price, count(*) as n from items group by id, rollup (price::numeric)',
        ['id', 'price', 'n']
      )
    ).toEqual(['id:nn', 'price:null', 'n:nn'])
    expect(
      await columns(
        'select id, price, count(*) as n from items group by id, rollup (price::numeric(10,2))',
        ['id', 'price', 'n']
      )
    ).toEqual(['id:nn', 'price:null', 'n:nn'])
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
