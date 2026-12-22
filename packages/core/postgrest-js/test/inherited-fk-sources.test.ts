import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// A foreign key is not inherited: a child table of ordinary inheritance can hold a row whose key has no target, and a
// scan of the parent returns it. No key of such a parent proves the row of its embed, whether the embed is read from the
// table, from a view over it or in the response of a write. A partitioned table is the control: its key is enforced on
// every partition.
describe('a to-one embed off a table with inheritance children', () => {
  test('of a read is nullable: a row of a child can reference a missing row', async () => {
    const res = await postgrest.from('inh_projects').select('id, inh_orgs(id)').order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; inh_orgs: { id: number } | null }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, inh_orgs: { id: 1 } },
      { id: 4, inh_orgs: null },
    ])
  })

  test('of a view over the table is nullable', async () => {
    const res = await postgrest.from('inh_all_projects').select('id, inh_orgs(id)').order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; inh_orgs: { id: number } | null }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, inh_orgs: { id: 1 } },
      { id: 4, inh_orgs: null },
    ])
  })

  test('of a view over a table outside the exposed schemas is nullable too', async () => {
    const res = await postgrest.from('inh_private_projects').select('id, inh_orgs(id)').order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; inh_orgs: { id: number } | null }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, inh_orgs: { id: 1 } },
      { id: 4, inh_orgs: null },
    ])
  })

  test('of a write is nullable: the update reaches the row of the child', async () => {
    const res = await postgrest
      .from('inh_projects')
      .update({ name: '' })
      .eq('id', 4)
      .select('id, inh_orgs(id)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; inh_orgs: { id: number } | null }[]>>(true)
    expect(res.data).toEqual([{ id: 4, inh_orgs: null }])
  })

  test('of a partitioned table stays non-null: its key is enforced on every partition', async () => {
    const res = await postgrest.from('inh_part_projects').select('id, inh_orgs(id)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; inh_orgs: { id: number } }[]>>(true)
    expect(res.data).toEqual([{ id: 1, inh_orgs: { id: 1 } }])
  })
})
