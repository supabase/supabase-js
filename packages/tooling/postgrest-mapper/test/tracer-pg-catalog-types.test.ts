import { Client } from 'pg'
import { acquireFromStack, stackDbUrl } from './support/acquired'

/**
 * The names `pg_catalog` owns are the names the server's `pg_type` has for it, acquired with the rest of the catalog
 * (`Supplementary.catalogTypes`), not a list written by hand: a name missing from it would let a type of a later schema
 * stand for a type of `pg_catalog`, and a name it should not have (`pg_...`, `_void`) would read an application type as
 * one of the builtin ones. What the tracer makes of the names is in `generate-null-query-gaps.test.ts`.
 */
describe('the type names pg_catalog owns', () => {
  let client: Client
  let inventory: string[]

  beforeAll(async () => {
    client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    inventory = (await acquireFromStack()).supplementary.catalogTypes
  }, 120_000)

  afterAll(async () => {
    await client.end()
  })

  it('are exactly the types of pg_catalog of the server, the array types and the row types of the catalogs included', async () => {
    const { rows } = await client.query<{ typname: string }>(
      `select typname from pg_type where typnamespace = 'pg_catalog'::regnamespace order by typname collate "C"`
    )
    expect(rows.length).toBeGreaterThan(400)
    expect(inventory).toEqual(rows.map((r) => r.typname))
  })

  it('are the array types of the types they are, `_name` for each', () => {
    // `int8` and `_int8` (the array type `pg_catalog._int8` names), a catalog row type and its array
    for (const name of ['int8', '_int8', 'xid8', '_xid8', 'pg_class', '_pg_class'])
      expect(inventory).toContain(name)
    // `void` and `pg_node_tree` have no array type
    for (const name of ['void', 'pg_node_tree']) {
      expect(inventory).toContain(name)
      expect(inventory).not.toContain(`_${name}`)
    }
  })

  it('have no name of the types an application defines, whatever the name starts with', async () => {
    // `pg_s57_tag` (migration 57) and `_void` (migration 1) are domains of `public`
    const { rows } = await client.query<{ typname: string }>(
      `select typname from pg_type
       where typnamespace = 'public'::regnamespace and typname in ('pg_s57_tag', '_void')`
    )
    expect(rows.map((r) => r.typname).sort()).toEqual(['_void', 'pg_s57_tag'])
    for (const name of ['pg_s57_tag', '_pg_s57_tag', '_void', 'widget', 'my_xid8', '__xid8'])
      expect(inventory).not.toContain(name)
  })
})
