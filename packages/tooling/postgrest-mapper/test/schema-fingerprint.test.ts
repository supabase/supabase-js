import { randomBytes } from 'node:crypto'
import { acquireSupplementary, connectPg, schemaFingerprint, type DbConnection } from '../src'
import { stackDbUrl } from './support/acquired'

/**
 * Integration tests against the running postgrest-js test stack (`nx test:infra postgrest-js`). The fingerprint covers
 * the whole database, so the DDL happens in a database of its own, created for the suite and dropped afterwards: no
 * other suite's statement can land between a baseline and its comparison, and the cast it creates (a database-wide
 * object) does not reach anyone else.
 */
describe('schema fingerprint', () => {
  const scratch = `fingerprint_scratch_${randomBytes(4).toString('hex')}`
  let server: DbConnection
  let reader: DbConnection
  let admin: DbConnection
  let url: string

  const fingerprint = () => schemaFingerprint(reader)

  async function expectChange(statement: string): Promise<void> {
    const before = await fingerprint()
    await admin.query(statement)
    expect(await fingerprint()).not.toBe(before)
  }

  async function expectUnchanged(statement: string): Promise<void> {
    const before = await fingerprint()
    await admin.query(statement)
    expect(await fingerprint()).toBe(before)
  }

  beforeAll(async () => {
    const serverUrl = await stackDbUrl()
    server = await connectPg(serverUrl)
    await server.query(`CREATE DATABASE ${scratch}`)
    const scratchUrl = new URL(serverUrl)
    scratchUrl.pathname = `/${scratch}`
    url = scratchUrl.toString()
    reader = await connectPg(url)
    admin = await connectPg(url)
    await admin.query(`CREATE TYPE public.mood AS ENUM ('sad', 'ok')`)
    await admin.query(`CREATE TABLE public.items (id int PRIMARY KEY, label text)`)
    await admin.query(
      `INSERT INTO public.items SELECT g, 'row ' || g FROM generate_series(1, 200) g`
    )
    await admin.query(
      `CREATE MATERIALIZED VIEW public.items_mv AS SELECT id, label FROM public.items`
    )
    await admin.query(`CREATE FUNCTION public.answer() RETURNS int LANGUAGE sql AS 'SELECT 1'`)
    await admin.query(`CREATE TABLE public.doomed (id int)`)
  }, 120_000)

  // DROP DATABASE waits for an immediate checkpoint, which first waits out any spread checkpoint already running on
  // the shared server: seconds under load, past Jest's 5 s hook default.
  afterAll(async () => {
    await reader?.close()
    await admin?.close()
    if (!server) return
    await server.query(`DROP DATABASE IF EXISTS ${scratch} WITH (force)`)
    await server.close()
  }, 60_000)

  test('two consecutive calls on an idle database return the same hex hash', async () => {
    const first = await fingerprint()
    expect(first).toMatch(/^[0-9a-f]+$/)
    expect(await fingerprint()).toBe(first)
  })

  test('adding a column changes it', () =>
    expectChange(`ALTER TABLE public.items ADD COLUMN extra int`))

  test('creating a view changes it', () =>
    expectChange(`CREATE VIEW public.items_view AS SELECT id FROM public.items`))

  test('replacing a function body changes it', () =>
    expectChange(
      `CREATE OR REPLACE FUNCTION public.answer() RETURNS int LANGUAGE sql AS 'SELECT 2'`
    ))

  test('changing a function return type changes it', async () => {
    await admin.query(`DROP FUNCTION public.answer()`)
    await expectChange(
      `CREATE FUNCTION public.answer() RETURNS text LANGUAGE sql AS $$SELECT '2'$$`
    )
  })

  test('adding an enum value changes it', () =>
    expectChange(`ALTER TYPE public.mood ADD VALUE 'happy'`))

  test('granting a privilege changes it', () =>
    expectChange(`GRANT SELECT ON public.items TO anon`))

  test('creating a cast changes it', () =>
    expectChange(`CREATE CAST (public.mood AS int) WITH INOUT AS ASSIGNMENT`))

  test('dropping a table changes it', () => expectChange(`DROP TABLE public.doomed`))

  // `relhastriggers` stays true while any trigger remains, so only the rows of `pg_trigger` tell which write paths a view
  // has; what the acquisition reads of them follows
  describe('the INSTEAD OF triggers of a view', () => {
    const triggerFunction = `CREATE FUNCTION public.items_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`
    const instead = (name: string, event: 'INSERT' | 'UPDATE') =>
      `CREATE TRIGGER ${name} INSTEAD OF ${event} ON public.items_writable FOR EACH ROW EXECUTE FUNCTION public.items_write()`
    const paths = async () =>
      (await acquireSupplementary(reader, ['public'], [])).relations.find(
        (r) => r.name === 'items_writable'
      )?.insteadTriggers

    test('adding, dropping and disabling one of two changes it, and the write paths follow', async () => {
      await admin.query(`CREATE VIEW public.items_writable AS SELECT id, label FROM public.items`)
      await admin.query(triggerFunction)
      expect(await paths()).toEqual({ insert: false, update: false })

      await expectChange(instead('items_writable_insert', 'INSERT'))
      expect(await paths()).toEqual({ insert: true, update: false })
      await expectChange(instead('items_writable_update', 'UPDATE'))
      expect(await paths()).toEqual({ insert: true, update: true })

      // the view still has a trigger: only the trigger rows say that this one is gone
      await expectChange(`DROP TRIGGER items_writable_insert ON public.items_writable`)
      expect(await paths()).toEqual({ insert: false, update: true })

      // `ALTER TABLE ... DISABLE TRIGGER` refuses a view, so the catalog is written directly, as a superuser
      const superuser = new URL(url)
      superuser.username = 'supabase_admin'
      const owner = await connectPg(superuser.toString())
      try {
        const before = await fingerprint()
        await owner.query(
          `UPDATE pg_catalog.pg_trigger SET tgenabled = 'D' WHERE tgname = 'items_writable_update'`
        )
        expect(await fingerprint()).not.toBe(before)
      } finally {
        await owner.close()
      }
      expect(await paths()).toEqual({ insert: false, update: false })
    })
  })

  describe('an operator', () => {
    // the one an unqualified `=` of a function body may call instead of the builtin one: the join proof is skipped then
    const shadows = async () =>
      (await acquireSupplementary(reader, ['public'], [])).userOperators.filter(
        (o) => o.schema === 'public' && o.name === '='
      )

    test('created or dropped, with no function or relation changed, changes it, and the proof facts follow', async () => {
      expect(await shadows()).toEqual([])
      await expectChange(
        `CREATE OPERATOR public.= (LEFTARG = int4, RIGHTARG = int4, FUNCTION = pg_catalog.int4eq)`
      )
      expect(await shadows()).toEqual([
        { schema: 'public', name: '=', left: 'integer', right: 'integer' },
      ])
      await expectChange(`DROP OPERATOR public.= (int4, int4)`)
      expect(await shadows()).toEqual([])
    })
  })

  test('ANALYZE leaves it unchanged', () => expectUnchanged(`ANALYZE public.items`))

  test('VACUUM leaves it unchanged', () => expectUnchanged(`VACUUM public.items`))

  test('TRUNCATE leaves it unchanged', () => expectUnchanged(`TRUNCATE public.items`))

  test('refreshing a materialized view leaves it unchanged', () =>
    expectUnchanged(`REFRESH MATERIALIZED VIEW public.items_mv`))
})
