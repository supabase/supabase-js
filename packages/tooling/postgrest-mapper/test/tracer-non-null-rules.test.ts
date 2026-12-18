import { Client } from 'pg'
import { createTracer, type CatalogRelation, type TraceCatalog, type Tracer } from '../src'
import { stackDbUrl } from './support/acquired'

/**
 * The tracer's non-null rules for aggregates, EXISTS, operators, CASE and null-rejecting predicates, each run twice:
 * the tracer reads the query, and the query runs on the test stack's Postgres over rows that hold NULLs.
 *
 * - `nn`: the tracer proves the column non-null, and no row the query returns holds a NULL there.
 * - `null!`: the tracer leaves it nullable, and a returned row really holds a NULL (the rule's boundary is real).
 * - `null`: the tracer leaves it nullable though no returned row has a NULL here: what it does not prove, such as
 *   operators outside its allowlist.
 */
type Expected = 'nn' | 'null!' | 'null'

const TABLES: Record<
  string,
  { columns: [name: string, type: string, notNull?: true][]; rows: unknown[][] }
> = {
  accounts: {
    columns: [
      ['id', 'integer', true],
      ['owner_id', 'integer'],
      ['label', 'text', true],
      ['note', 'text'],
      ['qty', 'integer', true],
      ['balance', 'numeric', true],
      ['amount', 'numeric'],
      ['weight', 'double precision', true],
      ['flag', 'boolean', true],
      ['maybe', 'boolean'],
      ['created', 'timestamp with time zone', true],
      ['mood', 'pg_temp.mood'],
    ],
    rows: [
      [1, 1, 'a', 'n1', 2, '10.5', '1', 1.5, true, true, '2024-01-01T00:00:00Z', 'happy'],
      [2, 1, 'b', null, 3, '0', null, 2, false, null, '2024-01-02T00:00:00Z', null],
      [3, null, 'c', 'n3', 4, '-5', '7', 0.5, true, false, '2024-01-03T00:00:00Z', 'sad'],
      [4, 2, 'a', null, 5, '1', null, 1, false, true, '2024-01-04T00:00:00Z', 'happy'],
    ],
  },
  owners: {
    columns: [
      ['id', 'integer', true],
      ['name', 'text'],
    ],
    rows: [
      [1, 'x'],
      [2, null],
      [3, 'z'],
    ],
  },
}

let client: Client
let tracer: Tracer
let catalog: TraceCatalog

beforeAll(async () => {
  tracer = await createTracer()
  client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  // temp objects live in this session only: nothing is left on the stack
  await client.query(`create type pg_temp.mood as enum ('happy', 'sad')`)
  const relations: CatalogRelation[] = []
  for (const [name, { columns, rows }] of Object.entries(TABLES)) {
    const ddl = columns.map(([c, type, notNull]) => `${c} ${type}${notNull ? ' not null' : ''}`)
    await client.query(`create temp table ${name} (${ddl.join(', ')})`)
    for (const row of rows) {
      const marks = row.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`insert into ${name} values (${marks})`, row)
    }
    relations.push({
      schema: 'pg_temp',
      name,
      kind: 'table',
      columns: columns.map(([c, type, notNull]) => ({ name: c, type, notNull: notNull === true })),
    })
  }
  catalog = { relations, searchPath: ['pg_temp'] }
}, 60_000)
afterAll(async () => {
  await client?.end()
})

async function check(sql: string, expected: Record<string, Expected>): Promise<void> {
  const names = Object.keys(expected)
  const traced = await tracer.trace({ sql, columns: names, catalog })
  expect(traced.error).toBeUndefined()
  const executed = await client.query({ text: sql, rowMode: 'array' })
  const verdicts = names.map((name, i): Expected => {
    const column = traced.columns[i]!
    expect(column.reason !== undefined).toBe(column.nullable)
    if (!column.nullable) {
      // a proven column holds no NULL, in any returned row
      expect(executed.rows.map((row) => row[i])).not.toContain(null)
      return 'nn'
    }
    return executed.rows.some((row) => row[i] === null) ? 'null!' : 'null'
  })
  // a `null!` column is nullable by the tracer's verdict and by what the query returns, a `null` one only by the former
  expect(Object.fromEntries(names.map((n, i) => [n, verdicts[i]]))).toEqual(expected)
}

describe('aggregates in a query with a plain GROUP BY', () => {
  it('are non-null when every group has a row and a NULL input cannot empty them', async () => {
    await check(
      `select label,
              array_agg(note) as arr, array_agg(distinct note) as arr_d, json_agg(note) as j, jsonb_agg(note) as jb,
              bool_and(flag) as b_and, bool_or(flag) as b_or, every(flag) as ev, string_agg(label, ',') as sa,
              count(note) as c, pg_catalog.array_agg(qty) as q
         from accounts group by label`,
      {
        label: 'nn',
        arr: 'nn',
        arr_d: 'nn',
        j: 'nn',
        jb: 'nn',
        b_and: 'nn',
        b_or: 'nn',
        ev: 'nn',
        sa: 'nn',
        c: 'nn',
        q: 'nn',
      }
    )
  })

  it('stay nullable for an input that can be NULL where the aggregate skips NULL inputs', async () => {
    await check(
      `select label, bool_or(maybe) as b_or, bool_and(maybe) as b_and, string_agg(note, ',') as sa, max(note) as m
         from accounts group by label`,
      { label: 'nn', b_or: 'null!', b_and: 'null!', sa: 'null!', m: 'null!' }
    )
  })

  it('stay nullable without a GROUP BY, where an empty input gives NULL, except count', async () => {
    await check(
      `select array_agg(label) as arr, json_agg(label) as j, bool_or(flag) as b_or, count(label) as c
         from accounts where qty > 100`,
      { arr: 'null!', j: 'null!', b_or: 'null!', c: 'nn' }
    )
  })

  it('stay nullable under a FILTER, which can leave a group without input', async () => {
    await check(
      `select label, array_agg(note) filter (where qty > 100) as arr, count(*) filter (where qty > 100) as c
         from accounts group by label`,
      { label: 'nn', arr: 'null!', c: 'nn' }
    )
  })

  it('stay nullable under GROUPING SETS, ROLLUP and CUBE and an empty grouping set', async () => {
    await check(`select label, array_agg(qty) as arr from accounts group by rollup (label)`, {
      label: 'null!',
      arr: 'null',
    })
    await check(`select label, array_agg(qty) as arr from accounts group by cube (label)`, {
      label: 'null!',
      arr: 'null',
    })
    await check(`select array_agg(qty) as arr from accounts where qty > 100 group by ()`, {
      arr: 'null!',
    })
    await check(
      `select array_agg(qty) as arr from accounts where qty > 100 group by grouping sets (())`,
      { arr: 'null!' }
    )
  })

  it('stay nullable as a window function, whose frame can be empty', async () => {
    await check(
      `select array_agg(qty) over (order by id rows between 1 following and 2 following) as arr from accounts`,
      { arr: 'null!' }
    )
  })

  it('need a group key that reads a column, which no constant can stand in for', async () => {
    await check(
      `select lower(label) as l, array_agg(qty) as arr, count(*) as c from accounts group by lower(label)`,
      { l: 'null', arr: 'nn', c: 'nn' }
    )
    await check(`select 1 as k, array_agg(qty) as arr from accounts where qty > 100 group by 1`, {
      k: 'nn',
      arr: 'null',
    })
  })
})

describe('EXISTS', () => {
  it('is non-null, alone, negated and as the value of a scalar subquery that always yields a row', async () => {
    await check(
      `select exists(select 1 from accounts where qty > 100) as a,
              not exists(select 1 from accounts) as b,
              (select exists(select 1 from accounts where qty > 100)) as c`,
      { a: 'nn', b: 'nn', c: 'nn' }
    )
    await check(
      `select o.id, (select exists(select 1 from accounts a where a.owner_id = o.id)) as has from owners o`,
      { id: 'nn', has: 'nn' }
    )
  })

  it('is nullable in a scalar subquery that can yield no row, or is no EXISTS', async () => {
    await check(
      `select (select exists(select 1) where false) as a,
              (select exists(select 1) limit 0) as b,
              (select exists(select 1) from owners where false) as c,
              (select exists(select 1) having false) as d,
              (select 1) as e,
              (select exists(select 1) union all select exists(select 2) limit 0) as f,
              1 in (select id from owners) as g`,
      { a: 'null!', b: 'null!', c: 'null!', d: 'null!', e: 'null', f: 'null!', g: 'null' }
    )
  })
})

describe('operators over non-null operands', () => {
  it('are non-null for the allowlisted arithmetic, comparisons, boolean operators and ||', async () => {
    await check(
      `select (balance * 100::numeric) * (-1)::numeric as a, -balance as b, qty + 1 as c, qty - 1::int8 as d,
              weight / 2.5::float8 as e, qty * qty as f, qty = 1 as g, label <> 'x' as h, flag and not flag as i,
              flag or qty > 2 as j, label || 'x' as k, label || qty::text as l, created > created as m,
              balance::int4 + 1 as n, 'x' < label as o, balance >= 1::numeric as p,
              balance * 2 as q, qty + balance as r, weight - qty as s, balance / 2 as t
         from accounts`,
      {
        a: 'nn',
        b: 'nn',
        c: 'nn',
        d: 'nn',
        e: 'nn',
        f: 'nn',
        g: 'nn',
        h: 'nn',
        i: 'nn',
        j: 'nn',
        k: 'nn',
        l: 'nn',
        m: 'nn',
        n: 'nn',
        o: 'nn',
        p: 'nn',
        q: 'nn',
        r: 'nn',
        s: 'nn',
        t: 'nn',
      }
    )
  })

  it('are nullable over an operand that can be NULL', async () => {
    await check(
      `select amount * 2::numeric as a, -amount as b, note || 'x' as c, balance >= amount as d, flag or maybe as e,
              not maybe as f, qty + owner_id as g, amount * 2 as h, weight + owner_id as i
         from accounts`,
      {
        a: 'null!',
        b: 'null!',
        c: 'null!',
        d: 'null!',
        e: 'null!',
        f: 'null!',
        g: 'null!',
        h: 'null!',
        i: 'null!',
      }
    )
  })

  it('stay nullable outside the allowlist, where the operator may not be the exact pg_catalog one', async () => {
    await check(
      `select created + interval '1 day' as c, label ~~ 'x' as d,
              mood = 'happy' as e, balance ^ 2::numeric as f, qty % 2 as g
         from accounts where mood is not null`,
      { c: 'null', d: 'null', e: 'null', f: 'null', g: 'null' }
    )
  })
})

describe('CASE', () => {
  it('is non-null when every THEN and the ELSE are', async () => {
    await check(
      `select case when note is null then 'a' else 'b' end as a,
              case qty when 1 then label else 'z' end as b,
              case when flag then (case when qty > 2 then label else 'q' end) else label end as c,
              case when note = 'n1' then 1 when qty > 2 then 2 else 3 end as d
         from accounts`,
      { a: 'nn', b: 'nn', c: 'nn', d: 'nn' }
    )
  })

  it('is nullable without an ELSE or with a nullable result', async () => {
    await check(
      `select case when flag then 1 end as a,
              case when qty > 2 then note else 'x' end as b,
              case when flag then label else note end as c,
              case when flag then label else (case when qty > 2 then note else 'x' end) end as d
         from accounts`,
      { a: 'null!', b: 'null!', c: 'null!', d: 'null!' }
    )
  })
})

describe('null-rejecting predicates', () => {
  it('prove the column an AND conjunct of WHERE compares or tests', async () => {
    await check(`select note as a from accounts where note = 'n1'`, { a: 'nn' })
    await check(`select note as a from accounts where note is not null`, { a: 'nn' })
    await check(
      `select note as a, amount as b, qty as c from accounts where qty > 0 and note > 'n' and amount <= 10::numeric`,
      { a: 'nn', b: 'nn', c: 'nn' }
    )
    await check(`select q.n as a from (select note as n from accounts where note = 'n1') q`, {
      a: 'nn',
    })
  })

  it('prove the column compared with a number of another numeric type', async () => {
    // numeric against an int4 and an int8 literal, int4 against a numeric one: an implicit cast makes the pair one type
    await check(`select amount as a from accounts where amount <= 10`, { a: 'nn' })
    await check(`select amount as a from accounts where amount < 2147483648`, { a: 'nn' })
    await check(`select owner_id as a from accounts where owner_id > 1.5`, { a: 'nn' })
  })

  it('do not prove a column under OR, NOT or a test for NULL', async () => {
    await check(`select note as a from accounts where note = 'n1' or qty > 0`, { a: 'null!' })
    await check(`select note as a from accounts where note is null`, { a: 'null!' })
    await check(`select note as a from accounts where not (note is null) or qty > 0`, {
      a: 'null!',
    })
    await check(`select note as a from accounts where not (note = 'n1')`, { a: 'null' })
  })

  it('do not prove a column the comparison does not name, or compare with an operator that is not proven', async () => {
    await check(`select note as a from accounts where lower(note) = 'n1'`, { a: 'null' })
    await check(`select mood as a from accounts where mood = 'happy'`, { a: 'null' })
  })

  it('stay nullable for a grouping column of GROUPING SETS', async () => {
    await check(`select note as a from accounts where note = 'n1' group by rollup (note)`, {
      a: 'null!',
    })
  })

  it('prove a column of an inner join through its ON', async () => {
    await check(
      `select o.name as a, a.note as b
         from accounts a join owners o on o.id = a.owner_id and o.name > 'a' and a.note = a.note`,
      { a: 'nn', b: 'nn' }
    )
    await check(
      `select j.name as a from (accounts a join owners o on o.id = a.owner_id and o.name > 'a') j`,
      { a: 'nn' }
    )
  })

  it('prove a column of the outer-joined side of a LEFT JOIN through WHERE, even a NOT NULL one', async () => {
    await check(
      `select o.name as a from accounts a left join owners o on o.id = a.owner_id where o.name > 'a'`,
      { a: 'nn' }
    )
    await check(
      `select o.id as a, o.name as b from accounts a left join owners o on o.id = a.owner_id where o.id = 1`,
      { a: 'nn', b: 'null' }
    )
  })

  it('do not prove a column through the ON of an outer join', async () => {
    await check(
      `select o.name as a from accounts a left join owners o on o.id = a.owner_id and o.name > 'a'`,
      { a: 'null!' }
    )
    await check(
      `select a.note as a from owners o right join accounts a on a.owner_id = o.id and a.note > 'a'`,
      { a: 'null!' }
    )
  })

  it('keep a column nullable when an outer join makes it the nullable side after an inner join proved it', async () => {
    await check(
      `select o.name as a
         from accounts a left join (owners o join accounts b on o.name = b.note) on o.id = a.owner_id`,
      { a: 'null!' }
    )
  })
})

/**
 * `TracedColumn.queryNull`: a NULL the query makes itself, whatever the stored columns hold.
 *
 * - `query`: the tracer marks the column (it is nullable), and a returned row holds a NULL there.
 * - `data`: the column is nullable and the tracer leaves it unmarked: its NULLs come from the stored columns or from a
 *   function or an operator over them.
 * - `nn`: the tracer proves the column non-null, which carries no mark.
 */
async function checkQueryNull(
  sql: string,
  expected: Record<string, 'query' | 'data' | 'nn'>,
  relations: CatalogRelation[] = []
): Promise<void> {
  const names = Object.keys(expected)
  const traced = await tracer.trace({
    sql,
    columns: names,
    catalog: { ...catalog, relations: [...catalog.relations, ...relations] },
  })
  expect(traced.error).toBeUndefined()
  const executed =
    relations.length === 0 ? await client.query({ text: sql, rowMode: 'array' }) : undefined
  const verdicts = names.map((_, i) => {
    const column = traced.columns[i]!
    if (!column.nullable) {
      expect(column.queryNull).toBeUndefined()
      return 'nn'
    }
    if (column.queryNull === undefined) return 'data'
    // the mark is not an empty claim: the sample rows really hold the NULL
    if (executed) expect(executed.rows.map((row) => row[i])).toContain(null)
    return 'query'
  })
  expect(Object.fromEntries(names.map((n, i) => [n, verdicts[i]]))).toEqual(expected)
}

describe('NULLs the query makes (queryNull)', () => {
  it('marks a NULL constant, a cast of one, and a CASE with no ELSE or an ELSE NULL, with the reason', async () => {
    const sql = `select null as a, null::text as b, case when flag then note end as c,
                        case when flag then label else null end as d from accounts`
    await checkQueryNull(sql, { a: 'query', b: 'query', c: 'query', d: 'query' })
    const traced = await tracer.trace({ sql, columns: ['a', 'b', 'c', 'd'], catalog })
    expect(traced.columns.map((c) => c.queryNull)).toEqual([
      'NULL constant',
      'NULL constant',
      'CASE without an ELSE',
      'NULL constant',
    ])
  })

  it('marks a CASE whose result is one, at any depth, and one whose other results are nullable', async () => {
    await checkQueryNull(
      `select case when flag then label else (case when qty > 4 then label end) end as a,
              case when flag then note else (case when qty > 2 then null::text else note end) end as b,
              (case when flag then label end)::text as c
         from accounts`,
      { a: 'query', b: 'query', c: 'query' }
    )
  })

  it('does not mark a NULL the stored columns hold, nor one of a function, an operator or a cast', async () => {
    await checkQueryNull(
      `select note as a, case when flag then note else 'x' end as b, case when flag then label else note end as c,
              note::text as d, lower(note) as e, note || 'x' as f, (select max(note) from accounts) as g,
              label as h, case when flag then label else 'x' end as i
         from accounts`,
      {
        a: 'data',
        b: 'data',
        c: 'data',
        d: 'data',
        e: 'data',
        f: 'data',
        g: 'data',
        h: 'nn',
        i: 'nn',
      }
    )
  })

  it('clears it where COALESCE has a non-null argument, and keeps it where every argument is the query’s', async () => {
    await checkQueryNull(
      `select coalesce(case when flag then label end, 'x') as a,
              coalesce(case when flag then label end, note) as b,
              coalesce(case when flag then label end, null) as c,
              coalesce(null::text, case when flag then label end) as d
         from accounts`,
      { a: 'nn', b: 'data', c: 'query', d: 'query' }
    )
  })

  it('marks the nullable side of an outer join, a stored NOT NULL column or a nullable one, until a WHERE proves it', async () => {
    await checkQueryNull(
      `select a.id as a, o.id as b, o.name as c from accounts a left join owners o on o.id = a.owner_id`,
      { a: 'nn', b: 'query', c: 'query' }
    )
    await checkQueryNull(
      `select o.id as a, a.note as b from owners o right join accounts a on a.owner_id = o.id and a.note > 'a'`,
      { a: 'query', b: 'data' }
    )
    await checkQueryNull(
      `select a.id as a, o.id as b from accounts a full join owners o on o.id = a.owner_id`,
      { a: 'query', b: 'query' }
    )
    await checkQueryNull(
      `select o.id as a from accounts a left join owners o on o.id = a.owner_id where o.id = 1`,
      { a: 'nn' }
    )
  })

  it('marks a column of a set operation arm that makes one, a VALUES that holds one, and a column grouping sets leave out', async () => {
    await checkQueryNull(
      `select note as a, label as b from accounts union all select null::text, label from accounts`,
      { a: 'query', b: 'nn' }
    )
    await checkQueryNull(`select note as a from accounts union all select label from accounts`, {
      a: 'data',
    })
    await checkQueryNull(`select note as a from accounts except select null::text`, { a: 'data' })
    await checkQueryNull(`select null::text as a intersect select null::text`, { a: 'query' })
    // a row of the intersection is in both arms, so a column that one arm has NULL in every row is NULL in every one
    await checkQueryNull(`select note as a from accounts intersect select null::text`, {
      a: 'query',
    })
    await checkQueryNull(`select null::text as a intersect select note from accounts`, {
      a: 'query',
    })
    // the control: the NULLs of both arms are the data's
    await checkQueryNull(`select note as a from accounts intersect select note from accounts`, {
      a: 'data',
    })
    await checkQueryNull(`select v from (values ('a'), (null)) t(v)`, { v: 'query' })
    await checkQueryNull(`select label as a, count(*) as c from accounts group by rollup (label)`, {
      a: 'query',
      c: 'nn',
    })
  })

  it('keeps a strict operator over a NULL the query makes, and clears it with COALESCE', async () => {
    const from = 'from accounts a left join owners o on o.id = a.owner_id'
    await checkQueryNull(
      `select o.name || '!' as a, o.id + 1 as b, o.name || a.note as c, a.label || o.name as d,
              a.note || '!' as e, a.label || '!' as f, coalesce(o.name, 'x') || '!' as g ${from}`,
      { a: 'query', b: 'query', c: 'query', d: 'query', e: 'data', f: 'nn', g: 'nn' }
    )
    // an operator the tracer does not prove strict (`||` on arrays is not) says no more than nullable
    await checkQueryNull(`select array[o.id] || o.id as a ${from}`, { a: 'data' })
  })

  it('keeps the proof of a column every grouping set keeps, and marks one a set leaves out', async () => {
    await checkQueryNull(
      `select label as a, note as b, count(*) as c from accounts group by label, rollup (note)`,
      { a: 'nn', b: 'query', c: 'nn' }
    )
    await checkQueryNull(
      `select label as a, note as b from accounts group by grouping sets ((label, note), (label))`,
      { a: 'nn', b: 'query' }
    )
    // an ordinal names the column of the target list, a cube leaves each of its columns out of some set
    await checkQueryNull(`select label as a, note as b from accounts group by 1, cube (2)`, {
      a: 'nn',
      b: 'query',
    })
    await checkQueryNull(
      `select label as a, note as b from accounts group by grouping sets ((label), (note))`,
      { a: 'query', b: 'query' }
    )
    // a grouping expression of every set keeps what it proves, a cast or a COALESCE of it too
    await checkQueryNull(
      `select coalesce(note, 'x') as a, qty + 1 as b, label as c from accounts
        group by coalesce(note, 'x'), qty + 1, rollup (label)`,
      { a: 'nn', b: 'nn', c: 'query' }
    )
  })

  it('says no more than nullable where it cannot tell which set leaves a column out', async () => {
    // an expression of grouping columns that no grouping expression is
    await checkQueryNull(
      `select case when label = 'a' then 'x' else 'y' end as a from accounts group by rollup (label)`,
      { a: 'data' }
    )
  })

  it('is kept through a view that reads it, a precomputed trace of one too, and cleared where the outer query proves it', async () => {
    const view = (definition: string, columns: [string, string][]): CatalogRelation => ({
      schema: 'pg_temp',
      name: 'v',
      kind: 'view',
      columns: columns.map(([name, type]) => ({ name, type, notNull: false })),
      definition,
    })
    const traced = view(
      `SELECT case when a.flag then a.label end AS shown, a.note AS stored, null::text AS nothing FROM accounts a`,
      [
        ['shown', 'text'],
        ['stored', 'text'],
        ['nothing', 'text'],
      ]
    )
    await checkQueryNull(
      `select shown as a, stored as b, nothing as c from v`,
      { a: 'query', b: 'data', c: 'query' },
      [traced]
    )
    // a view over that view
    const over: CatalogRelation = {
      ...view(`SELECT shown AS outer_shown, stored AS outer_stored FROM v`, [
        ['outer_shown', 'text'],
        ['outer_stored', 'text'],
      ]),
      name: 'w',
    }
    await checkQueryNull(
      `select outer_shown as a, outer_stored as b from w`,
      { a: 'query', b: 'data' },
      [traced, over]
    )
    // a trace the caller already has carries its marks
    const precomputed: CatalogRelation = {
      ...view('', [
        ['shown', 'text'],
        ['stored', 'text'],
      ]),
      traced: [
        { nullable: true, reason: 'NULL constant', queryNull: 'NULL constant' },
        { nullable: true, reason: 'nullable column' },
      ],
    }
    await checkQueryNull(`select shown as a, stored as b from v`, { a: 'query', b: 'data' }, [
      precomputed,
    ])
    // a WHERE that rejects the NULL proves the column
    await checkQueryNull(`select shown as a from v where shown = 'a'`, { a: 'nn' }, [traced])
  })
})

describe('NULLs the query makes, kept through every step (c10a: F1, F2, F10)', () => {
  const outer = 'from accounts a left join owners o on o.id = a.owner_id'

  it('F1: a column grouped by its output alias is the grouping expression, the column of the input wins over the alias', async () => {
    await checkQueryNull(
      `select 1 as marker, count(*) as n from accounts group by rollup (marker)`,
      { marker: 'query', n: 'nn' }
    )
    await checkQueryNull(
      `select (note is distinct from 'n1') as flagged, count(*) as n from accounts group by rollup (flagged)`,
      { flagged: 'query', n: 'nn' }
    )
    await checkQueryNull(`select label as a from accounts group by rollup (a)`, { a: 'query' })
    // the input column `label` is what a bare name in GROUP BY is, whatever the output column is called
    await checkQueryNull(`select 1 as label, count(*) as n from accounts group by rollup (label)`, {
      label: 'nn',
      n: 'nn',
    })
    // control: a constant no grouping set names
    await checkQueryNull(`select 1 as marker, id from accounts group by rollup (id)`, {
      marker: 'nn',
      id: 'query',
    })
  })

  it('F1: the qualified and the bare name of a column are one grouping expression', async () => {
    await checkQueryNull(
      `select a.id as x, a.id + 1 as y from accounts a group by grouping sets ((a.id, a.label), (id))`,
      { x: 'nn', y: 'nn' }
    )
    await checkQueryNull(
      `select a.id as x, a.label as y from accounts a group by grouping sets ((a.id, a.label), (id))`,
      { x: 'nn', y: 'query' }
    )
    // two columns of one name in two relations are two grouping expressions
    await checkQueryNull(
      `select a.id as x, o.id as y from accounts a join owners o on true
        group by grouping sets ((a.id, o.id), (a.id))`,
      { x: 'nn', y: 'query' }
    )
  })

  it('F1: says no more than nullable where it cannot tell what a grouping name is', async () => {
    // `g` is a function's column or the alias: the tracer does not know the columns of a function
    await checkQueryNull(
      `select 1 as marker, count(*) as n from generate_series(1, 2) g group by rollup (marker)`,
      { marker: 'data', n: 'nn' }
    )
    await checkQueryNull(
      `select (g is distinct from 1) as flagged from generate_series(1, 2) g group by rollup (flagged)`,
      { flagged: 'data' }
    )
  })

  it('F2: a strict operator keeps the NULL of the query through the next one, and so does NOT', async () => {
    await checkQueryNull(
      `select o.name || '!' || '?' as a, o.id + 1 + 2 as b, not (o.id = 1) as c, not not (o.id = 1) as d ${outer}`,
      { a: 'query', b: 'query', c: 'query', d: 'query' }
    )
    // control: the NULLs of the stored columns are the data's, a NOT over a non-null operand is non-null
    await checkQueryNull(
      `select a.note || '!' || '?' as a, not a.maybe as b, not a.flag as c, coalesce(o.name, 'x') || '!' || '?' as d ${outer}`,
      { a: 'data', b: 'data', c: 'nn', d: 'nn' }
    )
    // AND and OR are three-valued: no mark
    await checkQueryNull(`select (o.id = 1) and a.flag as a, (o.id = 1) or a.flag as b ${outer}`, {
      a: 'data',
      b: 'data',
    })
  })

  it('F10: a WHERE that rejects the NULLs of a joined column says the join matched', async () => {
    const from = `from owners o left join accounts a on a.owner_id = o.id`
    await checkQueryNull(
      `select a.label as x, a.label || '!' as y, a.qty + 1 as z ${from} where a.id is not null`,
      { x: 'nn', y: 'nn', z: 'nn' }
    )
    await checkQueryNull(`select a.label as x, a.label || '!' as y ${from} where a.qty > 2`, {
      x: 'nn',
      y: 'nn',
    })
    // control: another join the WHERE says nothing of, and a condition that does not reject the NULL
    await checkQueryNull(
      `select b.label as x, a.label as y ${from} left join accounts b on b.owner_id = o.id + 100
        where a.id is not null`,
      { x: 'query', y: 'nn' }
    )
    await checkQueryNull(`select a.label as x ${from} where a.id is not null or o.id = 3`, {
      x: 'query',
    })
    await checkQueryNull(`select a.label as x ${from} where a.id is null`, { x: 'query' })
  })
})

describe('NULLs the query makes, through a `*`, a CASE with no ELSE and a matched join (c11a: F4, F5, F12)', () => {
  it('F4: a column of `*` that a grouping set leaves out is the query’s NULL, one every set keeps is not', async () => {
    await checkQueryNull(`select * from owners group by rollup (id, name)`, {
      id: 'query',
      name: 'query',
    })
    await checkQueryNull(`select o.*, count(*) as n from owners o group by o.id, rollup (o.name)`, {
      id: 'nn',
      name: 'query',
      n: 'nn',
    })
  })

  it('F4: an ordinal counts the columns of a `*` before it', async () => {
    // ordinal 3 is `marker` once `o.*` is expanded: the subtotal rows have none, and `n` is no grouping column
    await checkQueryNull(
      `select o.*, 7 as marker, count(*) as n from owners o group by o.id, o.name, rollup (3)`,
      { id: 'nn', name: 'data', marker: 'query', n: 'nn' }
    )
    // the control: an ordinal before the `*` names the same column as it always did
    await checkQueryNull(
      `select 7 as marker, o.*, count(*) as n from owners o group by o.id, o.name, rollup (1)`,
      { marker: 'query', id: 'nn', name: 'data', n: 'nn' }
    )
  })

  it('F5: a CASE with no ELSE keeps its type, so a strict operator and NOT keep the NULL of the query', async () => {
    await checkQueryNull(
      `select (case when flag then note end) || '!' as a, not (case when flag then true end) as b,
              (case when flag then label end)::text || '!' as c from accounts`,
      { a: 'query', b: 'query', c: 'query' }
    )
    // the controls: an ELSE makes the NULL the data's, or none
    await checkQueryNull(
      `select (case when flag then label else 'x' end) || '!' as a, (case when flag then note else 'x' end) || '!' as b,
              not (case when flag then true else false end) as c from accounts`,
      { a: 'nn', b: 'data', c: 'nn' }
    )
  })

  it('c12a F2: a join that matched does not give back the NULL a grouping set makes of a column of `*`', async () => {
    const grouped = (by: string) =>
      `select g.id as id, g.name as name from
         (select o.* from accounts a left join owners o on o.id = a.owner_id group by ${by}) g`
    // `name` is in every set and a WHERE on it says the join matched; `id` is NULL in the subtotal rows all the same, and a
    // predicate over the grouping makes it a NULL no refusal says (c24a accepted limit)
    await checkQueryNull(`${grouped('o.name, rollup (o.id)')} where g.name is not null`, {
      id: 'data',
      name: 'nn',
    })
    // the other way round
    await checkQueryNull(`${grouped('o.id, rollup (o.name)')} where g.id is not null`, {
      id: 'nn',
      name: 'data',
    })
    // the control: with no grouping set the match still proves the column of the join
    await checkQueryNull(`${grouped('o.id, o.name')} where g.name is not null`, {
      id: 'nn',
      name: 'nn',
    })
  })

  it('c12a F12: a key that names one referenced column twice proves no join', async () => {
    const column = (name: string) => ({ name, type: 'integer', notNull: true })
    const keyed = (columns: string[], referencedColumns: string[]): CatalogRelation[] => [
      {
        schema: 'pg_temp',
        name: 'refs',
        kind: 'table',
        columns: [column('org_id'), column('repo_id')],
      },
      {
        schema: 'pg_temp',
        name: 'conns',
        kind: 'table',
        columns: [column('org_id'), column('repo_id')],
        enforcedKeys: [
          { columns, referencedSchema: 'pg_temp', referencedTable: 'refs', referencedColumns },
        ],
      },
    ]
    const nullable = async (relations: CatalogRelation[], on: string): Promise<boolean> => {
      const traced = await tracer.trace({
        sql: `select r.repo_id from conns c left join refs r on ${on}`,
        columns: ['repo_id'],
        catalog: { relations, searchPath: ['pg_temp'] },
      })
      expect(traced.error).toBeUndefined()
      return traced.columns[0]!.nullable
    }
    // the control: the key as a database holds it, matched whole
    expect(
      await nullable(
        keyed(['org_id', 'repo_id'], ['org_id', 'repo_id']),
        'c.org_id = r.org_id and c.repo_id = r.repo_id'
      )
    ).toBe(false)
    // a damaged key repeating a column: two referencing columns equated to the one column are no key of the table
    const damaged = keyed(['repo_id', 'repo_id'], ['repo_id', 'repo_id'])
    expect(await nullable(damaged, 'c.repo_id = r.repo_id and c.org_id = r.repo_id')).toBe(true)
  })

  it('c12a F6: CASE branches of compatible numeric types keep the NULL of a missing ELSE through a strict operator', async () => {
    await checkQueryNull(
      `select (case when id = 1 then id::bigint when id = 3 then 0 end) + 1 as a,
              (case when id = 1 then balance when id = 3 then 0 end) + balance as b,
              (case when id = 1 then weight when id = 3 then 0 end) * weight as c,
              (case when id = 1 then 0 when id = 3 then id::bigint end) + 1 as d,
              (case when id = 1 then balance when id = 3 then 0 end) + qty as e,
              (case when id = 1 then 1::float4 end) * qty as f
         from accounts`,
      { a: 'query', b: 'query', c: 'query', d: 'query', e: 'query', f: 'query' }
    )
    // the controls: an ELSE makes the result non-null, and a stored nullable column is the data's NULL
    await checkQueryNull(
      `select (case when id = 1 then id::bigint when id = 3 then 0 else 5 end) + 1 as a,
              (case when id = 1 then amount when id = 3 then 0 else 5 end) + balance as b,
              (case when id = 1 then balance when id = 3 then 0 else 5 end) + qty as c
         from accounts`,
      { a: 'nn', b: 'data', c: 'nn' }
    )
  })

  it('F12: a stored nullable column of the joined table that a WHERE rejects NULL for says the join matched', async () => {
    const from = `from owners o left join accounts a on a.owner_id = o.id`
    await checkQueryNull(
      `select a.label as x, a.id as y, a.note as z, a.label || '!' as w ${from} where a.note is not null`,
      { x: 'nn', y: 'nn', z: 'nn', w: 'nn' }
    )
    // the controls: a test that does not reject the NULL, and the stored column itself where nothing tests it
    await checkQueryNull(`select a.label as x ${from} where a.note is null`, { x: 'query' })
    await checkQueryNull(`select a.label as x, a.note as z ${from}`, { x: 'query', z: 'query' })
  })
})
