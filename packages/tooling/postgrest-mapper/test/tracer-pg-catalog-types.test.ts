import { Client } from 'pg'
import { pgCatalogOwns } from '../src/tracer/pg-catalog-types'
import { stackDbUrl } from './support/acquired'

/**
 * `pgCatalogOwns` lists the type names of `pg_catalog` of PostgreSQL 17 by hand, so a server that has more fails here
 * and says which: a name missing from the list would let a type of a later schema stand for a type of `pg_catalog`.
 */
describe('the type names pg_catalog owns', () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  it('has every type of pg_catalog of the test stack, the array types and the row types of the catalogs included', async () => {
    const { rows } = await client.query<{ typname: string }>(
      `select typname from pg_type where typnamespace = 'pg_catalog'::regnamespace order by 1`
    )
    expect(rows.length).toBeGreaterThan(400)
    expect(rows.map((r) => r.typname).filter((name) => !pgCatalogOwns(name))).toEqual([])
  })

  it('has no name of the types a schema of an application defines', () => {
    for (const name of [
      'widget',
      'user_status',
      '_widget',
      'public',
      'my_xid8',
      '__xid8',
      'pgxid8',
    ])
      expect(pgCatalogOwns(name)).toBe(false)
  })
})
