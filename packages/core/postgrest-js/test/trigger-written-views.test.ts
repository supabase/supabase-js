import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// The rows these tests own: every test sets up the rows it reads and writes, and the rows are released before it and
// after it, so a test passes alone, in any order, and after a run that was interrupted. The ids are reserved for this
// file.
const ACCOUNTS = [9001, 9002, 9003]
const THINGS = [9201, 9202, 9203]
const ITEMS = [9301, 9302, 9303]
const CHAINED = [9204, 9205, 9206]
const BELOW = [9401, 9402, 9403, 9404, 9405, 9406]

const release = async () => {
  await postgrest.from('s20_accounts').delete().in('id', ACCOUNTS)
  await postgrest
    .from('s22_things')
    .delete()
    .in('id', [...THINGS, ...CHAINED, ...BELOW])
  await postgrest.from('s24_items').delete().in('id', ITEMS)
  await postgrest.from('s32_things').delete().in('id', BELOW)
  await postgrest.from('s32_checked_rows').delete().in('id', BELOW)
}
beforeEach(release)
afterEach(release)

// `secret` is a computed column of the views: a CASE over two stored columns, which the database cannot update by
// itself. An INSTEAD OF trigger receives the whole row, so the column is part of the statement the trigger takes, and
// of no other.
describe('a computed column of a view that an INSTEAD OF trigger writes', () => {
  test('is accepted by the insert and the update the trigger takes, and the trigger stores it', async () => {
    const inserted = await postgrest
      .from('s20_visible_accounts')
      .insert({ id: 9001, name: 'initech', secret: 'gamma' })
      .select('id, secret')
    expect(inserted.error).toBeNull()
    // the trigger returns NEW: the view's query proves nothing of the row
    type Inserted = Exclude<typeof inserted.data, null>
    expectType<TypeEqual<Inserted, { id: number | null; secret: string | null }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9001, secret: 'gamma' }])

    const updated = await postgrest
      .from('s20_visible_accounts')
      .update({ secret: 'delta' })
      .eq('id', 9001)
      .select('id, secret')
    expect(updated.error).toBeNull()
    expect(updated.data).toEqual([{ id: 9001, secret: 'delta' }])

    const stored = await postgrest.from('s20_accounts').select('secret').eq('id', 9001)
    expect(stored.data).toEqual([{ secret: 'delta' }])
  })

  test('is left out of the statement that no trigger takes', async () => {
    await postgrest.from('s20_accounts').insert({ id: 9002, name: 'hooli', secret: 'beta' })

    // the trigger takes the update only: the insert has the columns the view passes through
    const insert = await postgrest
      .from('s20_update_only_accounts')
      // @ts-expect-error `secret` is no column an insert can write: no INSTEAD OF INSERT trigger takes it
      .insert({ id: 9003, name: 'umbrella', secret: 'epsilon' })
    expect(insert.error).not.toBeNull()

    const update = await postgrest
      .from('s20_update_only_accounts')
      .update({ secret: 'zeta' })
      .eq('id', 9002)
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

// `marker` is the constant 1 in the query of the views, and the triggers return NEW. What a read of the view proves is
// no promise of what a trigger returns: a column the write leaves out is NULL in NEW, and so is the key of an update
// that sets it to NULL.
describe('the row an INSTEAD OF trigger returns', () => {
  test('is what the trigger chose, and is typed as the wire type, not as the view proves it', async () => {
    const inserted = await postgrest
      .from('s22_trigger_things')
      .insert({ id: 9201, label: 'first' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    type Inserted = Exclude<typeof inserted.data, null>
    expectType<
      TypeEqual<Inserted, { id: number | null; label: string | null; marker: number | null }[]>
    >(true)
    // the constant of the query is no part of NEW
    expect(inserted.data).toEqual([{ id: 9201, label: 'first', marker: null }])

    // a read goes through the query: the constant holds
    const read = await postgrest.from('s22_trigger_things').select('id, marker').eq('id', 9201)
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; marker: number }[]>>(true)
    expect(read.data).toEqual([{ id: 9201, marker: 1 }])
  })

  test('has a NULL key when the update sets it, and the update accepts the NULL', async () => {
    await postgrest.from('s22_things').insert({ id: 9202, label: 'second' })

    const updated = await postgrest
      .from('s22_trigger_things')
      .update({ id: null })
      .eq('id', 9202)
      .select('id')
    expect(updated.error).toBeNull()
    type Updated = Exclude<typeof updated.data, null>
    expectType<TypeEqual<Updated, { id: number | null }[]>>(true)
    expect(updated.data).toEqual([{ id: null }])
  })

  test('is the row of the view for a view PostgreSQL writes by itself', async () => {
    const inserted = await postgrest
      .from('s22_plain_things')
      .insert({ id: 9203, label: 'third' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    type Inserted = Exclude<typeof inserted.data, null>
    expectType<TypeEqual<Inserted, { id: number; label: string; marker: number }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9203, label: 'third', marker: 1 }])

    const updated = await postgrest
      .from('s22_plain_things')
      .update({ label: 'fourth' })
      .eq('id', 9203)
      .select('id, marker')
    expectType<TypeEqual<Exclude<typeof updated.data, null>, { id: number; marker: number }[]>>(
      true
    )
    expect(updated.data).toEqual([{ id: 9203, marker: 1 }])

    // a NOT NULL column of the table the view updates takes no NULL
    postgrest
      .from('s22_plain_things')
      // @ts-expect-error `label` is NOT NULL: nothing between the view and the table can make it NULL
      .update({ label: null })
  })
})

// A view an INSTEAD OF trigger takes one statement of: PostgreSQL still writes the statements the trigger does not take
// by itself, so only the answer of the statement the trigger takes is the row the trigger returns. `s24_insert_only_items`
// has a trigger for the insert, `s24_update_only_items` for the update; neither has one for the delete.
describe('the statements of a view that no INSTEAD OF trigger takes', () => {
  type Proven = { id: number; name: string }[]
  type Wire = { id: number | null; name: string | null }[]

  test('are the view\'s own when the trigger takes the insert, which answers with the wire type', async () => {
    const inserted = await postgrest
      .from('s24_insert_only_items')
      .insert({ id: 9301, name: 'first' })
      .select('id, name')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Wire>>(true)
    expect(inserted.data).toEqual([{ id: 9301, name: 'first' }])

    const updated = await postgrest
      .from('s24_insert_only_items')
      .update({ name: 'second' })
      .eq('id', 9301)
      .select('id, name')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Proven>>(true)
    expect(updated.data).toEqual([{ id: 9301, name: 'second' }])

    const deleted = await postgrest
      .from('s24_insert_only_items')
      .delete()
      .eq('id', 9301)
      .select('id, name')
    expect(deleted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deleted.data, null>, Proven>>(true)
    expect(deleted.data).toEqual([{ id: 9301, name: 'second' }])
  })

  test('are the view\'s own when the trigger takes the update, which answers with the wire type', async () => {
    const inserted = await postgrest
      .from('s24_update_only_items')
      .insert({ id: 9302, name: 'third' })
      .select('id, name')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Proven>>(true)
    expect(inserted.data).toEqual([{ id: 9302, name: 'third' }])

    const updated = await postgrest
      .from('s24_update_only_items')
      .update({ name: 'fourth' })
      .eq('id', 9302)
      .select('id, name')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Wire>>(true)
    expect(updated.data).toEqual([{ id: 9302, name: 'fourth' }])

    const deleted = await postgrest
      .from('s24_update_only_items')
      .delete()
      .eq('id', 9302)
      .select('id, name')
    expect(deleted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deleted.data, null>, Proven>>(true)
    expect(deleted.data).toEqual([{ id: 9302, name: 'fourth' }])
  })
})

// A view over a view an INSTEAD OF trigger takes: PostgreSQL rewrites the write to the view below, so the trigger
// answers, not the query of the view the client wrote to. What the outer view proves of its rows on a read holds for no
// row the trigger returns, except what the outer view enforces itself.
describe('a view over a view that an INSTEAD OF trigger takes', () => {
  type Wire = { id: number | null; label: string | null; marker: number | null }[]

  test('answers with the row the trigger returns, however deep the chain', async () => {
    const inserted = await postgrest
      .from('s28_outer_things')
      .insert({ id: 9204, label: 'outer' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Wire>>(true)
    expect(inserted.data).toEqual([{ id: 9204, label: 'outer', marker: null }])

    const deeper = await postgrest
      .from('s28_outer_outer_things')
      .insert({ id: 9205, label: 'deeper' })
      .select('id, label, marker')
    expect(deeper.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deeper.data, null>, Wire>>(true)
    expect(deeper.data).toEqual([{ id: 9205, label: 'deeper', marker: null }])

    // a read goes through the queries: the constant holds
    const read = await postgrest.from('s28_outer_things').select('id, marker').eq('id', 9204)
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; marker: number }[]>>(true)
    expect(read.data).toEqual([{ id: 9204, marker: 1 }])
  })

  test('keeps the proofs of the view PostgreSQL writes by itself', async () => {
    const inserted = await postgrest
      .from('s28_outer_plain_things')
      .insert({ id: 9203, label: 'plain' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number; label: string; marker: number }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9203, label: 'plain', marker: 1 }])
  })

  test('keeps what the outer view enforces itself: its CHECK OPTION rejects the row the trigger returns', async () => {
    const accepted = await postgrest
      .from('s28_checked_things')
      .insert({ id: 9206, label: 'checked', marker: 1 })
      .select('id, label, marker')
    expect(accepted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof accepted.data, null>,
        { id: number | null; label: string | null; marker: number }[]
      >
    >(true)
    expect(accepted.data).toEqual([{ id: 9206, label: 'checked', marker: 1 }])

    // the trigger returns NEW: a marker the insert leaves out is NULL, which the view's WHERE rejects, and so the insert
    // can never answer with a NULL `marker`
    const rejected = await postgrest
      .from('s28_checked_things')
      .insert({ id: 9204, label: 'unchecked' })
    expect(rejected.error?.code).toBe('44000')
    expect(rejected.error?.message).toMatch(/violates check option for view "s28_checked_things"/)
  })
})

// What a trigger of a view below takes reaches the views above it only as far as PostgreSQL rewrites a write to them. The
// views of migration 32 hang a trigger on a view of a schema PostgREST does not expose, an aggregate and an expression
// over the trigger view of migration 22, a CHECK OPTION above a trigger that normalizes its input, and a relation union.
describe('a trigger on a view of a schema PostgREST does not expose', () => {
  test('answers a write to the exposed view over it with the row the trigger returns', async () => {
    const inserted = await postgrest
      .from('s32_outer_private_things')
      .insert({ id: 9401, label: 'private' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9401, label: 'private', marker: null }])

    // the control: a read goes through the queries, and the constant holds
    const read = await postgrest
      .from('s32_outer_private_things')
      .select('id, marker')
      .eq('id', 9401)
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; marker: number }[]>>(true)
    expect(read.data).toEqual([{ id: 9401, marker: 1 }])
  })
})

describe('a view PostgreSQL cannot update by itself over a trigger view', () => {
  test('takes no write when it aggregates', async () => {
    const inserted = await postgrest
      .from('s32_thing_summary')
      // @ts-expect-error no write to an aggregate view is rewritten to the view below, whose trigger never sees it
      .insert({ n: 1 })
    expect(inserted.error?.code).toBe('55000')
    expect(inserted.error?.message).toMatch(/cannot insert into view "s32_thing_summary"/)
  })

  test('takes the columns that pass through, and no expression', async () => {
    const inserted = await postgrest
      .from('s32_display_things')
      .insert({ id: 9402, label: 'shown' })
      .select('id, label')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number | null; label: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9402, label: 'shown' }])

    const expression = await postgrest
      .from('s32_display_things')
      // @ts-expect-error `display` is an expression of the view: no column of the trigger view below receives it
      .insert({ id: 9402, label: 'shown', display: 'SHOWN' })
    expect(expression.error?.code).toBe('0A000')
    expect(expression.error?.message).toMatch(/cannot insert into column "display" of view/)
  })
})

describe('a CHECK OPTION above an INSTEAD OF trigger', () => {
  test('proves the response and leaves the input of the trigger alone', async () => {
    // the trigger takes a NULL `marker`, stores 1 for it, and returns what the CHECK OPTION accepts
    const inserted = await postgrest
      .from('s32_checked_normalized_things')
      .insert({ id: 9403, label: 'normalized', marker: null })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9403, label: 'normalized', marker: 1 }])

    // leaving the column out is the same write
    const left = await postgrest
      .from('s32_checked_normalized_things')
      .insert({ id: 9404, label: 'left out' })
      .select('marker')
    expect(left.error).toBeNull()
    expect(left.data).toEqual([{ marker: 1 }])

    const updated = await postgrest
      .from('s32_checked_normalized_things')
      .update({ marker: null, label: 'again' })
      .eq('id', 9403)
      .select('label, marker')
    expect(updated.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof updated.data, null>, { label: string | null; marker: number }[]>
    >(true)
    expect(updated.data).toEqual([{ label: 'again', marker: 1 }])
  })
})

describe('a union of a trigger view and a view PostgreSQL updates', () => {
  type Union = ({ id: number | null; marker: number | null } | { id: number; marker: number })[]
  // one call site for both members: the type is the union, the answer is the one of the member the flag picks
  const insert = async (trigger: boolean, id: number) => {
    const result = await postgrest
      .from(trigger ? 's22_trigger_things' : 's22_plain_things')
      .insert({ id, label: 'union' })
      .select('id, marker')
    return result
  }
  const remove = async (trigger: boolean, id: number) => {
    const result = await postgrest
      .from(trigger ? 's22_trigger_things' : 's22_plain_things')
      .delete()
      .eq('id', id)
      .select('id')
    return result
  }

  test('answers with the row of the trigger for its member, and with the proofs of the view for the other', async () => {
    // the trigger returns NEW, the view PostgreSQL writes through proves the constant
    const viaTrigger = await insert(true, 9405)
    expect(viaTrigger.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof viaTrigger.data, null>, Union>>(true)
    expect(viaTrigger.data).toEqual([{ id: 9405, marker: null }])

    const viaView = await insert(false, 9406)
    expect(viaView.error).toBeNull()
    expect(viaView.data).toEqual([{ id: 9406, marker: 1 }])
  })

  test('keeps the proofs of both for a statement no trigger takes', async () => {
    await postgrest.from('s22_things').insert({ id: 9405, label: 'union' })
    const deleted = await remove(true, 9405)
    expect(deleted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deleted.data, null>[number]['id'], number>>(true)
    expect(deleted.data).toEqual([{ id: 9405 }])
  })
})
