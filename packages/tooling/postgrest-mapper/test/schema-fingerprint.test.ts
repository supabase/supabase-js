import { randomBytes } from 'node:crypto'
import { connectPg, schemaFingerprint, type DbConnection } from '../src'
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
    const url = new URL(serverUrl)
    url.pathname = `/${scratch}`
    reader = await connectPg(url.toString())
    admin = await connectPg(url.toString())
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

  test('ANALYZE leaves it unchanged', () => expectUnchanged(`ANALYZE public.items`))

  test('VACUUM leaves it unchanged', () => expectUnchanged(`VACUUM public.items`))

  test('TRUNCATE leaves it unchanged', () => expectUnchanged(`TRUNCATE public.items`))

  test('refreshing a materialized view leaves it unchanged', () =>
    expectUnchanged(`REFRESH MATERIALIZED VIEW public.items_mv`))
})
