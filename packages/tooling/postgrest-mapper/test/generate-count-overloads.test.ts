import { Client } from 'pg'
import type { AcquiredSchema } from '../src'
import { acquireFromStack, stackDbUrl } from './support/acquired'
import { generateText } from './support/declarations'

/**
 * `count(x)` in a function body is the builtin aggregate (bigint, never NULL) unless a function or aggregate named
 * `count` of the body's search path takes the operand: PostgreSQL prefers it, and it may return NULL. The fixtures are
 * in the type-inference migration of postgrest-js: `arr_a.count(public.cast_mood)` returns a NULL text, and
 * `count_mood_shadowed` runs along `arr_a, public` (`count_mood_plain` along `public`) over `cast_cases.mood`.
 */
describe('count in a function body, through the generator', () => {
  let acquired: AcquiredSchema
  beforeAll(async () => {
    acquired = await acquireFromStack()
  }, 120_000)

  /** The schema with one function's body and search path replaced in the catalog */
  function withBody(name: string, source: string, searchPath: string): AcquiredSchema {
    return {
      ...acquired,
      supplementary: {
        ...acquired.supplementary,
        functions: acquired.supplementary.functions.map((f) =>
          f.name === name ? { ...f, source, searchPath } : f
        ),
      },
    }
  }

  async function rowOf(name: string, schema: AcquiredSchema = acquired): Promise<string> {
    const text = await generateText(schema, `supabase.rpc('${name}')`)
    const row = new RegExp(`f\\|public\\|${name}\\|\\*'[\\s\\S]*?row: (.*)\\n`).exec(text)?.[1]
    expect(row).toBeDefined()
    return row!
  }

  test('is the builtin, never NULL, when the path has no function named count', async () => {
    expect(await rowOf('count_mood_plain')).toBe('PgrstObject<{ n: number }>')
  }, 180_000)

  test('may be a function of the path that takes the operand, which can return NULL', async () => {
    // arr_a is outside the schemas the catalog lists: the call stays nullable and the type it has is not claimed
    expect(await rowOf('count_mood_shadowed')).toBe('PgrstObject<{ n: string | null }>')
  }, 180_000)

  test('count(*) is the builtin even along a schema the catalog does not list', async () => {
    // count(*) takes no argument: no function of the path can be preferred to the aggregate
    const schema = withBody(
      'count_mood_plain',
      'SELECT count(*) FROM public.cast_cases',
      'arr_a, public'
    )
    expect(await rowOf('count_mood_plain', schema)).toBe('PgrstObject<{ n: number }>')
  }, 180_000)
})

/**
 * A column of a domain chain is an operand of the type under the chain, however long the chain is: the function the
 * tracer has to see is the one PostgreSQL calls. The tracer follows the chain in `tracer-count-overloads.test.ts`; this
 * is what PostgreSQL does with a chain of nine links, in a transaction that is rolled back.
 */
describe('count of a column of a domain chain, against PostgreSQL', () => {
  test('calls a user count(text) of the path for a column nine links over text', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      await client.query('begin')
      const links = Array.from({ length: 9 }, (_, i) => i + 1)
      await client.query(`
        create schema s_count_chain;
        ${links.map((n) => `create domain s_count_chain.d${n} as ${n === 1 ? 'text' : `s_count_chain.d${n - 1}`};`).join('\n')}
        create table s_count_chain.t (v s_count_chain.d9 not null);
        insert into s_count_chain.t values ('a');
        set local search_path = s_count_chain, pg_catalog;
      `)
      const count = async (): Promise<unknown> =>
        (await client.query<{ n: unknown }>('select count(v) as n from t')).rows[0]!.n
      // the control: with no function named count in the schema, the builtin counts the row
      expect(await count()).toBe('1')
      await client.query(
        `create function s_count_chain.count(text) returns bigint language sql immutable as 'select null::bigint'`
      )
      // the schema's function takes the operand, whatever the chain: it is called, and it returns NULL
      expect(await count()).toBeNull()
    } finally {
      await client.query('rollback')
      await client.end()
    }
  }, 60_000)
})
