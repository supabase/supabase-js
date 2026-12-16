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
              balance::int4 + 1 as n, 'x' < label as o, balance >= 1::numeric as p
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
      }
    )
  })

  it('are nullable over an operand that can be NULL', async () => {
    await check(
      `select amount * 2::numeric as a, -amount as b, note || 'x' as c, balance >= amount as d, flag or maybe as e,
              not maybe as f, qty + owner_id as g
         from accounts`,
      { a: 'null!', b: 'null!', c: 'null!', d: 'null!', e: 'null!', f: 'null!', g: 'null!' }
    )
  })

  it('stay nullable outside the allowlist, where the operator may not be the exact pg_catalog one', async () => {
    await check(
      `select balance * 2 as a, qty + balance as b, created + interval '1 day' as c, label ~~ 'x' as d,
              mood = 'happy' as e, balance ^ 2::numeric as f, qty % 2 as g
         from accounts where mood is not null`,
      { a: 'null', b: 'null', c: 'null', d: 'null', e: 'null', f: 'null', g: 'null' }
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
    await check(`select amount as a from accounts where amount <= 10`, { a: 'null' })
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
