import { Client } from 'pg'
import {
  buildFunctionTraceInputs,
  buildTraceCatalog,
  buildViewTraceInput,
  createTracer,
  querySupplementary,
  type Supplementary,
  type TraceCatalog,
  type TraceInput,
  type Tracer,
} from '../src'
import { relationKey } from '../src/keys'
import {
  anyOfEnforcements,
  createWriteTargets,
  unenforcedCatalog,
  writeEnforcement,
} from '../src/schema'
import { stackDbUrl } from './support/acquired'

/**
 * Where the tracer's proofs meet what the catalog and the writes of a database can change, each run twice like
 * `tracer-non-null-rules.test.ts` does: the tracer reads a view or a function body, and the same query runs on the
 * test stack's Postgres, which holds the objects in a transaction that is rolled back at the end.
 *
 * - `nn`: the tracer proves the column non-null, and no row the query returns holds a NULL there.
 * - `null!`: the tracer leaves it nullable, and a returned row really holds a NULL.
 * - `null`: the tracer leaves it nullable though no returned row has a NULL here.
 */
type Expected = 'nn' | 'null!' | 'null'

const SETUP = `
create schema soundness;
create type soundness.mood as enum ('happy', 'sad');
create table soundness.items (
  id int primary key,
  note text,
  label varchar not null default 'a',
  other varchar not null default 'a',
  state soundness.mood not null default 'happy'
);
insert into soundness.items values
  (1, 'n1', 'a', 'a', 'happy'),
  (2, null, 'a', 'b', 'sad'),
  (3, 'n3', 'b', 'b', 'happy');

-- F1: a view that takes writes, with and without a CHECK OPTION, and one whose writes a trigger takes
create view soundness.noted as select id, note from soundness.items where note is not null;
create view soundness.noted_local as select id, note from soundness.items where note is not null
  with local check option;
create view soundness.noted_cascaded as select id, note from soundness.items where note is not null
  with cascaded check option;
create view soundness.noted_over_local as select id, note from soundness.noted_local;
create view soundness.noted_join as
  select i.id, i.note from soundness.items i join soundness.items j on j.id = i.id where i.note is not null;
create view soundness.noted_trigger as
  select i.id, i.note from soundness.items i join soundness.items j on j.id = i.id where i.note is not null;
create function soundness.noted_trigger_insert() returns trigger language plpgsql as $$
begin
  insert into soundness.items (id, note, label, other, state) values (new.id, new.note, 'a', 'a', 'happy');
  return new;
end $$;
create trigger noted_trigger_insert instead of insert on soundness.noted_trigger
  for each row execute function soundness.noted_trigger_insert();
-- a CHECK OPTION guards only the automatic write path: an INSTEAD OF trigger or an INSTEAD rule takes the write first
create view soundness.noted_local_trigger as select id, note from soundness.items where note is not null
  with local check option;
create function soundness.noted_local_trigger_insert() returns trigger language plpgsql as $$
begin
  insert into soundness.items (id, note, label, other, state) values (new.id, new.note, 'a', 'a', 'happy');
  return new;
end $$;
create trigger noted_local_trigger_insert instead of insert on soundness.noted_local_trigger
  for each row execute function soundness.noted_local_trigger_insert();
create view soundness.noted_local_rule as select id, note from soundness.items where note is not null
  with local check option;
create rule noted_local_rule_insert as on insert to soundness.noted_local_rule do instead
  insert into soundness.items (id, note, label, other, state) values (new.id, new.note, 'a', 'a', 'happy')
  returning id, note;
-- a write through a view over a view is rewritten to the inner view: an INSTEAD rule there rewrites it again, and every
-- check option of the query is ignored, the outer one included (also through a view without one in between). An INSTEAD
-- OF trigger runs first, then the tuple it returns is checked against the options of the views above it.
create view soundness.noted_over_rule as select id, note from soundness.noted_local_rule
  where note is not null with local check option;
create view soundness.noted_rule_mid as select id, note from soundness.noted_local_rule;
create view soundness.noted_over_rule_mid as select id, note from soundness.noted_rule_mid
  where note is not null with local check option;
create view soundness.noted_over_trigger as select id, note from soundness.noted_local_trigger
  where note is not null with local check option;
create function soundness.noted_rows() returns table (id int, note text) language sql
  as 'select id, note from soundness.items where note is not null';

-- the options along the chain of a write: a CASCADED option enforces every view below it whatever those have, a LOCAL
-- one only its own view, and what takes the write (a rule, a trigger) ends what an option above reaches
create view soundness.chain_cascaded as select id, note from soundness.noted where id > 0
  with cascaded check option;
create view soundness.chain_local_over_cascaded as select id, note from soundness.chain_cascaded where id < 1000
  with local check option;
create view soundness.chain_local as select id, note from soundness.noted where id > 0
  with local check option;
create view soundness.chain_local_over_local as select id, note from soundness.chain_local where id < 1000
  with local check option;
create view soundness.chain_cascaded_over_rule as select id, note from soundness.noted_local_rule where id > 0
  with cascaded check option;
create view soundness.chain_cascaded_over_trigger as select id, note from soundness.noted_local_trigger where id > 0
  with cascaded check option;

-- F7: an operator of the schema that wins over the builtin one for two varchar operands
create function soundness.varchar_equal(varchar, varchar) returns boolean language sql immutable
  as 'select null::boolean';
create operator soundness.= (leftarg = varchar, rightarg = varchar, function = soundness.varchar_equal);
create function soundness.matching_codes() returns table (same boolean) language sql
  set search_path = soundness as 'select label = other as same from soundness.items';

-- F8: a user cast to boolean may return NULL for a value that is not
create function soundness.mood_to_bool(soundness.mood) returns boolean language sql immutable
  as 'select null::boolean';
create cast (soundness.mood as boolean) with function soundness.mood_to_bool(soundness.mood) as assignment;
create function soundness.decisions() returns table (conjunction boolean, negation boolean) language sql
  as 'select state and true as conjunction, not state as negation from soundness.items';

-- F6: a function cast from a type the tracer cannot read (the catalog spells it xid8, which is not one of its built-in
-- names) to a user type. It is called for NULL and returns a value for it
create function soundness.xid8_to_mood(xid8) returns soundness.mood language sql immutable
  as 'select ''happy''::soundness.mood';
create cast (xid8 as soundness.mood) with function soundness.xid8_to_mood(xid8) as assignment;
create function soundness.xid8_moods() returns table (m soundness.mood) language sql
  as 'select (null::pg_catalog.xid8)::soundness.mood';

-- F9: an aggregate of the schema that wins over the builtin array_agg for an int operand
create function soundness.ids_step(int[], int) returns int[] language sql immutable as 'select null::int[]';
create aggregate soundness.array_agg(int) (sfunc = soundness.ids_step, stype = int[]);
create function soundness.grouped_ids() returns table (label varchar, ids int[]) language sql
  set search_path = soundness as 'select label, array_agg(id) as ids from soundness.items group by label';

-- F12: an implicit cast function of a user that returns NULL for a value that is not, kept in the raw body of a CASE and
-- of a COALESCE (the body of a view spells such a conversion out, a function's does not)
create type soundness.shade as enum ('light', 'dark');
create function soundness.shade_to_mood(soundness.shade) returns soundness.mood language sql immutable
  as $$ select case $1 when 'light' then 'happy'::soundness.mood end $$;
create cast (soundness.shade as soundness.mood) with function soundness.shade_to_mood(soundness.shade) as implicit;
create function soundness.case_implicit(boolean) returns table (m soundness.mood) language sql
  as $$ select case when $1 then 'dark'::soundness.shade else 'happy'::soundness.mood end $$;
create function soundness.coalesce_implicit(soundness.mood) returns table (m soundness.mood) language sql
  as $$ select coalesce($1, 'dark'::soundness.shade) $$;
create function soundness.case_same(boolean) returns table (m soundness.mood) language sql
  as $$ select case when $1 then 'sad'::soundness.mood else 'happy'::soundness.mood end $$;
create function soundness.coalesce_same(soundness.mood) returns table (m soundness.mood) language sql
  as $$ select coalesce($1, 'sad'::soundness.mood) $$;

-- F7 (c30): string_agg over an argument that an implicit cast function of a user converts to text, and returns NULL for
create type soundness.flag as enum ('yes', 'no');
create function soundness.flag_text(soundness.flag) returns text language sql immutable
  as $$ select case when pg_catalog.enum_eq($1, 'yes'::soundness.flag) then 'y' end $$;
create cast (soundness.flag as text) with function soundness.flag_text(soundness.flag) as implicit;
create function soundness.flag_agg() returns table (g int, v text) language sql
  as $$ select g, pg_catalog.string_agg(v, ',') from (values (1, 'no'::soundness.flag)) x(g, v) group by g $$;
create function soundness.text_agg() returns table (g int, v text) language sql
  as $$ select g, pg_catalog.string_agg(v, ',') from (values (1, 'a'::text)) x(g, v) group by g $$;

-- A1 (c30a): an operator of a user and a function in attribute notation are functions, and may return a set. A subquery
-- sorted by an empty set has no row, so its only row is NULL
create schema soundness_ops;
create function soundness_ops.no_ints(int, int) returns setof boolean language sql
  as $$ select true where false $$;
create function soundness_ops.no_texts(text, text) returns setof boolean language sql
  as $$ select true where false $$;
create operator soundness_ops.## (leftarg = int, rightarg = int, function = soundness_ops.no_ints);
create operator soundness_ops.~~ (leftarg = text, rightarg = text, function = soundness_ops.no_texts);
create operator soundness_ops.~~* (leftarg = text, rightarg = text, function = soundness_ops.no_texts);
create function soundness.no_labels(soundness.items) returns setof text language sql
  as $$ select 'x'::text where false $$;
create function soundness.sorted_by_operator() returns table (v text) language sql
  set search_path = soundness_ops, pg_catalog
  as $$ select (select exists (select 1) order by 1 ## 0)::text $$;
create function soundness.sorted_by_like() returns table (v text) language sql
  set search_path = soundness_ops, pg_catalog
  as $$ select (select exists (select 1) order by 'a'::text like 'b'::text)::text $$;
create function soundness.sorted_by_ilike() returns table (v text) language sql
  set search_path = soundness_ops, pg_catalog
  as $$ select (select exists (select 1) order by 'a'::text ilike 'b'::text)::text $$;
create function soundness.sorted_by_attribute() returns table (v text) language sql
  set search_path = soundness_ops, soundness, pg_catalog
  as $$ select (select exists (select 1) order by i.no_labels)::text from soundness.items i $$;
create function soundness.sorted_by_attribute_of_expression() returns table (v text) language sql
  set search_path = soundness_ops, soundness, pg_catalog
  as $$ select (select exists (select 1) order by (i).no_labels)::text from soundness.items i $$;
-- the controls: the builtin operators of the same kinds, and a column of the enclosing query
create function soundness.sorted_by_builtins() returns table (v text) language sql
  set search_path = pg_catalog
  as $$ select (select exists (select 1)
    order by 1 + 0, 'a'::text like 'b'::text, 'a'::text ilike 'b'::text, 1 between 0 and 2, 1 in (2))::text $$;
create function soundness.sorted_by_column() returns table (v text) language sql
  set search_path = pg_catalog
  as $$ select (select exists (select 1) order by i.id)::text from soundness.items i $$;
`

let client: Client
let tracer: Tracer
let supplementary: Supplementary
let catalog: TraceCatalog

beforeAll(async () => {
  tracer = await createTracer()
  client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  await client.query('begin')
  await client.query(SETUP)
  // the catalog is read the way an acquisition reads it: with an empty search_path
  await client.query(`set local search_path = ''`)
  supplementary = await querySupplementary(
    { query: async (sql, params) => (await client.query(sql, params)).rows },
    ['soundness', 'soundness_ops'],
    []
  )
  await client.query(`set local search_path = soundness, public`)
  catalog = buildTraceCatalog(supplementary, { searchPath: ['soundness'] })
}, 60_000)
afterAll(async () => {
  await client?.query('rollback')
  await client?.end()
})

function viewInput(name: string): TraceInput {
  const relation = supplementary.relations.find((r) => r.name === name)!
  return buildViewTraceInput({ ...relation, viewDefinition: relation.viewDefinition! }, catalog)
}

/** The view traced as the row a write through it answers with: the views of its chain that the write does not enforce are unenforced */
async function responseInput(name: string): Promise<TraceInput> {
  const relation = supplementary.relations.find((r) => r.name === name)!
  const byKey = new Map(
    [...supplementary.relations, ...supplementary.referencedRelations].map((r) => [
      relationKey(r.schema, r.name),
      r,
    ])
  )
  const targetOf = await createWriteTargets()
  const { unenforced } = anyOfEnforcements([
    await writeEnforcement(relation, byKey, targetOf, 'insert'),
    await writeEnforcement(relation, byKey, targetOf, 'update'),
  ])
  return buildViewTraceInput(
    { ...relation, viewDefinition: relation.viewDefinition! },
    unenforcedCatalog(catalog, unenforced),
    unenforced.has(relationKey(relation.schema, relation.name))
  )
}

function functionInput(name: string): TraceInput {
  const found = buildFunctionTraceInputs(supplementary, {
    searchPath: [],
    exposedSchemas: ['soundness', 'soundness_ops'],
  }).find((f) => f.name === name)
  return found!.input
}

/** What the tracer says about each column of `input`, and what a query that returns its rows holds there */
async function verdicts(input: TraceInput, run: string): Promise<Record<string, Expected>> {
  const traced = await tracer.trace(input)
  expect(traced.error).toBeUndefined()
  const executed = await client.query({ text: run, rowMode: 'array' })
  return Object.fromEntries(
    input.columns.map((name, i): [string, Expected] => {
      const column = traced.columns[i]!
      expect(column.reason !== undefined).toBe(column.nullable)
      if (!column.nullable) {
        expect(executed.rows.map((row) => row[i])).not.toContain(null)
        return [name, 'nn']
      }
      return [name, executed.rows.some((row) => row[i] === null) ? 'null!' : 'null']
    })
  )
}

/** with_check_option_violation: the outer CHECK OPTION refused the row, not some other error */
const CHECK_OPTION_VIOLATION = 'rejected:44000'

/** The rows a statement returns, or `rejected:<SQLSTATE>` when the database refuses it (undone, the transaction goes on) */
async function attempt(statement: string): Promise<unknown[][] | `rejected:${string}`> {
  await client.query('savepoint attempt')
  try {
    const result = await client.query({ text: statement, rowMode: 'array' })
    await client.query('release savepoint attempt')
    return result.rows
  } catch (error) {
    await client.query('rollback to savepoint attempt')
    return `rejected:${(error as { code?: string }).code}`
  }
}

describe('a predicate of a view that takes writes (F1)', () => {
  it('does not prove a column of a view without a CHECK OPTION: a write returns rows the predicate rejects', async () => {
    expect(
      await attempt(`insert into soundness.noted (id, note) values (101, null) returning note`)
    ).toEqual([[null]])
    expect(
      await attempt(`update soundness.noted set note = null where id = 1 returning note`)
    ).toEqual([[null]])
    expect(
      await verdicts(await responseInput('noted'), 'select id, note from soundness.noted')
    ).toEqual({
      id: 'nn',
      note: 'null',
    })
    // the same view read: the predicate holds of every row a SELECT returns
    expect(await verdicts(viewInput('noted'), 'select id, note from soundness.noted')).toEqual({
      id: 'nn',
      note: 'nn',
    })
  })

  it('does not prove a column of a view whose writes a trigger takes', async () => {
    expect(
      await attempt(
        `insert into soundness.noted_trigger (id, note) values (102, null) returning note`
      )
    ).toEqual([[null]])
    expect(
      await verdicts(
        await responseInput('noted_trigger'),
        'select id, note from soundness.noted_trigger'
      )
    ).toEqual({ id: 'nn', note: 'null' })
  })

  it('does not prove a column of a view with a CHECK OPTION whose writes a trigger or a rule takes', async () => {
    expect(
      await attempt(
        `insert into soundness.noted_local_trigger (id, note) values (106, null) returning note`
      )
    ).toEqual([[null]])
    expect(
      await attempt(
        `insert into soundness.noted_local_rule (id, note) values (107, null) returning note`
      )
    ).toEqual([[null]])
    for (const view of ['noted_local_trigger', 'noted_local_rule']) {
      expect(
        await verdicts(await responseInput(view), `select id, note from soundness.${view}`)
      ).toEqual({
        id: 'nn',
        note: 'null',
      })
    }
  })

  it('does not prove a column of a view with a CHECK OPTION over a view whose writes a rule takes', async () => {
    for (const [view, id] of [
      ['noted_over_rule', 108],
      ['noted_over_rule_mid', 109],
    ] as const) {
      expect(
        await attempt(
          `insert into soundness.${view} (id, note) values (${id}, null) returning note`
        )
      ).toEqual([[null]])
      expect(
        await verdicts(await responseInput(view), `select id, note from soundness.${view}`)
      ).toEqual({
        id: 'nn',
        note: 'null',
      })
    }
  })

  it('proves it for a view with a CHECK OPTION over a view whose writes a trigger takes: the option rejects the write', async () => {
    expect(
      await attempt(
        `insert into soundness.noted_over_trigger (id, note) values (110, null) returning note`
      )
    ).toBe(CHECK_OPTION_VIOLATION)
    expect(
      await verdicts(
        await responseInput('noted_over_trigger'),
        'select id, note from soundness.noted_over_trigger'
      )
    ).toEqual({ id: 'nn', note: 'nn' })
  })

  it('proves it under WITH LOCAL or CASCADED CHECK OPTION, which rejects the write instead', async () => {
    for (const view of ['noted_local', 'noted_cascaded']) {
      expect(
        await attempt(`insert into soundness.${view} (id, note) values (103, null) returning note`)
      ).toBe(CHECK_OPTION_VIOLATION)
      expect(
        await verdicts(await responseInput(view), `select id, note from soundness.${view}`)
      ).toEqual({
        id: 'nn',
        note: 'nn',
      })
    }
  })

  it('keeps the proof of a view with a CHECK OPTION where a view over it takes the write', async () => {
    expect(
      await attempt(
        `insert into soundness.noted_over_local (id, note) values (104, null) returning note`
      )
    ).toBe(CHECK_OPTION_VIOLATION)
    expect(
      await verdicts(
        await responseInput('noted_over_local'),
        'select id, note from soundness.noted_over_local'
      )
    ).toEqual({ id: 'nn', note: 'nn' })
  })

  it('proves it under a CASCADED option below a LOCAL one: the middle option enforces the view under it', async () => {
    expect(
      await attempt(
        `insert into soundness.chain_local_over_cascaded (id, note) values (201, null) returning note`
      )
    ).toBe(CHECK_OPTION_VIOLATION)
    expect(
      await verdicts(
        await responseInput('chain_local_over_cascaded'),
        'select id, note from soundness.chain_local_over_cascaded'
      )
    ).toEqual({ id: 'nn', note: 'nn' })
  })

  it('does not prove it under LOCAL options over a view without one: no option reaches its predicate', async () => {
    expect(
      await attempt(
        `insert into soundness.chain_local_over_local (id, note) values (202, null) returning note`
      )
    ).toEqual([[null]])
    expect(
      await verdicts(
        await responseInput('chain_local_over_local'),
        'select id, note from soundness.chain_local_over_local'
      )
    ).toEqual({ id: 'nn', note: 'null' })
  })

  it('does not prove it under a CASCADED option over a view an INSTEAD rule takes the write of', async () => {
    expect(
      await attempt(
        `insert into soundness.chain_cascaded_over_rule (id, note) values (203, null) returning note`
      )
    ).toEqual([[null]])
    expect(
      await verdicts(
        await responseInput('chain_cascaded_over_rule'),
        'select id, note from soundness.chain_cascaded_over_rule'
      )
    ).toEqual({ id: 'nn', note: 'null' })
  })

  it('does not prove it under a CASCADED option over a view an INSTEAD OF trigger takes the write of', async () => {
    expect(
      await attempt(
        `insert into soundness.chain_cascaded_over_trigger (id, note) values (204, null) returning note`
      )
    ).toEqual([[null]])
    expect(
      await verdicts(
        await responseInput('chain_cascaded_over_trigger'),
        'select id, note from soundness.chain_cascaded_over_trigger'
      )
    ).toEqual({ id: 'nn', note: 'null' })
  })

  it('keeps the proof of a view that takes no write, and of a function body', async () => {
    expect(await attempt(`insert into soundness.noted_join (id, note) values (105, null)`)).toBe(
      'rejected:55000'
    )
    expect(
      await verdicts(viewInput('noted_join'), 'select id, note from soundness.noted_join')
    ).toEqual({
      id: 'nn',
      note: 'nn',
    })
    expect(
      await verdicts(functionInput('noted_rows'), 'select * from soundness.noted_rows()')
    ).toEqual({
      id: 'nn',
      note: 'nn',
    })
  })
})

describe('GROUPING SETS is a boundary: a grouping column replaced by NULL is no proof and no refusal (F5)', () => {
  const from = 'from soundness.items'
  const columns = ['a', 'b', 'c', 'd', 'e', 'f']

  it('leaves every column nullable, whatever it is, and counts and constants too', async () => {
    const sql = `select case when id > 1 then 'x' else 'y' end as a, id + 1 as b, id::bigint as c,
      coalesce(note, '-') as d, 2026 as e, count(*) as f ${from}
      group by rollup (1, 2, 3, 4)`
    expect(await verdicts({ sql, columns, catalog }, sql)).toEqual({
      a: 'null!',
      b: 'null!',
      c: 'null!',
      d: 'null!',
      e: 'null',
      f: 'null',
    })
  })
})

describe('a user definition that wins over a builtin in a function body (F7, F8, F9)', () => {
  it('declines an operator of the schema that takes the operands the builtin one would (F7)', async () => {
    expect(
      await verdicts(functionInput('matching_codes'), 'select * from soundness.matching_codes()')
    ).toEqual({ same: 'null!' })
  })

  it('declines an aggregate of the schema that takes the operand the builtin one would (F9)', async () => {
    expect(
      await verdicts(functionInput('grouped_ids'), 'select * from soundness.grouped_ids()')
    ).toEqual({ label: 'nn', ids: 'null!' })
  })

  it('does not prove AND, OR and NOT over an operand that is not a boolean (F8)', async () => {
    expect(
      await verdicts(functionInput('decisions'), 'select * from soundness.decisions()')
    ).toEqual({ conjunction: 'null!', negation: 'null!' })
  })
})

describe('a cast of a type the tracer cannot read (F6)', () => {
  it('may be a cast function called for NULL: the NULL of a query is none the result has', async () => {
    const traced = await tracer.trace(functionInput('xid8_moods'))
    expect(traced.error).toBeUndefined()
    // the cast is listed with an endpoint of no known type, which stands for the type the SQL spells `pg_catalog.xid8`
    expect(catalog.casts).toContainEqual({
      source: 'xid8',
      target: 'soundness.mood',
      method: 'f',
    })
    // the value of NULL is `happy`: the column is nullable (the tracer cannot follow the cast), without the NULL the
    // query makes, which a declaration that says it is never NULL is no contradiction of
    expect(traced.columns[0]).toMatchObject({ nullable: true })
    expect(traced.columns[0]!.queryNull).toBeUndefined()
    expect(
      (await client.query({ text: 'select * from soundness.xid8_moods()', rowMode: 'array' })).rows
    ).toEqual([['happy']])
  })
})

describe('an implicit cast function of a user in the raw body of a CASE and a COALESCE (F12)', () => {
  /**
   * The verdict of the expression itself: a function's output is coerced to its declared type afterwards, which proves a
   * column nullable whenever the type of the value is not known, and so hides what the expression made of its inputs.
   */
  const expression = (name: string): TraceInput => ({
    ...functionInput(name),
    body: undefined,
  })

  it('reads a branch through the conversion to the type of the CASE: the cast function may return NULL', async () => {
    expect(
      await verdicts(expression('case_implicit'), 'select * from soundness.case_implicit(true)')
    ).toEqual({ m: 'null!' })
  })

  it('reads an argument through the conversion to the type of the COALESCE: the cast function may return NULL', async () => {
    expect(
      await verdicts(
        expression('coalesce_implicit'),
        'select * from soundness.coalesce_implicit(null)'
      )
    ).toEqual({ m: 'null!' })
  })

  it('proves the same expression over values of one type', async () => {
    expect(
      await verdicts(expression('case_same'), 'select * from soundness.case_same(true)')
    ).toEqual({ m: 'nn' })
    expect(
      await verdicts(expression('coalesce_same'), 'select * from soundness.coalesce_same(null)')
    ).toEqual({ m: 'nn' })
  })
})

describe('an aggregate that skips NULL inputs over an argument a cast function of a user converts (c30a: F7)', () => {
  // the output type is left out: the coercion to the declared type makes any value of an unknown type nullable, and so
  // hides the verdict of the expression, which a change to the argument check alone would flip
  const expression = (name: string): TraceInput => ({
    ...functionInput(name),
    body: undefined,
  })

  it('leaves `string_agg` of the converted argument nullable: the cast makes NULL of `no`, and the group has no input', async () => {
    expect(await verdicts(expression('flag_agg'), 'select * from soundness.flag_agg()')).toEqual({
      g: 'nn',
      v: 'null!',
    })
  })

  it('proves it over an argument that is text: nothing is converted', async () => {
    expect(await verdicts(expression('text_agg'), 'select * from soundness.text_agg()')).toEqual({
      g: 'nn',
      v: 'nn',
    })
  })
})

describe('a sort that may be by a set an operator or a name in attribute notation returns (c30a: A1)', () => {
  const sorted = async (name: string) =>
    verdicts(functionInput(name), `select * from soundness.${name}()`)

  it.each([
    'sorted_by_operator',
    'sorted_by_like',
    'sorted_by_ilike',
    'sorted_by_attribute',
    'sorted_by_attribute_of_expression',
  ])(
    'does not prove the EXISTS of a subquery whose sort calls a function of a user: %s',
    async (name) => {
      expect(await sorted(name)).toEqual({ v: 'null!' })
    }
  )

  it('proves it for the builtin operators of those kinds and for a column of the enclosing query', async () => {
    expect(await sorted('sorted_by_builtins')).toEqual({ v: 'nn' })
    expect(await sorted('sorted_by_column')).toEqual({ v: 'nn' })
  })
})
