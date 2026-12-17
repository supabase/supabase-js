import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// the writes below leave rows behind: a rerun against the same database needs the ids free
afterAll(async () => {
  await postgrest.from('s20_accounts').delete().gte('id', 90)
})

// `secret` is a computed column of the views: a CASE over two stored columns, which the database cannot update by
// itself. An INSTEAD OF trigger receives the whole row, so the column is part of the statement the trigger takes, and
// of no other.
describe('a computed column of a view that an INSTEAD OF trigger writes', () => {
  test('is accepted by the insert and the update the trigger takes, and the trigger stores it', async () => {
    const inserted = await postgrest
      .from('s20_visible_accounts')
      .insert({ id: 90, name: 'initech', secret: 'gamma' })
      .select('id, secret')
    expect(inserted.error).toBeNull()
    type Inserted = Exclude<typeof inserted.data, null>
    expectType<TypeEqual<Inserted, { id: number; secret: string | null }[]>>(true)
    expect(inserted.data).toEqual([{ id: 90, secret: 'gamma' }])

    const updated = await postgrest
      .from('s20_visible_accounts')
      .update({ secret: 'delta' })
      .eq('id', 90)
      .select('id, secret')
    expect(updated.error).toBeNull()
    expect(updated.data).toEqual([{ id: 90, secret: 'delta' }])

    const stored = await postgrest.from('s20_accounts').select('secret').eq('id', 90)
    expect(stored.data).toEqual([{ secret: 'delta' }])
  })

  test('is left out of the statement that no trigger takes', async () => {
    // the trigger takes the update only: the insert has the columns the view passes through
    const insert = await postgrest
      .from('s20_update_only_accounts')
      // @ts-expect-error `secret` is no column an insert can write: no INSTEAD OF INSERT trigger takes it
      .insert({ id: 91, name: 'umbrella', secret: 'epsilon' })
    expect(insert.error).not.toBeNull()

    const update = await postgrest
      .from('s20_update_only_accounts')
      .update({ secret: 'zeta' })
      .eq('id', 90)
      .select('secret')
    expect(update.error).toBeNull()
    expect(update.data).toEqual([{ secret: 'zeta' }])

    // a view with no trigger takes neither
    postgrest
      .from('s20_untriggered_accounts')
      // @ts-expect-error `secret` is no column an update can write: no trigger and no automatic path takes it
      .update({ secret: 'eta' })
  })
})
