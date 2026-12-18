import { Client } from 'pg'
import {
  createTracer,
  type CatalogRelation,
  type ProofResult,
  type TraceCatalog,
  type Tracer,
} from '../src'
import { routineOutput, UNDESCRIBED_TYPES, type RoutineOverload } from '../src/schema/routines'
import { stackDbUrl } from './support/acquired'

/**
 * The five bounded nullability proofs of the tracer: `CASE` whose every branch is non-null (a joined column once its
 * join matched included), boolean expressions that no operand can turn into NULL, `count`, `EXISTS` and `COALESCE`,
 * for the columns of a view and for the scalar result of a `LANGUAGE sql` function.
 *
 * Everything runs twice. The tracer reads `pg_get_viewdef` text or a `prosrc` recorded from the test stack's Postgres,
 * and the view or function runs over rows that hold NULLs and unmatched outer joins:
 *
 * - `nn`: proven non-null, and no row (call) the query returns holds a NULL.
 * - `null!`: left nullable, and a returned row (the call) really holds a NULL: the rule's boundary is real.
 * - `null`: left nullable though no row holds a NULL: what the rules do not prove.
 *
 * The objects live in a schema of one transaction that is rolled back, so nothing is left on the stack.
 */
type Expected = 'nn' | 'null!' | 'null'

const SCHEMA = `tracer_bounded_${process.pid}`

const TABLES: Record<
  string,
  { columns: [name: string, type: string, notNull?: true][]; rows: unknown[][] }
> = {
  // users with an optional profile and an optional badge: a profile without a user cannot exist
  members: {
    columns: [
      ['id', 'integer', true],
      ['email', 'text', true],
      ['nick', 'text'],
    ],
    rows: [
      [1, 'a@x', 'one'],
      [2, 'b@x', null],
      [3, 'c@x', null],
      [4, 'd@x', 'four'],
    ],
  },
  profiles: {
    columns: [
      ['id', 'integer', true],
      ['user_id', 'integer', true],
      ['handle', 'text', true],
      ['bio', 'text'],
    ],
    rows: [
      [10, 1, 'h1', 'bio1'],
      [20, 2, 'h2', null],
    ],
  },
  badges: {
    columns: [
      ['id', 'integer', true],
      ['user_id', 'integer', true],
      ['profile_id', 'integer'],
      ['label', 'text', true],
    ],
    rows: [
      [100, 1, 10, 'gold'],
      [200, 3, null, 'silver'],
    ],
  },
  jobs: {
    columns: [
      ['id', 'integer', true],
      ['started_at', 'timestamp with time zone'],
      ['failed_at', 'timestamp with time zone'],
      ['flag', 'boolean'],
      ['qty', 'integer', true],
      ['label', 'text', true],
      ['note', 'text'],
    ],
    rows: [
      [1, '2024-01-01T00:00:00Z', null, true, 1, 'a', 'n'],
      [2, '2024-01-01T00:00:00Z', '2024-01-02T00:00:00Z', null, 2, 'b', null],
      [3, '2024-01-02T00:00:00Z', '2024-01-01T00:00:00Z', false, 3, 'c', null],
      [4, null, '2024-01-01T00:00:00Z', true, 4, 'd', 'n'],
      [5, null, null, null, 5, 'e', null],
      [6, 'infinity', null, true, 6, 'f', null],
    ],
  },
}

let client: Client
let tracer: Tracer
let catalog: TraceCatalog
let views = 0

/** A statement the database rejects aborts the transaction: roll back to a savepoint so the other tests go on */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  await client.query('savepoint check_point')
  try {
    return await run()
  } catch (error) {
    await client.query('rollback to savepoint check_point')
    throw error
  }
}

beforeAll(async () => {
  tracer = await createTracer()
  client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  await client.query('begin')
  await client.query(`create schema ${SCHEMA}`)
  // `pg_get_viewdef` leaves the names of this path bare, like the definitions the tracer reads in production
  await client.query(`set local search_path = ${SCHEMA}`)
  const relations: CatalogRelation[] = []
  for (const [name, { columns, rows }] of Object.entries(TABLES)) {
    const ddl = columns.map(([c, type, notNull]) => `${c} ${type}${notNull ? ' not null' : ''}`)
    await client.query(`create table ${name} (${ddl.join(', ')})`)
    for (const row of rows) {
      const marks = row.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`insert into ${name} values (${marks})`, row)
    }
    relations.push({
      schema: SCHEMA,
      name,
      kind: 'table',
      columns: columns.map(([c, type, notNull]) => ({ name: c, type, notNull: notNull === true })),
    })
  }
  catalog = {
    relations,
    searchPath: [SCHEMA],
    // a function body resolves names along its own path: nothing but the builtins is defined here
    aggregateOverloads: { unknownSchema: false, candidates: [], implicitCasts: [], domains: [] },
    userDefinitions: {
      unknownSchema: false,
      operators: [],
      functions: [],
      types: [],
      catalogTypes: [],
    },
  }
}, 60_000)

afterAll(async () => {
  await client?.query('rollback').catch(() => undefined)
  await client?.end()
})

/**
 * The query as a view: the tracer reads the text `pg_get_viewdef` returns for it, the database runs the view.
 * `expected` names the output columns in order.
 */
async function checkView(sql: string, expected: Record<string, Expected>): Promise<void> {
  const view = `v${++views}`
  const names = Object.keys(expected)
  const { rows: defs } = await guarded(async () => {
    await client.query(`create view ${view} (${names.join(', ')}) as ${sql}`)
    return client.query(`select pg_get_viewdef('${view}'::regclass) as def`)
  })
  await compare(defs[0].def, `select * from ${view}`, expected)
}

/**
 * A query the tracer reads as written, stars included, as it reads the body of a function: `pg_get_viewdef` expands
 * every star, and with it the columns a CTE hands on.
 */
async function checkQuery(sql: string, expected: Record<string, Expected>): Promise<void> {
  await compare(sql, sql, expected)
}

async function compare(
  traced: string,
  run: string,
  expected: Record<string, Expected>
): Promise<void> {
  const names = Object.keys(expected)
  const result = await tracer.trace({ sql: traced, columns: names, catalog })
  expect(result.error).toBeUndefined()
  const executed = await guarded(() => client.query({ text: run, rowMode: 'array' }))
  const verdicts = names.map((_, i): Expected => {
    const column = result.columns[i]!
    expect(column.reason !== undefined).toBe(column.nullable)
    if (!column.nullable) {
      expect(executed.rows.map((row) => row[i])).not.toContain(null)
      return 'nn'
    }
    return executed.rows.some((row) => row[i] === null) ? 'null!' : 'null'
  })
  expect(Object.fromEntries(names.map((n, i) => [n, verdicts[i]]))).toEqual(expected)
}

/** Creates the function and reads its overload back from `pg_proc`, as the catalog acquisition does */
async function routine(ddl: string, name: string): Promise<RoutineOverload> {
  await guarded(() => client.query(ddl))
  const { rows } = await client.query(
    `select p.proname as name, p.prosrc as source, p.proisstrict as strict, p.proretset as setof,
            l.lanname as language, format_type(p.prorettype, null) as returns,
            coalesce(p.proargnames, '{}') as names,
            array(select format_type(t, null) from unnest(p.proargtypes::oid[]) as t) as types
       from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = $1 and p.pronamespace = $2::regnamespace`,
    [name, SCHEMA]
  )
  const r = rows[0]
  return {
    schema: SCHEMA,
    name: r.name,
    signature: `${SCHEMA}.${r.name}(${r.types.join(',')})`,
    args: r.types.map((type: string, i: number) => ({
      name: r.names[i] ?? '',
      type,
      mode: 'in' as const,
      hasDefault: false,
    })),
    outColumns: null,
    returns: { kind: 'scalar', setof: r.setof, type: r.returns },
    volatility: 'volatile',
    strict: r.strict,
    language: r.language,
    source: r.language === 'sql' ? r.source : null,
    searchPath: null,
  }
}

/** Proves the routine, then calls it with `args` and compares what the call returns with the proof */
async function checkRoutine(
  ddl: string,
  name: string,
  expected: Expected,
  call: { args?: string; catalog?: TraceCatalog } = {}
): Promise<ProofResult> {
  const overload = await routine(ddl, name)
  const proof = await tracer.proveRoutineResultNonNull(
    overload,
    routineOutput(overload, UNDESCRIBED_TYPES),
    call.catalog ?? catalog
  )
  const { rows } = await guarded(() =>
    client.query(
      overload.returns.setof
        ? `select ${name}(${call.args ?? ''}) as v from generate_series(1, 1)`
        : `select ${name}(${call.args ?? ''}) as v`
    )
  )
  const hasNull = rows.some((row) => row.v === null)
  expect(proof.basis).not.toBe('')
  if (proof.nonNull) expect(hasNull).toBe(false)
  const verdict: Expected = proof.nonNull ? 'nn' : hasNull ? 'null!' : 'null'
  expect({ name, verdict }).toEqual({ name, verdict: expected })
  return proof
}

const rid = (n: string): string => `${SCHEMA}.${n}`

describe('CASE in a view', () => {
  const FROM = `from members m left join profiles p on p.user_id = m.id`

  it('is non-null when every branch is, a joined column included once its join matched', async () => {
    await checkView(
      `select m.id,
              case when p.id is not null then p.handle else 'none' end as a,
              case when p.id is null then 'none' else p.handle end as b,
              case when p.id is null then coalesce(m.nick, m.id::text) else p.handle end as c,
              case when p.id is null then 'none' when m.id > 0 then p.handle else 'b' end as d,
              case when p.id is not null and m.id > 0 then p.handle else m.email end as e,
              case when p.user_id = 1 then p.handle else m.email end as f
         ${FROM}`,
      { id: 'nn', a: 'nn', b: 'nn', c: 'nn', d: 'nn', e: 'nn', f: 'nn' }
    )
  })

  it('stays nullable without an ELSE or with a nullable branch', async () => {
    await checkView(
      `select case when p.id is not null then p.handle end as a,
              case when p.id is not null then p.bio else 'x' end as b,
              case when p.id is not null then p.handle else m.nick end as c,
              case when p.id is not null then m.nick else 'x' end as d
         ${FROM}`,
      { a: 'null!', b: 'null!', c: 'null!', d: 'null!' }
    )
  })

  it('stays nullable where the guard does not say the join matched', async () => {
    await checkView(
      `select case when p.id is null then p.handle else 'x' end as wrong_way,
              case when p.id is not null or m.id > 0 then p.handle else 'x' end as disjunction,
              case when not (p.id is null) then p.handle else 'x' end as negated,
              case when m.id > 0 then p.handle else 'x' end as unguarded
         ${FROM}`,
      {
        wrong_way: 'null!',
        disjunction: 'null!',
        negated: 'null',
        unguarded: 'null!',
      }
    )
  })

  it('takes a stored nullable column of the joined table as a guard: its value says the join matched', async () => {
    await checkView(
      `select case when p.bio is not null then p.handle else 'x' end as nullable_guard,
              case when p.bio is null then 'x' else p.handle end as inverted
         ${FROM}`,
      { nullable_guard: 'nn', inverted: 'nn' }
    )
  })

  it('stays nullable for a column of another join than the guard', async () => {
    await checkView(
      `select case when b.id is not null then p.handle else 'x' end as other_join
         from members m left join profiles p on p.user_id = m.id left join badges b on b.user_id = m.id`,
      { other_join: 'null!' }
    )
  })

  it('needs every outer join around a column to have matched', async () => {
    const nested = `from members m left join (profiles p left join badges b on b.profile_id = p.id) on p.user_id = m.id`
    await checkView(
      `select case when p.id is not null then b.label else 'x' end as outer_only,
              case when b.id is not null then b.label else 'x' end as all_matched,
              case when b.id is not null then p.handle else 'x' end as inner_only
         ${nested}`,
      { outer_only: 'null!', all_matched: 'nn', inner_only: 'nn' }
    )
  })

  it('keeps the guard of one use of a CTE from vouching for another use', async () => {
    const cte = `with c as (select p.* from members m left join profiles p on p.user_id = m.id)`
    await checkQuery(
      `${cte} select case when c1.id is not null then c1.handle else 'x' end as same_use,
                     case when c1.id is not null then c2.handle else 'x' end as other_use
                from c c1, c c2`,
      { same_use: 'nn', other_use: 'null!' }
    )
  })

  it('stays nullable under GROUPING SETS', async () => {
    await checkView(
      `select case when m.id is not null then 'x' else 'y' end as a from members m group by rollup (m.id)`,
      { a: 'null' }
    )
  })
})

describe('boolean expressions in a view', () => {
  it('are non-null for IS [NOT] NULL, IS [NOT] DISTINCT FROM and IS [NOT] TRUE / FALSE / UNKNOWN of any operand', async () => {
    await checkView(
      `select started_at is null as a, note is not null as b, flag is true as c, flag is not true as d,
              flag is false as e, flag is not false as f, flag is unknown as g, flag is not unknown as h,
              note is distinct from 'n' as i, started_at is not distinct from failed_at as j,
              (note is null) = (flag is null) as k
         from jobs`,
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
      }
    )
  })

  it('are non-null when a guard makes the operands that can be NULL non-null where they are read', async () => {
    await checkView(
      `select started_at is not null and (failed_at is null or failed_at < started_at) as no_failure_before_start,
              failed_at is null or started_at is null or failed_at < started_at as or_chain,
              not exists (select 1 from members m where m.id = j.id) and qty > 1 as with_exists,
              note is not null and note > 'a' and label > 'a' as and_chain
         from jobs j`,
      { no_failure_before_start: 'nn', or_chain: 'nn', with_exists: 'nn', and_chain: 'nn' }
    )
  })

  it('stay nullable where a comparison can read a NULL', async () => {
    await checkView(
      `select started_at is not null and failed_at < started_at as unguarded,
              failed_at is null or failed_at < started_at as nullable_right,
              (failed_at is null or failed_at < started_at) and started_at is not null as guard_comes_last,
              (started_at is not null or failed_at is not null) and failed_at < started_at as disjunction,
              flag and qty > 1 as nullable_operand,
              not flag as negated
         from jobs`,
      {
        unguarded: 'null!',
        nullable_right: 'null!',
        guard_comes_last: 'null',
        disjunction: 'null!',
        nullable_operand: 'null!',
        negated: 'null!',
      }
    )
  })

  it('stay nullable across aliases and through a cast that can return NULL', async () => {
    await checkView(
      `select m.nick is not null and p.bio < m.nick as other_alias,
              j.started_at is not null and j.started_at::time > '00:00'::time as null_cast
         from members m left join profiles p on p.user_id = m.id cross join jobs j`,
      { other_alias: 'null!', null_cast: 'null!' }
    )
  })

  it('stay nullable under GROUPING SETS', async () => {
    await checkView(`select started_at is null as a from jobs group by rollup (started_at)`, {
      a: 'null',
    })
  })
})

describe('count in a view', () => {
  it('is non-null, with or without rows, a filter or a grouping', async () => {
    await checkView(
      `select count(*) as a, count(note) as b, count(*) filter (where qty > 100) as c from jobs where qty > 100`,
      { a: 'nn', b: 'nn', c: 'nn' }
    )
    await checkView(`select label, count(*) as n from jobs group by label`, {
      label: 'nn',
      n: 'nn',
    })
  })

  it('is nullable where an outer join supplies it, a grouped subquery included', async () => {
    await checkView(
      `select s.n from members m left join (select user_id, count(*) as n from badges group by user_id) s on s.user_id = m.id`,
      { n: 'null!' }
    )
  })
})

describe('EXISTS in a view', () => {
  it('is non-null, alone or negated', async () => {
    await checkView(
      `select exists (select 1 from jobs where qty > 100) as a, not exists (select 1 from jobs) as b,
              exists (select 1 from badges b where b.user_id = m.id) as c
         from members m`,
      { a: 'nn', b: 'nn', c: 'nn' }
    )
  })

  it('does not make what it is compared with non-null', async () => {
    await checkView(`select exists (select 1 from jobs) and flag as a from jobs`, { a: 'null!' })
  })
})

describe('COALESCE in a view', () => {
  it('is non-null when an argument is, wherever it is', async () => {
    await checkView(
      `select coalesce(note, label) as a, coalesce(note, 'z') as b, coalesce(note, note, 'z') as c,
              coalesce(label, note) as d, coalesce(array_agg(note), '{}'::text[]) as e,
              coalesce(p.bio, p.handle, 'z') as f
         from jobs j left join profiles p on p.id = j.id group by j.id, p.bio, p.handle, j.note, j.label`,
      { a: 'nn', b: 'nn', c: 'nn', d: 'nn', e: 'nn', f: 'nn' }
    )
  })

  it('is nullable when every argument can be NULL', async () => {
    await checkView(
      `select coalesce(note, flag::text) as a, coalesce(p.bio, p.handle) as b, coalesce(m.nick, p.bio) as c
         from jobs j left join members m on m.id = j.id left join profiles p on p.id = j.id`,
      { a: 'null!', b: 'null!', c: 'null!' }
    )
  })
})

describe('the scalar result of a LANGUAGE sql function', () => {
  it('is non-null for a count, an EXISTS, a COALESCE, a boolean expression or a CASE that returns a row', async () => {
    const count = await checkRoutine(
      `create function f_count() returns bigint language sql as 'select count(*) from jobs where qty > 100'`,
      'f_count',
      'nn'
    )
    expect(count.basis).toBe(
      'count() never returns NULL; an ungrouped aggregate query returns exactly one row, even over no input'
    )
    const exists = await checkRoutine(
      `create function f_exists() returns boolean language sql as 'select exists (select 1 from jobs where qty > 100)'`,
      'f_exists',
      'nn'
    )
    expect(exists.basis).toBe(
      'EXISTS is true or false; a query without FROM or WHERE returns exactly one row'
    )
    await checkRoutine(
      `create function f_not_exists() returns boolean language sql as 'select not exists (select 1 from jobs)'`,
      'f_not_exists',
      'nn'
    )
    const coalesce = await checkRoutine(
      `create function f_coalesce(a integer) returns integer language sql as 'select coalesce(a, 0)'`,
      'f_coalesce',
      'nn',
      { args: 'null' }
    )
    expect(coalesce.basis).toMatch(/^COALESCE has a non-null argument; /)
    await checkRoutine(
      `create function f_empty_array() returns text[] language sql as $$select coalesce(array_agg(label), '{}'::text[]) from jobs where qty > 100$$`,
      'f_empty_array',
      'nn'
    )
    await checkRoutine(
      `create function f_distinct(a integer) returns boolean language sql as 'select a is distinct from 3'`,
      'f_distinct',
      'nn',
      { args: 'null' }
    )
    await checkRoutine(
      `create function f_case(n integer) returns text language sql as $$select case when n > 1 then 'a' else 'b' end$$`,
      'f_case',
      'nn',
      { args: 'null' }
    )
    await checkRoutine(
      `create function f_values() returns integer language sql as 'values (1), (2)'`,
      'f_values',
      'nn'
    )
    // each coercion to the declared type is one `castKeepsNonNull` proves
    await checkRoutine(
      `create function f_counted() returns integer language sql as 'select count(*) from jobs'`,
      'f_counted',
      'nn'
    )
    await checkRoutine(
      `create function f_strict_none() returns boolean strict language sql as 'select exists (select 1 from jobs)'`,
      'f_strict_none',
      'nn'
    )
  })

  it('is non-null per element for a set of scalars whose column is, and nullable otherwise', async () => {
    const set = await checkRoutine(
      `create function f_set() returns setof integer language sql as 'select qty from jobs where qty > 0'`,
      'f_set',
      'nn'
    )
    expect(set.basis).toMatch(/every element is the value of a returned row$/)
    await checkRoutine(
      `create function f_set_null() returns setof text language sql as 'select note from jobs'`,
      'f_set_null',
      'null!'
    )
  })

  it('stays nullable where the body can return no row', async () => {
    await checkRoutine(
      `create function f_grouped() returns bigint language sql as 'select count(*) from jobs group by label having count(*) > 100'`,
      'f_grouped',
      'null!'
    )
    await checkRoutine(
      `create function f_where() returns integer language sql as 'select qty from jobs where id = 1000'`,
      'f_where',
      'null!'
    )
    await checkRoutine(
      `create function f_no_row() returns integer language sql as 'select 1 where false'`,
      'f_no_row',
      'null!'
    )
    await checkRoutine(
      `create function f_limit() returns bigint language sql as 'select count(*) from jobs limit 0'`,
      'f_limit',
      'null!'
    )
    await checkRoutine(
      `create function f_having() returns bigint language sql as 'select count(*) from jobs having count(*) > 100'`,
      'f_having',
      'null!'
    )
    await checkRoutine(
      `create function f_srf() returns boolean language sql as 'select generate_series(1, 0) is null'`,
      'f_srf',
      'null!'
    )
    await checkRoutine(
      `create function f_window() returns bigint language sql as 'select count(*) over () from jobs where id = 1000'`,
      'f_window',
      'null!'
    )
    await checkRoutine(
      `create function f_union() returns boolean language sql as 'select exists (select 1) where false union all select true where false'`,
      'f_union',
      'null!'
    )
  })

  it('stays nullable where the value can be NULL', async () => {
    await checkRoutine(
      `create function f_case_no_else() returns text language sql as $$select case when exists (select 1 from jobs) then 'a' end$$`,
      'f_case_no_else',
      'null'
    )
    await checkRoutine(
      `create function f_case_nullable() returns text language sql as $$select case when exists (select 1 from jobs) then (select max(note) from jobs where id = 1000) else 'x' end$$`,
      'f_case_nullable',
      'null!'
    )
    await checkRoutine(
      `create function f_coalesce_nullable() returns text language sql as 'select coalesce(null::text, (select note from jobs where id = 1000))'`,
      'f_coalesce_nullable',
      'null!'
    )
    await checkRoutine(
      `create function f_bool_nullable() returns boolean language sql as 'select exists (select 1 from jobs) and (select flag from jobs where id = 1000)'`,
      'f_bool_nullable',
      'null!'
    )
    await checkRoutine(
      `create function f_agg() returns integer language sql as 'select max(qty) from jobs where qty > 100'`,
      'f_agg',
      'null!'
    )
  })

  it('stays nullable for a STRICT function with an argument, which a NULL argument short-circuits', async () => {
    const proof = await checkRoutine(
      `create function f_strict(a integer) returns bigint strict language sql as 'select count(*) from jobs'`,
      'f_strict',
      'null!',
      { args: 'null' }
    )
    expect(proof.basis).toMatch(/^STRICT function/)
  })

  it('stays nullable for a language other than SQL, a row type, a void result and several columns', async () => {
    const plpgsql = await checkRoutine(
      `create function f_plpgsql() returns integer language plpgsql as 'begin return 1; end'`,
      'f_plpgsql',
      'null'
    )
    expect(plpgsql.basis).toBe('language plpgsql is not traced')
    const base = await routine(
      `create function f_base() returns integer language sql as 'select 1'`,
      'f_base'
    )
    const prove = (overload: Partial<RoutineOverload>): Promise<ProofResult> => {
      const varied = { ...base, ...overload }
      return tracer.proveRoutineResultNonNull(
        varied,
        routineOutput(varied, UNDESCRIBED_TYPES),
        catalog
      )
    }
    expect((await prove({})).nonNull).toBe(true)
    expect(
      (await prove({ returns: { kind: 'composite', setof: false, type: rid('members') } })).nonNull
    ).toBe(false)
    expect((await prove({ returns: { kind: 'scalar', setof: false, type: 'void' } })).nonNull).toBe(
      false
    )
    expect(
      (
        await prove({
          outColumns: [
            { name: 'a', type: 'integer' },
            { name: 'b', type: 'integer' },
          ],
        })
      ).nonNull
    ).toBe(false)
    expect((await prove({ source: null })).nonNull).toBe(false)
    expect((await prove({ source: 'select 1; select 2' })).nonNull).toBe(false)
    expect((await prove({ source: 'not sql at all' })).nonNull).toBe(false)
  })

  it('stays nullable when a function named count of the search path may be called instead of the builtin aggregate', async () => {
    const overloaded: TraceCatalog = {
      ...catalog,
      aggregateOverloads: {
        unknownSchema: false,
        candidates: ['integer'],
        implicitCasts: [],
        domains: [],
      },
    }
    const proof = await checkRoutine(
      `create function f_count_qty() returns bigint language sql as 'select count(qty) from jobs'`,
      'f_count_qty',
      'null',
      { catalog: overloaded }
    )
    expect(proof.basis).toMatch(/function named count/)
    // `count(*)` takes no argument: no function can replace it
    await checkRoutine(
      `create function f_count_star() returns bigint language sql as 'select count(*) from jobs'`,
      'f_count_star',
      'nn',
      { catalog: overloaded }
    )
  })

  it('stays nullable when a user operator may stand in for a comparison of the body', async () => {
    const shadowed: TraceCatalog = {
      ...catalog,
      userDefinitions: {
        unknownSchema: false,
        operators: ['<'],
        functions: [],
        types: [],
        catalogTypes: [],
      },
    }
    await checkRoutine(
      `create function f_lt(a integer) returns boolean language sql as 'select exists (select 1) and (1 < 2)'`,
      'f_lt',
      'null',
      { catalog: shadowed, args: 'null' }
    )
  })
})
