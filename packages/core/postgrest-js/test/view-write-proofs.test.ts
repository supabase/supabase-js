import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// the writes below leave rows behind in the table: a rerun against the same database needs the ids free
afterAll(async () => {
  await postgrest.from('vw_notes').delete().gte('id', 90)
})

// The WHERE of a view proves a column for the rows the view returns, not for the row a write through it gives back. A
// CHECK OPTION rejects such a row on the automatic write path; an INSTEAD OF trigger or an INSTEAD rule takes the write
// before the option applies, so the row comes back as written and the column is nullable.
describe('a column of a view with a CHECK OPTION', () => {
  test('is non-null where the option is enforced: the write is rejected', async () => {
    const read = await postgrest.from('vw_checked_notes').select('id, note')
    expect(read.error).toBeNull()
    type Read = Exclude<typeof read.data, null>
    expectType<TypeEqual<Read, { id: number; note: string }[]>>(true)

    const write = await postgrest.from('vw_checked_notes').insert({ id: 90 }).select('id, note')
    expect(write.error?.code).toBe('44000')
  })

  test('is nullable in a write that an INSTEAD OF trigger takes', async () => {
    const res = await postgrest
      .from('vw_checked_trigger_notes')
      .insert({ id: 91 })
      .select('id, note')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    // the trigger decides the row: no column of it is proven, the key included
    expectType<TypeEqual<Result, { id: number | null; note: string | null }[]>>(true)
    expect(res.data).toEqual([{ id: 91, note: null }])
  })

  test('is nullable in a write that an INSTEAD rule takes', async () => {
    const res = await postgrest.from('vw_checked_rule_notes').insert({ id: 92 }).select('id, note')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    // the rule's row answers, not the stored one: no column of it is proven, the key included
    expectType<TypeEqual<Result, { id: number | null; note: string | null }[]>>(true)
    expect(res.data).toEqual([{ id: 92, note: null }])
  })

  test('is non-null in a read: the WHERE holds of every row a SELECT returns, whoever takes the writes', async () => {
    const trigger = await postgrest.from('vw_checked_trigger_notes').select('id, note').eq('id', 1)
    expect(trigger.error).toBeNull()
    type Trigger = Exclude<typeof trigger.data, null>
    expectType<TypeEqual<Trigger, { id: number; note: string }[]>>(true)
    expect(trigger.data).toEqual([{ id: 1, note: 'first' }])

    const rule = await postgrest.from('vw_checked_rule_notes').select('id, note').eq('id', 1)
    expect(rule.error).toBeNull()
    type Rule = Exclude<typeof rule.data, null>
    expectType<TypeEqual<Rule, { id: number; note: string }[]>>(true)
    expect(rule.data).toEqual([{ id: 1, note: 'first' }])
  })
})

// The write through a view over a view is rewritten to the inner one. An INSTEAD rule there rewrites it again, and
// PostgreSQL then ignores every check option of the query, the one of the outer view too: the outer WHERE proves
// nothing for the row it returns. An INSTEAD OF trigger runs first, then PostgreSQL checks the tuple it returns against
// the outer option (the option of the trigger's own view is the one ignored), so nothing changes for the outer view.
describe('a column of a view with a CHECK OPTION over a view whose write is taken', () => {
  test('is nullable in a write that an INSTEAD rule of the inner view takes', async () => {
    const res = await postgrest
      .from('vw_outer_checked_rule_notes')
      .insert({ id: 94 })
      .select('id, note')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    // the rule's row answers, not the stored one: no column of it is proven, the key included
    expectType<TypeEqual<Result, { id: number | null; note: string | null }[]>>(true)
    expect(res.data).toEqual([{ id: 94, note: null }])
  })

  test('is non-null where an INSTEAD OF trigger of the inner view takes the write: the outer option is enforced', async () => {
    const read = await postgrest
      .from('vw_outer_checked_trigger_notes')
      .select('id, note')
      .eq('id', 1)
    expect(read.error).toBeNull()
    type Read = Exclude<typeof read.data, null>
    expectType<TypeEqual<Read, { id: number; note: string }[]>>(true)
    expect(read.data).toEqual([{ id: 1, note: 'first' }])

    const write = await postgrest
      .from('vw_outer_checked_trigger_notes')
      .insert({ id: 93 })
      .select('id, note')
    expect(write.error?.code).toBe('44000')
  })

  test('is non-null where nothing below takes the write: the outer option is enforced', async () => {
    const read = await postgrest.from('vw_outer_checked_notes').select('id, note').eq('id', 1)
    expect(read.error).toBeNull()
    type Read = Exclude<typeof read.data, null>
    expectType<TypeEqual<Read, { id: number; note: string }[]>>(true)

    const write = await postgrest
      .from('vw_outer_checked_notes')
      .insert({ id: 95 })
      .select('id, note')
    expect(write.error?.code).toBe('44000')
  })
})
