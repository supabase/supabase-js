import {
  connectPg,
  printPrivateTypes,
  querySupplementary,
  routineOverloads,
  routineSignature,
  type DbConnection,
} from '../src'
import { stackDbUrl } from './support/acquired'

/**
 * Integration test against the running postgrest-js test stack (`nx test:infra postgrest-js`). The schema, the types
 * and the functions are created inside a transaction that is always rolled back: nothing is committed to the shared
 * database. The catalog is read like an acquisition reads it.
 */

describe('supplementary catalog: routines and the types of unexposed schemas', () => {
  let db: DbConnection

  beforeAll(async () => {
    db = await connectPg(await stackDbUrl())
  }, 120_000)

  afterAll(() => db.close())

  async function inScratch<T>(ddl: string, read: () => Promise<T>): Promise<T> {
    await db.query('BEGIN')
    try {
      await db.query("SET LOCAL search_path = ''")
      await db.query(ddl)
      return await read()
    } finally {
      await db.query('ROLLBACK')
    }
  }

  test('an enum, a domain and an array of them in a schema that is not exposed are listed, the schema is not', async () => {
    const ddl = `
      create schema b7_private;
      create type b7_private.action as enum ('insert', 'delete');
      create domain b7_private.event as b7_private.action;
      create domain b7_private.actions as b7_private.action[];
      create function public.b7_record(v b7_private.action[]) returns b7_private.event
        language sql as $$ select 'insert'::b7_private.action $$;
      create function public.b7_record_many(v b7_private.actions) returns int
        language sql as $$ select 1 $$;
      create type b7_private.unrelated as enum ('nobody', 'names', 'me');`
    const supplementary = await inScratch(ddl, () => querySupplementary(db, ['public'], ['public']))

    // (the shared database may hold other unexposed enums that its own relations name)
    expect(supplementary.referencedEnums.filter((e) => e.schema === 'b7_private')).toEqual([
      { schema: 'b7_private', name: 'action', labels: ['insert', 'delete'] },
    ])
    const referenced = supplementary.referencedTypes.filter((t) => t.schema === 'b7_private')
    expect(referenced).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'actions', kind: 'd', base: 'b7_private.action[]' }),
        expect.objectContaining({ name: 'event', kind: 'd', base: 'b7_private.action' }),
        expect.objectContaining({ name: '_action', element: 'b7_private.action' }),
      ])
    )
    // nothing names `unrelated`, and the schema is not one the database exposes
    expect(supplementary.referencedEnums.map((e) => e.name)).not.toContain('unrelated')
    expect(supplementary.enums.some((e) => e.schema === 'b7_private')).toBe(false)
    expect(supplementary.schemas).not.toContain('b7_private')
    expect(printPrivateTypes(supplementary)).toContain("action: 'insert' | 'delete'")
  }, 60_000)

  test('each overload comes with its signature, argument modes, strictness, language and body', async () => {
    const ddl = `
      create function public.b7_over(a int, b text default 'x') returns int
        language sql stable strict as $$ select a $$;
      create function public.b7_over(a bigint, inout b text, out c bigint)
        returns record language plpgsql as $$ begin c := a; end $$;
      create function public.b7_variadic(variadic xs int[]) returns int
        language sql immutable as $$ select 1 $$;
      create function public."B7 odd"(a int) returns setof int
        language sql as $$ select a $$;`
    const overloads = await inScratch(ddl, async () =>
      routineOverloads(await querySupplementary(db, ['public'], ['public']))
    )
    const of = (name: string) => overloads.filter((o) => o.name === name)

    const [plain, withOut] = of('b7_over')
    expect(plain).toMatchObject({
      schema: 'public',
      signature: 'public.b7_over(integer,text)',
      volatility: 'stable',
      strict: true,
      language: 'sql',
      source: ' select a ',
      outColumns: null,
      returns: { kind: 'scalar', setof: false, type: 'integer' },
      args: [
        { name: 'a', type: 'integer', mode: 'in', hasDefault: false },
        { name: 'b', type: 'text', mode: 'in', hasDefault: true },
      ],
    })
    expect(withOut).toMatchObject({
      signature: 'public.b7_over(bigint,text)',
      volatility: 'volatile',
      strict: false,
      language: 'plpgsql',
      source: null,
      args: [
        { name: 'a', type: 'bigint', mode: 'in' },
        { name: 'b', type: 'text', mode: 'inout' },
      ],
      outColumns: [
        { name: 'b', type: 'text' },
        { name: 'c', type: 'bigint' },
      ],
    })
    expect(of('b7_variadic')[0]).toMatchObject({
      volatility: 'immutable',
      args: [{ name: 'xs', type: 'integer[]', mode: 'variadic' }],
    })
    expect(of('B7 odd')[0]).toMatchObject({
      signature: 'public."B7 odd"(integer)',
      returns: { setof: true, type: 'integer' },
    })
  }, 60_000)
})

describe('routine signatures', () => {
  test('quote an identifier where regprocedure does, and list the input argument types', () => {
    expect(routineSignature({ schema: 'public', name: 'f', argTypes: [] })).toBe('public.f()')
    expect(
      routineSignature({ schema: 'My Schema', name: 'say "hi"', argTypes: ['integer', 'text[]'] })
    ).toBe('"My Schema"."say ""hi"""(integer,text[])')
  })
})

describe('routine signatures against the catalog', () => {
  test('are quoted as quote_ident quotes them, for every keyword of the server', async () => {
    const db = await connectPg(await stackDbUrl())
    try {
      const rows = await db.query(
        "select word, quote_ident(word) as quoted from pg_get_keywords() union all select w, quote_ident(w) from unnest(array['order', 'a b', 'Order', '1a', 'a_1', 'é']) w"
      )
      expect(rows.length).toBeGreaterThan(400)
      expect(
        rows.filter(
          (r) =>
            routineSignature({ schema: 'public', name: r['word'] as string, argTypes: [] }) !==
            `public.${r['quoted']}()`
        )
      ).toEqual([])
    } finally {
      await db.close()
    }
  }, 60_000)
})
