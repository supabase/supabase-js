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
const LAYERED = [9501, 9502, 9503, 9504, 9505, 9506]
// the rows of migration 40: `s40_things` holds a negative id too, which its marker leaves out of a read
const FILTERED = [9601, -9601, 9602]
const PRIVATE_LAYERED = [9611, 9612, 9613, 9614]
// the rows of migration 43: `s43_things` holds a negative id too, and `s43_notes` a row without a note
const UPDATABLE_FILTERED = [9701, -9701, 9702]
const NOTED = [9703, 9704, 9705]
// the rows of migration 45, in `s43_notes` as well: what the views over `s43_noted` and over `s43_notes` write
const CHECKED_NOTED = [9801, 9802, 9803, 9804, 9805]
// the rows of migration 47, in `s43_notes` as well, and the users it writes
const CHAINED_NOTED = [9811, 9812, 9813, 9814, 9815, 9816, 9817, 9818, 9819, 9820]
const S47_USERS = ['s47_user_a', 's47_user_b', 's47_user_c']
// the rows of migration 49, in `s43_notes` as well (the ids 9950 to 9959 are reserved for it), and its users
const RULED_NOTED = [9950, 9951, 9952, 9953, 9954, 9955, 9956, 9957, 9958]
const S49_USERS = ['s49_user_1', 's49_user_2', 's49_user_3', 's49_user_4']
// the rows of migration 51, in `s43_notes` as well (the ids 9960 to 9999 are reserved for it): the wrappers of the
// interception tests stop at 9970, so the ids 9990 and above are ones their option refuses
const INTERCEPTED_NOTED = [9960, 9961, 9962, 9963, 9964, 9965, 9966, 9967, 9968, 9969, 9990, 9991]
// the rows of migration 53 (the ids 9850 to 9899 are reserved for it): the notes the DELETE rules remove, and the rows of
// the table without a key. `s53_archive` holds the row 9899 for good: its rule takes every DELETE, so none removes it
const DELETED_NOTES = [9850, 9851, 9852, 9853, 9854, 9855, 9856, 9857, 9858, 9899]
const KEYLESS = [9860, 9861, 9862, 9863]
// the rows of migration 55 (the ids 9950 to 9999 are reserved for it): the rows of `s55_ledger` its DELETE rules remove, and
// the rows of the tables no rule takes. The tables a rule takes hold the row 9950 for good: the rule takes every DELETE
const LEDGER = [9950]
const UNRULED = [9951, 9952]
// the rows of migration 56 (the ids 10000 to 10049 are reserved for it): the rules write to `s56_sink`, and the tables they
// take hold the row 10000 for good. The rows the tests add are the ones above it
const SUNK = Array.from({ length: 50 }, (_, i) => 10000 + i)
const RULED_ROWS = SUNK.slice(1)
// the rows of migration 60 (the ids 10200 to 10249 are reserved for it), all in `s60_items`
const S60_ROWS = Array.from({ length: 50 }, (_, i) => 10200 + i)
// the rows of migration 63 (the ids 10180 to 10189 are reserved for it), all in `s63_items`
const S63_ROWS = Array.from({ length: 10 }, (_, i) => 10180 + i)

const release = async () => {
  const results = [
    await postgrest.from('s20_accounts').delete().in('id', ACCOUNTS),
    await postgrest
      .from('s22_things')
      .delete()
      .in('id', [...THINGS, ...CHAINED, ...BELOW, ...LAYERED]),
    await postgrest
      .from('s24_items')
      .delete()
      .in('id', [...ITEMS, ...S60_ROWS]),
    await postgrest.from('s32_things').delete().in('id', BELOW),
    await postgrest.from('s32_checked_rows').delete().in('id', BELOW),
    await postgrest.from('s38_things').delete().in('id', LAYERED),
    await postgrest.from('s40_things').delete().in('id', FILTERED),
    await postgrest.from('s40_layered').delete().in('id', PRIVATE_LAYERED),
    await postgrest.from('s43_things').delete().in('id', UPDATABLE_FILTERED),
    await postgrest
      .from('s43_notes')
      .delete()
      .in('id', [
        ...NOTED,
        ...CHECKED_NOTED,
        ...CHAINED_NOTED,
        ...RULED_NOTED,
        ...INTERCEPTED_NOTED,
      ]),
    await postgrest
      .from('users')
      .delete()
      .in('username', [...S47_USERS, ...S49_USERS]),
    await postgrest.from('s53_notes').delete().in('id', DELETED_NOTES),
    await postgrest.from('s53_keyless').delete().in('id', KEYLESS),
    await postgrest.from('s55_ledger').delete().in('id', LEDGER),
    await postgrest.from('s55_plain_orders').delete().in('id', UNRULED),
    await postgrest.from('s55_archive_disabled').delete().in('id', UNRULED),
    await postgrest.from('s55_archive_replica').delete().in('id', UNRULED),
    await postgrest.from('s56_sink').delete().in('id', SUNK),
    await postgrest.from('s56_plain').delete().in('id', RULED_ROWS),
    await postgrest.from('s56_update_ruled').delete().in('id', RULED_ROWS),
    await postgrest.from('s56_conditional').delete().in('id', RULED_ROWS),
    await postgrest.from('s55_stored_disabled').delete().in('id', RULED_ROWS),
    await postgrest.from('s60_items').delete().in('id', S60_ROWS),
    await postgrest.from('s63_items').delete().in('id', S63_ROWS),
  ]
  // a row that stays would make the next test fail for a reason that is not its own
  for (const { error } of results)
    if (error) throw new Error(`could not release rows: ${error.message}`)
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

  test("are the view's own when the trigger takes the insert, which answers with the wire type", async () => {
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

  test("are the view's own when the trigger takes the update, which answers with the wire type", async () => {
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

// Of the row an INSTEAD OF trigger returns, only a CHECK OPTION proves a column: a predicate without one is not looked at.
// `s38_trigger_things` is a DISTINCT view (PostgreSQL rewrites no write past it) whose triggers return `NEW`;
// `s38_unchecked_things` and `s38_checked_things` select the rows with a `marker`, the second WITH CHECK OPTION.
describe('an outer predicate over a trigger view that PostgreSQL cannot update by itself', () => {
  test('proves nothing of the response without a CHECK OPTION', async () => {
    // `marker` is left out: the trigger returns NEW, in which it is NULL, and the predicate does not reject the row
    const inserted = await postgrest
      .from('s38_unchecked_things')
      .insert({ id: 9501, label: 'unchecked' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9501, label: 'unchecked', marker: null }])

    const updated = await postgrest
      .from('s38_unchecked_things')
      .update({ label: 'again', marker: null })
      .eq('id', 9501)
      .select('id, marker')
    expect(updated.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof updated.data, null>, { id: number | null; marker: number | null }[]>
    >(true)
    expect(updated.data).toEqual([{ id: 9501, marker: null }])

    // the control: a read goes through the queries, and the constant holds
    const read = await postgrest.from('s38_unchecked_things').select('id, marker').eq('id', 9501)
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; marker: number }[]>>(true)
    expect(read.data).toEqual([{ id: 9501, marker: 1 }])
  })

  test('is proven by the CHECK OPTION, which the returned row is checked against', async () => {
    const inserted = await postgrest
      .from('s38_checked_things')
      .insert({ id: 9502, label: 'checked', marker: 2 })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9502, label: 'checked', marker: 2 }])

    // the row the trigger returns holds no `marker`, which the CHECK OPTION refuses
    const rejected = await postgrest.from('s38_checked_things').insert({ id: 9503, label: 'none' })
    expect(rejected.error?.code).toBe('44000')
    expect(rejected.error?.message).toMatch(/violates check option for view "s38_checked_things"/)
  })
})

// A view takes what a trigger view below takes only when PostgreSQL rewrites a write to it through every layer on the way,
// and of each layer the columns that pass through. `s38_display_wrapper` selects every column of `s32_display_things`,
// whose `display` is `upper(label)` of the trigger view of migration 22; `s38_guarded_plain_things` updates the plain
// view of migration 22 and mentions the trigger view of that migration in its WHERE only.
describe('a view over a view over a trigger view', () => {
  test('takes the columns that pass through every layer, and no expression of the layer in the middle', async () => {
    const inserted = await postgrest
      .from('s38_display_wrapper')
      .insert({ id: 9504, label: 'wrapped' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9504, label: 'wrapped', marker: null }])

    const insertedExpression = await postgrest
      .from('s38_display_wrapper')
      // @ts-expect-error `display` is an expression of the view below: no layer on the way passes it to the trigger
      .insert({ id: 9504, label: 'wrapped', display: 'WRAPPED' })
    expect(insertedExpression.error?.code).toBe('0A000')
    expect(insertedExpression.error?.message).toMatch(
      /cannot insert into column "display" of view "s32_display_things"/
    )

    const updatedExpression = await postgrest
      .from('s38_display_wrapper')
      // @ts-expect-error `display` is an expression of the view below
      .update({ display: 'WRAPPED' })
      .eq('id', 9504)
    expect(updatedExpression.error?.code).toBe('0A000')
    expect(updatedExpression.error?.message).toMatch(
      /cannot update column "display" of view "s32_display_things"/
    )
  })
})

describe('a view whose only tie to a trigger view is a predicate', () => {
  test('is written by PostgreSQL through the plain view below it, with the proofs of its query', async () => {
    // the trigger view of the predicate takes no write of this view: the response is the row of the plain view
    const inserted = await postgrest
      .from('s38_guarded_plain_things')
      .insert({ id: 9505, label: 'guarded' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number; label: string; marker: number }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9505, label: 'guarded', marker: 1 }])

    // `marker` is the constant of the plain view, which takes no write of it
    const constant = await postgrest
      .from('s38_guarded_plain_things')
      // @ts-expect-error no trigger takes this write: the plain view below has no column to receive `marker`
      .insert({ id: 9506, label: 'guarded', marker: 2 })
    expect(constant.error?.code).toBe('0A000')
    expect(constant.error?.message).toMatch(
      /cannot insert into column "marker" of view "s22_plain_things"/
    )

    // no trigger takes the update either: the stored column is NOT NULL
    const nulled = await postgrest
      .from('s38_guarded_plain_things')
      // @ts-expect-error label is NOT NULL in the table the views update
      .update({ label: null })
      .eq('id', 9505)
    expect(nulled.error?.code).toBe('23502')
  })
})

// A read of a view over a trigger view applies its predicate; only the row a write answers with does not. The `marker` of
// `s40_trigger_things` is NULL for a row whose id is not positive, and `s40_unchecked_things` keeps the rows that have
// one. `s40_nested_things` selects from it.
describe('the predicate of a view over a trigger view with a marker that can be NULL', () => {
  test('is applied by a read, and is not looked at in the row the trigger returns', async () => {
    const seeded = await postgrest.from('s40_things').insert([
      { id: 9601, label: 'positive' },
      { id: -9601, label: 'negative' },
    ])
    expect(seeded.error).toBeNull()

    // the row of a negative id has no marker, and the predicate leaves it out
    const read = await postgrest
      .from('s40_unchecked_things')
      .select('id, label, marker')
      .in('id', [9601, -9601])
    expect(read.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof read.data, null>, { id: number; label: string; marker: number }[]>
    >(true)
    expect(read.data).toEqual([{ id: 9601, label: 'positive', marker: 1 }])

    const nested = await postgrest
      .from('s40_nested_things')
      .select('id, label, marker')
      .in('id', [9601, -9601])
    expectType<
      TypeEqual<Exclude<typeof nested.data, null>, { id: number; label: string; marker: number }[]>
    >(true)
    expect(nested.data).toEqual([{ id: 9601, label: 'positive', marker: 1 }])

    // the control: the view below the predicate reads the NULL of its CASE
    const below = await postgrest
      .from('s40_trigger_things')
      .select('id, marker')
      .in('id', [9601, -9601])
      .order('id')
    expectType<
      TypeEqual<Exclude<typeof below.data, null>, { id: number; marker: number | null }[]>
    >(true)
    expect(below.data).toEqual([
      { id: -9601, marker: null },
      { id: 9601, marker: 1 },
    ])

    // the trigger returns NEW, in which `marker` is NULL, and no CHECK OPTION refuses the row
    const inserted = await postgrest
      .from('s40_unchecked_things')
      .insert({ id: 9602, label: 'written' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9602, label: 'written', marker: null }])
  })
})

// A write to a view is rewritten through every layer down to the trigger view: a layer that computes a column does not
// hand it on, whichever schema the layer is in. `s40_outer_display` selects from `s40_private.display_things`, which adds
// `upper(label)` to the trigger view; `s40_outer_passthrough` selects from a private layer that adds nothing.
describe('a layer of a schema PostgREST does not expose between a view and a trigger view', () => {
  test('takes the columns that pass through it, and no expression it computes', async () => {
    const inserted = await postgrest
      .from('s40_outer_display')
      .insert({ id: 9611, label: 'layered' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9611, label: 'layered', marker: null }])

    const insertedExpression = await postgrest
      .from('s40_outer_display')
      // @ts-expect-error `display` is an expression of the private view below: no layer on the way passes it to the trigger
      .insert({ id: 9612, label: 'layered', display: 'LAYERED' })
    expect(insertedExpression.error?.code).toBe('0A000')
    expect(insertedExpression.error?.message).toMatch(
      /cannot insert into column "display" of view "display_things"/
    )

    const updatedExpression = await postgrest
      .from('s40_outer_display')
      // @ts-expect-error `display` is an expression of the private view below
      .update({ display: 'LAYERED' })
      .eq('id', 9611)
    expect(updatedExpression.error?.code).toBe('0A000')
    expect(updatedExpression.error?.message).toMatch(
      /cannot update column "display" of view "display_things"/
    )
  })

  test('hands every column on when the private layer passes them all through', async () => {
    const inserted = await postgrest
      .from('s40_outer_passthrough')
      .insert({ id: 9613, label: 'passed', marker: null })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9613, label: 'passed', marker: null }])

    const updated = await postgrest
      .from('s40_outer_passthrough')
      .update({ label: 'again', marker: null })
      .eq('id', 9613)
      .select('id, label')
    expect(updated.error).toBeNull()
    expect(updated.data).toEqual([{ id: 9613, label: 'again' }])
  })
})

// `s43_trigger_things` is the view of migration 40 without its DISTINCT: PostgreSQL could update it by itself, but its
// triggers take the insert and the update. The predicate of `s43_unchecked_things` over it is applied by a read all the
// same; the row a write answers with is the trigger's. `s43_noted` has no trigger anywhere: PostgreSQL rewrites a write
// to its table, and with no CHECK OPTION a row its predicate rejects is stored and returned.
describe('the predicate of an unchecked view that PostgreSQL could also update by itself', () => {
  test('over a trigger view is applied by a read, and is not looked at in the row the trigger returns', async () => {
    const seeded = await postgrest.from('s43_things').insert([
      { id: 9701, label: 'positive' },
      { id: -9701, label: 'negative' },
    ])
    expect(seeded.error).toBeNull()

    const read = await postgrest
      .from('s43_unchecked_things')
      .select('id, label, marker')
      .in('id', [9701, -9701])
    expect(read.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof read.data, null>, { id: number; label: string; marker: number }[]>
    >(true)
    expect(read.data).toEqual([{ id: 9701, label: 'positive', marker: 1 }])

    const inserted = await postgrest
      .from('s43_unchecked_things')
      .insert({ id: 9702, label: 'written' })
      .select('id, label, marker')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { id: number | null; label: string | null; marker: number | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ id: 9702, label: 'written', marker: null }])
  })

  test('without a trigger is applied by a read, and a write answers with the row the predicate rejects', async () => {
    const seeded = await postgrest.from('s43_notes').insert([
      { id: 9703, note: 'kept' },
      { id: 9704, note: null },
    ])
    expect(seeded.error).toBeNull()

    const read = await postgrest.from('s43_noted').select('id, note').in('id', [9703, 9704])
    expect(read.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; note: string }[]>>(true)
    expect(read.data).toEqual([{ id: 9703, note: 'kept' }])

    const inserted = await postgrest.from('s43_noted').insert({ id: 9705 }).select('id, note')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9705, note: null }])

    const updated = await postgrest
      .from('s43_noted')
      .update({ note: null })
      .eq('id', 9703)
      .select('note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, { note: string | null }[]>>(true)
    expect(updated.data).toEqual([{ note: null }])
  })
})

// `s45_local_noted` and `s45_cascaded_noted` select the positive ids of `s43_noted` WITH LOCAL / CASCADED CHECK OPTION.
// `s43_noted` itself has no check option: a LOCAL one enforces its own predicate alone, so the row a write answers with
// can have no `note`, which a read of the same view leaves out. `s45_checked_noted` holds the predicate itself, over the
// table `s43_notes`. A CASCADED option enforces the predicates of the views below it as well, so the types prove the `note`
// of the row a write through it answers with, and the database refuses a row without one.
describe('a CHECK OPTION over an unchecked view that PostgreSQL could update by itself', () => {
  test('LOCAL enforces its own predicate alone: the row has no note, and a read leaves it out', async () => {
    const inserted = await postgrest
      .from('s45_local_noted')
      .insert({ id: 9801, note: null })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9801, note: null }])

    // the update reaches a row the predicate below keeps, and stores what it rejects
    const seeded = await postgrest.from('s43_notes').insert({ id: 9805, note: 'kept' })
    expect(seeded.error).toBeNull()
    const listed = await postgrest
      .from('s45_local_noted')
      .update({ note: null })
      .eq('id', 9805)
      .select(['id', 'note'] as const)
    expect(listed.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof listed.data, null>, { id: number; note: string | null }[]>>(
      true
    )
    expect(listed.data).toEqual([{ id: 9805, note: null }])

    const read = await postgrest.from('s45_local_noted').select().eq('id', 9801)
    expect(read.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; note: string }[]>>(true)
    expect(read.data).toEqual([])
  })

  test('CASCADED refuses the row the view below rejects, and the types prove the note of the row it answers with', async () => {
    const refused = await postgrest
      .from('s45_cascaded_noted')
      .insert({ id: 9802, note: null } as never)
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s45_cascaded_noted')
      .insert({ id: 9802, note: 'kept' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9802, note: 'kept' }])
  })

  test('holding the predicate itself keeps it for the row a write answers with', async () => {
    const refused = await postgrest
      .from('s45_checked_noted')
      .insert({ id: 9803, note: null } as never)
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s45_checked_noted')
      .insert({ id: 9804, note: 'kept' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9804, note: 'kept' }])
  })
})

// What a write through a view enforces depends on every layer it is rewritten through (migration 47). A CHECK OPTION
// enforces its own predicate, a CASCADED one that of every view below it too; an INSTEAD rule takes the write and PostgreSQL
// drops every option of the query. `s43_noted` keeps the rows with a note and has no option. A write the database refuses
// answers with SQLSTATE 44000 (with_check_option_violation), and the types of the input refuse it first where they can.
describe('the CHECK OPTIONs along the chain a write is rewritten through', () => {
  const CHECK_OPTION_VIOLATION = '44000'

  test('LOCAL over CASCADED over an unchecked view: the middle option enforces the view below it', async () => {
    const refused = await postgrest
      .from('s47_local_over_cascaded')
      // @ts-expect-error the types prove the note of every row a write answers with
      .insert({ id: 9811, note: null })
    expect(refused.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const inserted = await postgrest
      .from('s47_local_over_cascaded')
      .insert({ id: 9811, note: 'kept' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9811, note: 'kept' }])

    const listed = await postgrest
      .from('s47_local_over_cascaded')
      .update({ note: 'again' })
      .eq('id', 9811)
      .select(['id', 'note'] as const)
    expectType<TypeEqual<Exclude<typeof listed.data, null>, { id: number; note: string }[]>>(true)
    expect(listed.data).toEqual([{ id: 9811, note: 'again' }])

    const planned = await postgrest
      .from('s47_local_over_cascaded')
      .update({ note: 'planned' })
      .eq('id', 9811)
      .select('id, note')
    expectType<TypeEqual<Exclude<typeof planned.data, null>, { id: number; note: string }[]>>(true)
    expect(planned.data).toEqual([{ id: 9811, note: 'planned' }])

    const unset = await postgrest
      .from('s47_local_over_cascaded')
      // @ts-expect-error the update is checked against the views below as well
      .update({ note: null })
      .eq('id', 9811)
    expect(unset.error?.code).toBe(CHECK_OPTION_VIOLATION)
  })

  test('LOCAL over LOCAL over an unchecked view: no option reaches the predicate below, so the row can have no note', async () => {
    const inserted = await postgrest
      .from('s47_local_over_local')
      .insert({ id: 9812, note: null })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9812, note: null }])

    // an update reaches the rows the view reads: the one stored above is not among them, a row with a note is
    const stored = await postgrest.from('s47_local_over_local').insert({ id: 9818, note: 'kept' })
    expect(stored.error).toBeNull()
    const planned = await postgrest
      .from('s47_local_over_local')
      .update({ note: null })
      .eq('id', 9818)
      .select('id, note')
    expect(planned.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof planned.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(planned.data).toEqual([{ id: 9818, note: null }])

    const read = await postgrest.from('s47_local_over_local').select().eq('id', 9812)
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; note: string }[]>>(true)
    expect(read.data).toEqual([])
  })

  test('CASCADED over LOCAL, and over a view with no option: the outer option reaches every layer', async () => {
    const overLocal = await postgrest
      .from('s47_cascaded_over_local')
      // @ts-expect-error the cascade reaches `s43_noted` through the LOCAL view
      .insert({ id: 9813, note: null })
    expect(overLocal.error?.code).toBe(CHECK_OPTION_VIOLATION)
    const overPlain = await postgrest
      .from('s47_cascaded_over_plain')
      // @ts-expect-error the cascade reaches `s43_noted` through the view with no option
      .insert({ id: 9814, note: null })
    expect(overPlain.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const local = await postgrest
      .from('s47_cascaded_over_local')
      .insert({ id: 9813, note: 'kept' })
      .select()
    expectType<TypeEqual<Exclude<typeof local.data, null>, { id: number; note: string }[]>>(true)
    expect(local.data).toEqual([{ id: 9813, note: 'kept' }])
    const plain = await postgrest
      .from('s47_cascaded_over_plain')
      .insert({ id: 9814, note: 'kept' })
      .select('id, note')
    expectType<TypeEqual<Exclude<typeof plain.data, null>, { id: number; note: string }[]>>(true)
    expect(plain.data).toEqual([{ id: 9814, note: 'kept' }])
  })

  test('an INSTEAD rule takes the write: the options above it are dropped, and the rule answers with what it stored', async () => {
    const ruled = await postgrest.from('s47_ruled').insert({ id: 9815, note: null }).select()
    expect(ruled.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof ruled.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(ruled.data).toEqual([{ id: 9815, note: null }])

    const columns = await postgrest
      .from('s47_over_ruled')
      .insert({ id: 9816, note: null })
      .select(['id', 'note'] as const)
    expect(columns.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof columns.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(columns.data).toEqual([{ id: 9816, note: null }])

    const planned = await postgrest
      .from('s47_over_ruled')
      .insert({ id: 9817, note: null })
      .select('id, note')
    expect(planned.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof planned.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(planned.data).toEqual([{ id: 9817, note: null }])
  })
})

// `s47_named_active_users` selects `username, status` of `active_users` (the online users) WITH LOCAL CHECK OPTION: the option
// enforces its own predicate, not the one of `active_users`, so a write stores and answers with a user that is not online.
// What the overrides file declares of what the view reads (`status` is never NULL) is true of a read only. The CASCADED one
// enforces the predicate of `active_users` too.
describe('what a view is declared to read, over a view whose predicate a write does not enforce', () => {
  test('LOCAL: the row a write answers with can be a user that is not online, which a read leaves out', async () => {
    const inserted = await postgrest
      .from('s47_named_active_users')
      .insert({ username: 's47_user_a', status: 'OFFLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's47_user_a', status: 'OFFLINE' }])

    // an update reaches the rows the view reads: a user who is online, whom the update takes offline
    const stored = await postgrest
      .from('s47_named_active_users')
      .insert({ username: 's47_user_c', status: 'ONLINE' })
    expect(stored.error).toBeNull()
    const planned = await postgrest
      .from('s47_named_active_users')
      .update({ status: 'OFFLINE' })
      .eq('username', 's47_user_c')
      .select('username, status')
    expect(planned.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof planned.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' | null }[]
      >
    >(true)
    expect(planned.data).toEqual([{ username: 's47_user_c', status: 'OFFLINE' }])

    const read = await postgrest
      .from('s47_named_active_users')
      .select('username, status')
      .eq('username', 's47_user_a')
    expectType<
      TypeEqual<
        Exclude<typeof read.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(read.data).toEqual([])
  })

  test('CASCADED: the database refuses a user that is not online, so the declaration holds of the row a write answers with', async () => {
    const refused = await postgrest
      .from('s47_named_active_users_cascaded')
      .insert({ username: 's47_user_b', status: 'OFFLINE' })
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s47_named_active_users_cascaded')
      .insert({ username: 's47_user_b', status: 'ONLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's47_user_b', status: 'ONLINE' }])
  })
})

// A layer an INSTEAD rule takes answers with what the rule returns, so nothing its definition reads constrains the row:
// not the view it selects from, and not the views under that one, whatever the shape of the definition (migration 49). The
// rule stores the row in `s43_notes` as written, a note that is NULL included, and PostgreSQL drops every option of the
// query, a CASCADED one above the rule too. A read of the same views keeps the rows `s43_noted` keeps.
describe('the relations a view an INSTEAD rule takes reads', () => {
  test('answers with the NULL the rule stored, whether the definition has a subquery, a join, a CTE or a union', async () => {
    const subquery = await postgrest
      .from('s49_ruled_subquery')
      .insert({ id: 9950, note: null })
      .select()
    expect(subquery.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof subquery.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(subquery.data).toEqual([{ id: 9950, note: null }])

    // the subquery selects from a view that selects from `s43_noted`
    const nested = await postgrest
      .from('s49_ruled_nested')
      .insert({ id: 9951, note: null })
      .select(['id', 'note'] as const)
    expect(nested.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof nested.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(nested.data).toEqual([{ id: 9951, note: null }])

    const join = await postgrest
      .from('s49_ruled_join')
      .insert({ id: 9952, note: null })
      .select('id, note')
    expect(join.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof join.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(join.data).toEqual([{ id: 9952, note: null }])

    const cte = await postgrest.from('s49_ruled_cte').insert({ id: 9953, note: null }).select()
    expect(cte.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof cte.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(cte.data).toEqual([{ id: 9953, note: null }])

    const union = await postgrest
      .from('s49_ruled_union')
      .insert({ id: 9954, note: null })
      .select('id, note')
    expect(union.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof union.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(union.data).toEqual([{ id: 9954, note: null }])

    // a read keeps the proofs of the definition: `s43_noted` leaves out the rows without a note
    const read = await postgrest.from('s49_ruled_subquery').select().in('id', [9950, 9951])
    expect(read.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof read.data, null>, { id: number; note: string }[]>>(true)
    expect(read.data).toEqual([])
  })

  test("drops the CASCADED option above the rule: no 44000, and the answer is the rule's", async () => {
    const subquery = await postgrest
      .from('s49_cascaded_over_ruled_subquery')
      .insert({ id: 9955, note: null })
      .select()
    expect(subquery.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof subquery.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(subquery.data).toEqual([{ id: 9955, note: null }])

    const join = await postgrest
      .from('s49_cascaded_over_ruled_join')
      .insert({ id: 9956, note: null })
      .select('id, note')
    expect(join.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof join.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(join.data).toEqual([{ id: 9956, note: null }])
  })

  test('an INSTEAD OF trigger answers with the row it returns, and the option above it checks that row', async () => {
    const inserted = await postgrest
      .from('s49_triggered_subquery')
      .insert({ id: 9957, note: null })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9957, note: null }])

    // the CASCADED option of the view above proves the id of the row the trigger returns, and nothing of its note
    const checked = await postgrest
      .from('s49_cascaded_over_triggered_subquery')
      .insert({ id: 9958, note: null })
      .select('id, note')
    expect(checked.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof checked.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(checked.data).toEqual([{ id: 9958, note: null }])
  })
})

// A layer PostgreSQL updates by itself filters rows with its WHERE alone, so a view that only selects columns has no
// predicate a write can bypass (migration 49). `s49_checked_online_users` has a LOCAL option over such a view
// (`s49_user_columns`, a projection of `users`): the option enforces the only predicate of the chain, and what the overrides
// file declares of what it reads (`status` is never NULL) holds of the row a write answers with. Over a view that does
// filter (`active_users` keeps the online users) a LOCAL option leaves the predicate unenforced, and a CASCADED one
// enforces it through the layer without a predicate.
describe('a CHECK OPTION over a view without a predicate', () => {
  test('LOCAL: the option enforces the only predicate, so the declaration holds of the row a write answers with', async () => {
    const refused = await postgrest
      .from('s49_checked_online_users')
      .insert({ username: 's49_user_1', status: 'OFFLINE' })
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s49_checked_online_users')
      .insert({ username: 's49_user_1', status: 'ONLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's49_user_1', status: 'ONLINE' }])

    const planned = await postgrest
      .from('s49_checked_online_users')
      .update({ username: 's49_user_1' })
      .eq('username', 's49_user_1')
      .select('username, status')
    expect(planned.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof planned.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(planned.data).toEqual([{ username: 's49_user_1', status: 'ONLINE' }])

    // taking the only predicate of the chain away is refused too
    const unset = await postgrest
      .from('s49_checked_online_users')
      .update({ status: 'OFFLINE' })
      .eq('username', 's49_user_1')
    expect(unset.error?.code).toBe('44000')
  })

  test('CASCADED: the option enforces its own predicate over a layer without one, and the declaration holds', async () => {
    const refused = await postgrest
      .from('s49_cascaded_named_users')
      .insert({ username: '', status: 'ONLINE' })
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s49_cascaded_named_users')
      .insert({ username: 's49_user_2', status: 'ONLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's49_user_2', status: 'ONLINE' }])
  })

  test('LOCAL over a layer without a predicate over `active_users`: the online users are not enforced', async () => {
    const inserted = await postgrest
      .from('s49_local_over_online_columns')
      .insert({ username: 's49_user_3', status: 'OFFLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' | null }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's49_user_3', status: 'OFFLINE' }])

    const read = await postgrest
      .from('s49_local_over_online_columns')
      .select('username, status')
      .eq('username', 's49_user_3')
    expect(read.data).toEqual([])
  })

  test('CASCADED over a layer without a predicate over `active_users`: the online users are enforced', async () => {
    const refused = await postgrest
      .from('s49_cascaded_over_online_columns')
      .insert({ username: 's49_user_4', status: 'OFFLINE' })
    expect(refused.error?.code).toBe('44000')

    const inserted = await postgrest
      .from('s49_cascaded_over_online_columns')
      .insert({ username: 's49_user_4', status: 'ONLINE' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof inserted.data, null>,
        { username: string; status: 'ONLINE' | 'OFFLINE' }[]
      >
    >(true)
    expect(inserted.data).toEqual([{ username: 's49_user_4', status: 'ONLINE' }])
  })
})

// A statement is rewritten through every layer its own event does not find a trigger at (`view_has_instead_trigger` asks for
// the event), so a trigger for one statement says nothing of the other (migration 51). `s51_update_intercepted` has an
// UPDATE trigger over the view with the INSERT rule (`s47_ruled`): an INSERT through the CASCADED option above it reaches
// the rule, which drops the option and stores the note as written, and an UPDATE is taken by the trigger, whose row the
// option checks. The same over an UPDATE rule and an INSERT trigger is the other way round.
describe('a layer an INSTEAD OF trigger takes one statement at, over an INSTEAD rule', () => {
  const CHECK_OPTION_VIOLATION = '44000'

  test('an UPDATE trigger over an INSERT rule: the INSERT answers with the rule, the UPDATE with the row the option checks', async () => {
    const inserted = await postgrest
      .from('s51_checked_over_update_intercepted')
      .insert({ id: 9960, note: null })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9960, note: null }])

    const stored = await postgrest.from('s43_notes').insert({ id: 9961, note: 'kept' })
    expect(stored.error).toBeNull()
    const refused = await postgrest
      .from('s51_checked_over_update_intercepted')
      .update({ note: null })
      .eq('id', 9961)
    expect(refused.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const updated = await postgrest
      .from('s51_checked_over_update_intercepted')
      .update({ note: 'changed' })
      .eq('id', 9961)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof updated.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(updated.data).toEqual([{ id: 9961, note: 'changed' }])
  })

  test('an INSERT trigger over an UPDATE rule: the INSERT is checked, the UPDATE answers with the rule', async () => {
    const refused = await postgrest
      .from('s51_checked_over_insert_intercepted')
      .insert({ id: 9962, note: null })
    expect(refused.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const inserted = await postgrest
      .from('s51_checked_over_insert_intercepted')
      .insert({ id: 9962, note: 'kept' })
      .select()
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 9962, note: 'kept' }])

    const updated = await postgrest
      .from('s51_checked_over_insert_intercepted')
      .update({ note: null })
      .eq('id', 9962)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof updated.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(updated.data).toEqual([{ id: 9962, note: null }])
  })

  test('the controls: a trigger for both statements checks both, a rule for both drops the option from both', async () => {
    const triggerRefused = await postgrest
      .from('s51_checked_over_both_intercepted')
      .insert({ id: 9964, note: null })
    expect(triggerRefused.error?.code).toBe(CHECK_OPTION_VIOLATION)
    const triggerStored = await postgrest.from('s43_notes').insert({ id: 9963, note: 'kept' })
    expect(triggerStored.error).toBeNull()
    const triggerUpdateRefused = await postgrest
      .from('s51_checked_over_both_intercepted')
      .update({ note: null })
      .eq('id', 9963)
    expect(triggerUpdateRefused.error?.code).toBe(CHECK_OPTION_VIOLATION)
    const triggered = await postgrest
      .from('s51_checked_over_both_intercepted')
      .update({ note: 'changed' })
      .eq('id', 9963)
      .select('id, note')
    expectType<
      TypeEqual<Exclude<typeof triggered.data, null>, { id: number | null; note: string }[]>
    >(true)
    expect(triggered.data).toEqual([{ id: 9963, note: 'changed' }])

    const ruledInserted = await postgrest
      .from('s51_checked_over_both_ruled')
      .insert({ id: 9965, note: null })
      .select()
    expect(ruledInserted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof ruledInserted.data, null>,
        { id: number | null; note: string | null }[]
      >
    >(true)
    expect(ruledInserted.data).toEqual([{ id: 9965, note: null }])
    const ruledStored = await postgrest.from('s43_notes').insert({ id: 9966, note: 'kept' })
    expect(ruledStored.error).toBeNull()
    const ruledUpdated = await postgrest
      .from('s51_checked_over_both_ruled')
      .update({ note: null })
      .eq('id', 9966)
      .select('id, note')
    expect(ruledUpdated.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof ruledUpdated.data, null>,
        { id: number | null; note: string | null }[]
      >
    >(true)
    expect(ruledUpdated.data).toEqual([{ id: 9966, note: null }])
  })

  test('the control with no interception: the option enforces the predicate of the chain for both statements', async () => {
    const refused = await postgrest
      .from('s51_checked_over_plain')
      // @ts-expect-error the cascade reaches `s43_noted`
      .insert({ id: 9967, note: null })
    expect(refused.error?.code).toBe(CHECK_OPTION_VIOLATION)
    const stored = await postgrest.from('s43_notes').insert({ id: 9968, note: 'kept' })
    expect(stored.error).toBeNull()
    const updateRefused = await postgrest
      .from('s51_checked_over_plain')
      // @ts-expect-error the cascade reaches `s43_noted`
      .update({ note: null })
      .eq('id', 9968)
    expect(updateRefused.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const inserted = await postgrest
      .from('s51_checked_over_plain')
      .insert({ id: 9967, note: 'kept' })
      .select()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string }[]>>(true)
    expect(inserted.data).toEqual([{ id: 9967, note: 'kept' }])
  })
})

// The CASCADED wrappers of migration 49 stop at an id of 100000, which no test row reaches: they cannot tell an option the
// rule voided from one that was checked and passed. The wrappers of migration 51 stop at 9970, so a row above it is one
// their option refuses: the rule drops the option, and the row the trigger returns is checked against it.
describe('the option above a layer an INSTEAD rule or trigger takes', () => {
  const CHECK_OPTION_VIOLATION = '44000'

  test('a row the option refuses is stored by the rule, which dropped the option, and refused above the trigger', async () => {
    const ruled = await postgrest
      .from('s51_ruled_wrapper')
      .insert({ id: 9990, note: null })
      .select()
    expect(ruled.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof ruled.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(ruled.data).toEqual([{ id: 9990, note: null }])

    const triggered = await postgrest
      .from('s51_triggered_wrapper')
      .insert({ id: 9991, note: 'kept' })
    expect(triggered.error?.code).toBe(CHECK_OPTION_VIOLATION)
    // the statement is refused as a whole: the trigger's insert did not stay
    const stored = await postgrest.from('s43_notes').select('id').eq('id', 9991)
    expect(stored.data).toEqual([])
  })

  test('the controls: a row the option accepts is stored through both', async () => {
    const ruled = await postgrest
      .from('s51_ruled_wrapper')
      .insert({ id: 9969, note: null })
      .select()
    expect(ruled.error).toBeNull()
    expect(ruled.data).toEqual([{ id: 9969, note: null }])

    const triggered = await postgrest
      .from('s51_triggered_wrapper')
      .insert({ id: 9968, note: null })
      .select('id, note')
    expect(triggered.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof triggered.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(triggered.data).toEqual([{ id: 9968, note: null }])
  })
})

// A DELETE an INSTEAD rule takes answers with the rule's RETURNING list, not with the rows it removed (migration 53). The
// rules here return the id and no note: under views whose predicate keeps the notes that have one, and on a table whose
// note is NOT NULL. A view above the rule composes its own RETURNING over it, and the predicate of a layer above is one
// of the rows removed, not of the row the rule returns.
describe('a DELETE an INSTEAD rule takes', () => {
  type Taken = { id: number | null; note: string | null }[]
  const seed = async (id: number) => {
    const stored = await postgrest.from('s53_notes').insert({ id, note: 'kept' })
    expect(stored.error).toBeNull()
  }
  const kept = async (id: number) =>
    (await postgrest.from('s53_notes').select('id, note').eq('id', id)).data

  test('the rule is on the view, or below it: the row it returns has no note', async () => {
    await seed(9850)
    const ruled = await postgrest.from('s53_ruled_delete').delete().eq('id', 9850).select()
    expect(ruled.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof ruled.data, null>, Taken>>(true)
    expect(ruled.data).toEqual([{ id: 9850, note: null }])
    expect(await kept(9850)).toEqual([])

    await seed(9851)
    const over = await postgrest
      .from('s53_over_ruled_delete')
      .delete()
      .eq('id', 9851)
      .select('id, note')
    expect(over.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof over.data, null>, Taken>>(true)
    expect(over.data).toEqual([{ id: 9851, note: null }])
    expect(await kept(9851)).toEqual([])

    await seed(9852)
    const plain = await postgrest
      .from('s53_plain_over_ruled_delete')
      .delete()
      .eq('id', 9852)
      .select(['id', 'note'] as const)
    expect(plain.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof plain.data, null>, Taken>>(true)
    expect(plain.data).toEqual([{ id: 9852, note: null }])

    await seed(9853)
    const deep = await postgrest
      .from('s53_over_over_ruled_delete')
      .delete()
      .eq('id', 9853)
      .select('id, note')
    expect(deep.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deep.data, null>, Taken>>(true)
    expect(deep.data).toEqual([{ id: 9853, note: null }])
    expect(await kept(9853)).toEqual([])
  })

  test('the rule is on a table whose note is NOT NULL: the table does not hold what the rule returns', async () => {
    await seed(9899)
    const direct = await postgrest.from('s53_archive').delete().eq('id', 9899).select('id, note')
    expect(direct.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof direct.data, null>, Taken>>(true)
    expect(direct.data).toEqual([{ id: 9899, note: null }])
    expect(await kept(9899)).toEqual([])

    await seed(9899)
    const over = await postgrest.from('s53_over_archive').delete().eq('id', 9899).select()
    expect(over.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof over.data, null>, Taken>>(true)
    expect(over.data).toEqual([{ id: 9899, note: null }])
    // the rule took both, and the row of the table stayed
    const archived = await postgrest.from('s53_archive').select('id, note').eq('id', 9899)
    expect(archived.data).toEqual([{ id: 9899, note: 'archived' }])
  })

  test('a view with an INSERT trigger and a LOCAL option: the rule takes the DELETE, the UPDATE still answers with the row the view reads', async () => {
    await seed(9854)
    const deleted = await postgrest
      .from('s53_checked_trigger_notes')
      .delete()
      .eq('id', 9854)
      .select('id, note')
    expect(deleted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deleted.data, null>, Taken>>(true)
    expect(deleted.data).toEqual([{ id: 9854, note: null }])

    await seed(9855)
    const updated = await postgrest
      .from('s53_checked_trigger_notes')
      .update({ note: 'changed' })
      .eq('id', 9855)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, { id: number; note: string }[]>>(true)
    expect(updated.data).toEqual([{ id: 9855, note: 'changed' }])
  })

  test('the controls: a DELETE nothing takes answers with the rows it removed', async () => {
    await seed(9856)
    const checked = await postgrest
      .from('s53_checked_notes')
      .delete()
      .eq('id', 9856)
      .select('id, note')
    expect(checked.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof checked.data, null>, { id: number; note: string }[]>>(true)
    expect(checked.data).toEqual([{ id: 9856, note: 'kept' }])

    // an INSTEAD OF trigger for the DELETE answers with the row it was given, as the view reads it
    await seed(9857)
    const triggered = await postgrest
      .from('s53_checked_delete_triggered')
      .delete()
      .eq('id', 9857)
      .select('id, note')
    expect(triggered.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof triggered.data, null>, { id: number; note: string }[]>>(
      true
    )
    expect(triggered.data).toEqual([{ id: 9857, note: 'kept' }])

    // a rule for the INSERT is no rule for the DELETE: the rows removed come back, with their note
    await seed(9858)
    const insertRuled = await postgrest
      .from('s53_insert_ruled')
      .delete()
      .eq('id', 9858)
      .select('id, note')
    expect(insertRuled.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof insertRuled.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(insertRuled.data).toEqual([{ id: 9858, note: 'kept' }])
  })
})

// An upsert is an INSERT that may update, and PostgREST sends `ON CONFLICT` only when the target has a key: over a table
// without one it is a plain INSERT, whichever statement the application meant (migration 53). The INSERT is rewritten
// to the rule below the view, which stores the note as written and drops the CASCADED option above it; the UPDATE is
// taken by a trigger, whose row the option checks. The response of an upsert is the row of either statement.
describe('an upsert whose INSERT and UPDATE are answered differently', () => {
  // both statements are intercepted, so both answer with the one row the interceptions return, which the rule among them
  // frees of the CASCADED option: the option proves nothing of the row the trigger returns either
  type Taken = { id: number | null; note: string | null }
  const CHECK_OPTION_VIOLATION = '44000'

  test('over a table without a key the upsert is an INSERT, which the rule answers with the note as written', async () => {
    const bare = await postgrest
      .from('s53_checked_over_keyless')
      .upsert({ id: 9860, note: null })
      .select()
    expect(bare.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof bare.data, null>, Taken[]>>(true)
    expect(bare.data).toEqual([{ id: 9860, note: null }])

    const columns = await postgrest
      .from('s53_checked_over_keyless')
      .upsert({ id: 9861, note: null })
      .select(['id', 'note'] as const)
    expect(columns.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof columns.data, null>, Taken[]>>(true)
    expect(columns.data).toEqual([{ id: 9861, note: null }])

    const planned = await postgrest
      .from('s53_checked_over_keyless')
      .upsert({ id: 9862, note: null })
      .select('id, note')
    expect(planned.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof planned.data, null>, Taken[]>>(true)
    expect(planned.data).toEqual([{ id: 9862, note: null }])
  })

  test('the statements alone: the INSERT answers with the rule, the UPDATE with the row the option checks', async () => {
    const inserted = await postgrest
      .from('s53_checked_over_keyless')
      .insert({ id: 9860, note: null })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Taken[]>>(true)
    expect(inserted.data).toEqual([{ id: 9860, note: null }])

    const stored = await postgrest.from('s53_keyless').insert({ id: 9861, note: 'kept' })
    expect(stored.error).toBeNull()
    const refused = await postgrest
      .from('s53_checked_over_keyless')
      .update({ note: null })
      .eq('id', 9861)
    expect(refused.error?.code).toBe(CHECK_OPTION_VIOLATION)

    const updated = await postgrest
      .from('s53_checked_over_keyless')
      .update({ note: 'changed' })
      .eq('id', 9861)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Taken[]>>(true)
    expect(updated.data).toEqual([{ id: 9861, note: 'changed' }])
  })
})

// The view `s53_keyless_ruled` has an INSTEAD rule for the INSERT and nothing for the UPDATE: an upsert may be either
// statement, so its response is the row of either. Over a table without a key PostgREST sends a plain INSERT, which the
// rule answers.
describe('an upsert whose INSERT alone is intercepted', () => {
  type Rule = { id: number | null; note: string | null }
  type Own = { id: number; note: string | null }

  test('answers with the row of either statement: the rule RETURNING list or the one the view reads', async () => {
    const bare = await postgrest.from('s53_keyless_ruled').upsert({ id: 9863, note: 'a' }).select()
    expect(bare.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof bare.data, null>, (Rule | Own)[]>>(true)
    expect(bare.data).toEqual([{ id: 9863, note: 'a' }])

    const planned = await postgrest
      .from('s53_keyless_ruled')
      .upsert({ id: 9863, note: 'b' })
      .select('id, note')
    expect(planned.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof planned.data, null>, (Rule | Own)[]>>(true)
    expect(planned.data).toEqual([{ id: 9863, note: 'b' }])

    // the statements alone: the INSERT is the rule's, an UPDATE nothing takes is the view's own
    const inserted = await postgrest
      .from('s53_keyless_ruled')
      .insert({ id: 9863, note: 'c' })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Rule[]>>(true)
    const updated = await postgrest
      .from('s53_keyless_ruled')
      .update({ note: 'd' })
      .eq('id', 9863)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Own[]>>(true)
  })
})

// A DELETE an INSTEAD rule takes answers with the rule's RETURNING list: the row it returns replaces the stored one, so a
// cast of its column and an embed keyed by it are NULL where the rule returns a NULL, whatever the table says of the stored
// row. A rule that is disabled, or that fires in a replica only, takes nothing: the DELETE answers with the row it removed.
describe('a DELETE an INSTEAD rule takes', () => {
  test('answers with the row the rule returns: the cast and the embed of a key it leaves out are NULL', async () => {
    const ledger = await postgrest.from('s55_ledger').insert({ id: 9950 })
    expect(ledger.error).toBeNull()
    const deleted = await postgrest
      .from('s55_orders')
      .delete()
      .eq('id', 9950)
      .select('account_id, key:account_id::text, s55_accounts(id)')
    expect(deleted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof deleted.data, null>,
        { account_id: number | null; key: string | null; s55_accounts: { id: number } | null }[]
      >
    >(true)
    expect(deleted.data).toEqual([{ account_id: null, key: null, s55_accounts: null }])
    // the rule removed the ledger row, and the stored order stays
    expect((await postgrest.from('s55_ledger').select('id').eq('id', 9950)).data).toEqual([])
    expect((await postgrest.from('s55_orders').select('id').eq('id', 9950)).data).toEqual([
      { id: 9950 },
    ])
  })

  test('is the row it removed where nothing takes the DELETE: the same select keeps what the table proves', async () => {
    const stored = await postgrest.from('s55_plain_orders').insert({ id: 9951, account_id: 9950 })
    expect(stored.error).toBeNull()
    const deleted = await postgrest
      .from('s55_plain_orders')
      .delete()
      .eq('id', 9951)
      .select('account_id, key:account_id::text, s55_accounts(id)')
    expect(deleted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof deleted.data, null>,
        { account_id: number; key: string; s55_accounts: { id: number } }[]
      >
    >(true)
    expect(deleted.data).toEqual([{ account_id: 9950, key: '9950', s55_accounts: { id: 9950 } }])
  })

  // `test/supabase.overrides.ts` declares the account of an order present when its region is, for the stored rows of both
  // order tables. The rule returns no key, so the declaration cannot restore the account on the response of the rule
  test("keeps the embed NULL where a declaration says the stored row has it: the key of the response is the rule's", async () => {
    const ledger = await postgrest.from('s55_ledger').insert({ id: 9950 })
    expect(ledger.error).toBeNull()
    const deleted = await postgrest
      .from('s55_orders')
      .delete()
      .eq('id', 9950)
      .select('account_id, s55_accounts(id, s55_regions!inner(id))')
    expect(deleted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof deleted.data, null>,
        {
          account_id: number | null
          s55_accounts: { id: number; s55_regions: { id: number } } | null
        }[]
      >
    >(true)
    expect(deleted.data).toEqual([{ account_id: null, s55_accounts: null }])

    // the controls: the declaration holds for a read of the same table, and for a DELETE nothing takes
    const read = await postgrest
      .from('s55_orders')
      .select('account_id, s55_accounts(id, s55_regions!inner(id))')
      .eq('id', 9950)
    expect(read.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof read.data, null>,
        { account_id: number; s55_accounts: { id: number; s55_regions: { id: number } } }[]
      >
    >(true)
    expect(read.data).toEqual([
      { account_id: 9950, s55_accounts: { id: 9950, s55_regions: { id: 9950 } } },
    ])

    const stored = await postgrest.from('s55_plain_orders').insert({ id: 9951, account_id: 9950 })
    expect(stored.error).toBeNull()
    const plain = await postgrest
      .from('s55_plain_orders')
      .delete()
      .eq('id', 9951)
      .select('account_id, s55_accounts(id, s55_regions!inner(id))')
    expect(plain.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof plain.data, null>,
        { account_id: number; s55_accounts: { id: number; s55_regions: { id: number } } }[]
      >
    >(true)
    expect(plain.data).toEqual([
      { account_id: 9950, s55_accounts: { id: 9950, s55_regions: { id: 9950 } } },
    ])
  })

  // an inner join drops the order whose key the rule's response leaves NULL, so every row the response has carries the embed
  test('an `!inner` embed at the root of the response is not NULL: an inner join drops the rows without a parent', async () => {
    const ledger = await postgrest.from('s55_ledger').insert({ id: 9950 })
    expect(ledger.error).toBeNull()
    const deleted = await postgrest
      .from('s55_orders')
      .delete()
      .eq('id', 9950)
      .select('account_id, s55_accounts!inner(id)')
    expect(deleted.error).toBeNull()
    expectType<
      TypeEqual<
        Exclude<typeof deleted.data, null>,
        { account_id: number | null; s55_accounts: { id: number } }[]
      >
    >(true)
    expect(deleted.data).toEqual([])
  })

  test('answers with the rule where it fires in a normal session: the default, and the one enabled always', async () => {
    const ledger = await postgrest.from('s55_ledger').insert({ id: 9950 })
    expect(ledger.error).toBeNull()
    const origin = await postgrest
      .from('s55_archive_origin')
      .delete()
      .eq('id', 9950)
      .select('id, note')
    expect(origin.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof origin.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(origin.data).toEqual([{ id: 9950, note: null }])

    // the rule above removed the ledger row: the one enabled always answers for a row of its own
    const again = await postgrest.from('s55_ledger').insert({ id: 9950 })
    expect(again.error).toBeNull()
    const always = await postgrest
      .from('s55_archive_always')
      .delete()
      .eq('id', 9950)
      .select('id, note')
    expect(always.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof always.data, null>, { id: number | null; note: string | null }[]>
    >(true)
    expect(always.data).toEqual([{ id: 9950, note: null }])
  })

  test('is the row it removed where the rule is disabled, or fires in a replica only', async () => {
    const stored = await postgrest
      .from('s55_archive_disabled')
      .insert({ id: 9951, note: 'removed' })
    expect(stored.error).toBeNull()
    const disabled = await postgrest
      .from('s55_archive_disabled')
      .delete()
      .eq('id', 9951)
      .select('id, note')
    expect(disabled.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof disabled.data, null>, { id: number; note: string }[]>>(true)
    expect(disabled.data).toEqual([{ id: 9951, note: 'removed' }])

    const replicaStored = await postgrest
      .from('s55_archive_replica')
      .insert({ id: 9952, note: 'removed' })
    expect(replicaStored.error).toBeNull()
    const replica = await postgrest
      .from('s55_archive_replica')
      .delete()
      .eq('id', 9952)
      .select('id, note')
    expect(replica.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof replica.data, null>, { id: number; note: string }[]>>(true)
    expect(replica.data).toEqual([{ id: 9952, note: 'removed' }])
  })
})

// An INSERT or an UPDATE an INSTEAD rule takes answers as a DELETE does: with the rule's RETURNING list, which replaces the
// row the statement stores. The rules of migration 56 return a NULL for the key and for the note, and write the row to
// `s56_sink` instead. Each statement is taken by its own rule, and a rule that does not fire in a normal session takes none.
describe('an INSERT or an UPDATE an INSTEAD rule takes', () => {
  type Taken = { id: number | null; note: string | null }[]
  type Stored = { id: number; note: string }[]
  const sunk = async (id: number) =>
    (await postgrest.from('s56_sink').select('id, note').eq('id', id)).data

  test('answers with the rule RETURNING list, and the row goes where the rule puts it', async () => {
    const inserted = await postgrest
      .from('s56_ruled')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Taken>>(true)
    expect(inserted.data).toEqual([{ id: null, note: null }])
    expect(await sunk(10001)).toEqual([{ id: 10001, note: 'a' }])
    expect((await postgrest.from('s56_ruled').select('id').eq('id', 10001)).data).toEqual([])

    const sink = await postgrest.from('s56_sink').insert({ id: 10000, note: 'before' })
    expect(sink.error).toBeNull()
    const updated = await postgrest
      .from('s56_ruled')
      .update({ note: 'b' })
      .eq('id', 10000)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Taken>>(true)
    expect(updated.data).toEqual([{ id: null, note: null }])
    expect(await sunk(10000)).toEqual([{ id: 10000, note: 'b' }])
    // the stored row is untouched: the rule took the statement
    expect((await postgrest.from('s56_ruled').select('id, note').eq('id', 10000)).data).toEqual([
      { id: 10000, note: 'kept' },
    ])
  })

  test('is taken for the statement the rule is for, and not for the other', async () => {
    // a rule for the INSERT: the UPDATE answers with the row it stored
    const inserted = await postgrest
      .from('s56_insert_ruled')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Taken>>(true)
    expect(inserted.data).toEqual([{ id: null, note: null }])
    const updated = await postgrest
      .from('s56_insert_ruled')
      .update({ note: 'kept' })
      .eq('id', 10000)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Stored>>(true)
    expect(updated.data).toEqual([{ id: 10000, note: 'kept' }])

    // a rule for the UPDATE: the INSERT answers with the row it stored
    const stored = await postgrest
      .from('s56_update_ruled')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(stored.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof stored.data, null>, Stored>>(true)
    expect(stored.data).toEqual([{ id: 10001, note: 'a' }])
    expect(
      (await postgrest.from('s56_update_ruled').select('id, note').eq('id', 10001)).data
    ).toEqual([{ id: 10001, note: 'a' }])
    const sink = await postgrest.from('s56_sink').insert({ id: 10000, note: 'before' })
    expect(sink.error).toBeNull()
    const taken = await postgrest
      .from('s56_update_ruled')
      .update({ note: 'b' })
      .eq('id', 10000)
      .select('id, note')
    expect(taken.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof taken.data, null>, Taken>>(true)
    expect(taken.data).toEqual([{ id: null, note: null }])
  })

  test('is taken by a rule enabled always, as by the default one', async () => {
    const inserted = await postgrest
      .from('s56_always')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Taken>>(true)
    expect(inserted.data).toEqual([{ id: null, note: null }])
    expect(await sunk(10001)).toEqual([{ id: 10001, note: 'a' }])
  })

  test('is taken from a view over the table, however many layers there are, and by a rule on the view itself', async () => {
    const over = await postgrest
      .from('s56_over_ruled')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(over.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof over.data, null>, Taken>>(true)
    expect(over.data).toEqual([{ id: null, note: null }])
    const deeper = await postgrest
      .from('s56_over_over_ruled')
      .insert({ id: 10002, note: 'b' })
      .select('id, note')
    expect(deeper.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deeper.data, null>, Taken>>(true)
    expect(deeper.data).toEqual([{ id: null, note: null }])
    const ruleView = await postgrest
      .from('s56_rule_view')
      .insert({ id: 10003, note: 'c' })
      .select('id, note')
    expect(ruleView.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof ruleView.data, null>, Taken>>(true)
    expect(ruleView.data).toEqual([{ id: null, note: null }])
    expect(
      (await postgrest.from('s56_plain').select('id').in('id', [10001, 10002, 10003])).data
    ).toEqual([])
    expect(
      (await postgrest.from('s56_sink').select('id').in('id', [10001, 10002, 10003]).order('id'))
        .data
    ).toEqual([{ id: 10001 }, { id: 10002 }, { id: 10003 }])

    // the view over the table with the rule for the INSERT only: its UPDATE is the table's own
    const updated = await postgrest
      .from('s56_over_insert_ruled')
      .update({ note: 'kept' })
      .eq('id', 10000)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Stored>>(true)
    expect(updated.data).toEqual([{ id: 10000, note: 'kept' }])
  })

  test('answers with the stored row where nothing takes the statement: a plain table, and a view tied by a predicate only', async () => {
    const plain = await postgrest
      .from('s56_plain')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(plain.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof plain.data, null>, Stored>>(true)
    expect(plain.data).toEqual([{ id: 10001, note: 'a' }])
    // a write to the view is rewritten to a write to `s56_plain`: the table with the rule is only read by its predicate
    const view = await postgrest
      .from('s56_reads_ruled')
      .insert({ id: 10002, note: 'b' })
      .select('id, note')
    expect(view.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof view.data, null>, Stored>>(true)
    expect(view.data).toEqual([{ id: 10002, note: 'b' }])
    expect((await postgrest.from('s56_plain').select('id, note').eq('id', 10002)).data).toEqual([
      { id: 10002, note: 'b' },
    ])
    // the DELETE of a view with rules for the INSERT and the UPDATE is rewritten to the table, which no rule takes
    const deleted = await postgrest
      .from('s56_rule_view')
      .delete()
      .eq('id', 10001)
      .select('id, note')
    expect(deleted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof deleted.data, null>, Stored>>(true)
    expect(deleted.data).toEqual([{ id: 10001, note: 'a' }])
  })

  test('is the stored row where the rule is disabled (the INSERT) or fires in a replica only (the UPDATE)', async () => {
    const inserted = await postgrest
      .from('s55_stored_disabled')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(inserted.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof inserted.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(inserted.data).toEqual([{ id: 10001, note: 'a' }])
    const updated = await postgrest
      .from('s55_stored_disabled')
      .update({ note: 'b' })
      .eq('id', 10001)
      .select('id, note')
    expect(updated.error).toBeNull()
    expectType<
      TypeEqual<Exclude<typeof updated.data, null>, { id: number; note: string | null }[]>
    >(true)
    expect(updated.data).toEqual([{ id: 10001, note: 'b' }])
    expect(
      (await postgrest.from('s55_stored_disabled').select('id, note').eq('id', 10001)).data
    ).toEqual([{ id: 10001, note: 'b' }])
  })

  test('has no response where only a conditional rule takes it: PostgreSQL refuses the RETURNING list', async () => {
    const inserted = await postgrest
      .from('s56_conditional')
      .insert({ id: 10001, note: 'a' })
      .select('id, note')
    expect(inserted.error).not.toBeNull()
    expect(inserted.data).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Taken>>(true)
    // PostgREST ends every write with a RETURNING clause, so the table takes no write through it at all, and nothing is stored
    const minimal = await postgrest.from('s56_conditional').insert({ id: 10001, note: 'a' })
    expect(minimal.error).not.toBeNull()
    expect((await postgrest.from('s56_conditional').select('id').eq('id', 10001)).data).toEqual([])
  })
})

// An INSTEAD rule receives the whole `NEW` row as an INSTEAD OF trigger does, a computed column included, and PostgreSQL
// answers with the rule when a view has both. The views of migration 60 compute `secret` in the inner view (a CASE the
// database cannot update by itself) and the outer view forwards it. The trigger stores `secret` behind a prefix and the
// rule as it is: what the table holds says which of them took the statement.
describe('a computed column a view above a rule and a trigger on one view forwards', () => {
  type Wire = { id: number | null; name: string | null; secret: string | null }[]
  const stored = async (id: number) =>
    (await postgrest.from('s60_items').select('id, name, secret').eq('id', id)).data
  const seed = async (id: number) => {
    const seeded = await postgrest.from('s60_items').insert({ id, name: 'seed', secret: 'before' })
    expect(seeded.error).toBeNull()
  }

  test('is accepted by the INSERT the rule takes, which the rule answers and stores', async () => {
    const inserted = await postgrest
      .from('s60_outer_insert_both')
      .insert({ id: 10200, name: 'n', secret: 's' })
      .select('id, name, secret')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Wire>>(true)
    expect(inserted.data).toEqual([{ id: 10200, name: 'n', secret: 's' }])
    // the rule stored the column as it came: the trigger would have put a prefix before it
    expect(await stored(10200)).toEqual([{ id: 10200, name: 'n', secret: 's' }])

    // the UPDATE of the same views is nobody's: the database does not update a computed column
    postgrest
      .from('s60_outer_insert_both')
      // @ts-expect-error no rule and no trigger takes the UPDATE, and `secret` is computed
      .update({ secret: 'u' })
      .eq('id', 10200)
  })

  test('is accepted by the UPDATE the rule takes, which the rule answers and stores', async () => {
    await seed(10201)
    const updated = await postgrest
      .from('s60_outer_update_both')
      .update({ secret: 'u' })
      .eq('id', 10201)
      .select('id, name, secret')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Wire>>(true)
    expect(updated.data).toEqual([{ id: 10201, name: 'seed', secret: 'u' }])
    expect(await stored(10201)).toEqual([{ id: 10201, name: 'seed', secret: 'u' }])
  })

  test('is accepted as well where the rule is the only interception', async () => {
    const inserted = await postgrest
      .from('s60_outer_insert_rule')
      .insert({ id: 10202, name: 'n', secret: 's' })
      .select('id, name, secret')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Wire>>(true)
    expect(inserted.data).toEqual([{ id: 10202, name: 'n', secret: 's' }])
    expect(await stored(10202)).toEqual([{ id: 10202, name: 'n', secret: 's' }])

    await seed(10203)
    const updated = await postgrest
      .from('s60_outer_update_rule')
      .update({ secret: 'u' })
      .eq('id', 10203)
      .select('id, name, secret')
    expect(updated.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof updated.data, null>, Wire>>(true)
    expect(updated.data).toEqual([{ id: 10203, name: 'seed', secret: 'u' }])
  })

  test('is accepted as before where the trigger is the only interception, which stores what it makes of it', async () => {
    const inserted = await postgrest
      .from('s28_outer_insert_only_items')
      .insert({ id: 10204, name: 'n', secret: 's' })
      .select('id, name, secret')
    expect(inserted.error).toBeNull()
    expectType<TypeEqual<Exclude<typeof inserted.data, null>, Wire>>(true)
    expect(inserted.data).toEqual([{ id: 10204, name: 'n', secret: 's' }])
    expect((await postgrest.from('s24_items').select('secret').eq('id', 10204)).data).toEqual([
      { secret: 's' },
    ])

    // the table of migration 24 holds the row the trigger of its view updates
    const seeded = await postgrest
      .from('s24_items')
      .insert({ id: 10205, name: 'seed', secret: 'before' })
    expect(seeded.error).toBeNull()
    const updated = await postgrest
      .from('s60_outer_update_trigger')
      .update({ secret: 'u' })
      .eq('id', 10205)
      .select('id, secret')
    expect(updated.error).toBeNull()
    expect(updated.data).toEqual([{ id: 10205, secret: 'u' }])
    expect((await postgrest.from('s24_items').select('secret').eq('id', 10205)).data).toEqual([
      { secret: 'u' },
    ])
    // the trigger of migration 24 takes the update and the INSERT of its view is the database's own
    postgrest
      .from('s60_outer_update_trigger')
      // @ts-expect-error no rule and no trigger takes the INSERT, and `secret` is computed
      .insert({ id: 10206, name: 'n', secret: 's' })
  })
})

// PostgreSQL refuses a statement of a view whose only INSTEAD rule for it is conditional, whether or not the row satisfies the
// rule's condition: it does not rewrite the statement to the table below, and only an INSTEAD OF trigger or an unconditional
// rule takes it. The views of migration 63 compute `secret` (a CASE the database cannot update by itself). The refused
// statement is not offered, `secret` included, and the other statement of the same view is the database's own.
describe('a view whose only INSTEAD rule for a statement is conditional', () => {
  const REFUSED = /Views with conditional DO INSTEAD rules are not automatically updatable/
  const stored = async (id: number) =>
    (await postgrest.from('s63_items').select('id, name, secret').eq('id', id)).data
  const seed = async (id: number) => {
    const seeded = await postgrest.from('s63_items').insert({ id, name: 'seed', secret: 'before' })
    expect(seeded.error).toBeNull()
  }

  test('refuses every INSERT, the computed column included, and takes the UPDATE the database carries out', async () => {
    // the row the rule's condition accepts (`NEW.id > 0`) is refused all the same
    const withSecret = await postgrest
      .from('s63_cond_insert')
      // @ts-expect-error the only INSERT rule is conditional: PostgreSQL refuses the INSERT, so it is not offered
      .insert({ id: 10180, name: 'n', secret: 's' })
    expect(withSecret.error?.message).toMatch(/cannot insert into view "s63_cond_insert"/)
    expect(withSecret.error?.details).toMatch(REFUSED)
    const plain = await postgrest
      .from('s63_cond_insert')
      // @ts-expect-error the same without the computed column
      .insert({ id: 10180, name: 'n' })
    expect(plain.error?.details).toMatch(REFUSED)
    expect(await stored(10180)).toEqual([])

    // the control: the UPDATE of the same view is the database's own, and it cannot write a computed column
    await seed(10181)
    const updated = await postgrest.from('s63_cond_insert').update({ name: 'u' }).eq('id', 10181)
    expect(updated.error).toBeNull()
    expect(await stored(10181)).toEqual([{ id: 10181, name: 'u', secret: 'before' }])
    const computed = await postgrest
      .from('s63_cond_insert')
      // @ts-expect-error no rule and no trigger takes the UPDATE, and `secret` is computed
      .update({ secret: 'u' })
      .eq('id', 10181)
    expect(computed.error?.message).toMatch(
      /cannot update column "secret" of view "s63_cond_insert"/
    )
  })

  test('refuses every UPDATE, and takes the INSERT the database carries out', async () => {
    await seed(10182)
    const updated = await postgrest
      .from('s63_cond_update')
      // @ts-expect-error the only UPDATE rule is conditional: PostgreSQL refuses the UPDATE, so it is not offered
      .update({ name: 'u' })
      .eq('id', 10182)
    expect(updated.error?.message).toMatch(/cannot update view "s63_cond_update"/)
    expect(updated.error?.details).toMatch(REFUSED)
    expect(await stored(10182)).toEqual([{ id: 10182, name: 'seed', secret: 'before' }])

    const inserted = await postgrest.from('s63_cond_update').insert({ id: 10183, name: 'n' })
    expect(inserted.error).toBeNull()
    expect(await stored(10183)).toEqual([{ id: 10183, name: 'n', secret: null }])
  })

  test('forwards no computed column to the view the rule is conditional on', async () => {
    const forwarded = await postgrest
      .from('s63_outer_cond_insert')
      // @ts-expect-error the view below refuses the INSERT: the column it computes is no column anything takes
      .insert({ id: 10184, name: 'n', secret: 's' })
    expect(forwarded.error?.details).toMatch(REFUSED)
    expect(await stored(10184)).toEqual([])
  })

  // the controls: an INSTEAD OF trigger or an unconditional rule beside the conditional rule takes the statement and
  // receives the whole row. The statement beside a trigger cannot be executed through PostgREST, which always asks for
  // RETURNING (PostgreSQL then wants an unconditional rule with a RETURNING list, and the trigger is no such rule): its
  // builders are type-checked and never awaited, and the unconditional rule's views are executed
  test('types the computed column where a trigger takes the INSERT', () => {
    void postgrest.from('s63_cond_trigger').insert({ id: 10185, name: 'n', secret: 's' })
    void postgrest.from('s63_outer_cond_trigger').insert({ id: 10186, name: 'n', secret: 's' })
  })

  test('accepts the computed column where an unconditional rule takes the INSERT', async () => {
    const direct = await postgrest
      .from('s63_cond_both')
      .insert({ id: 10187, name: 'n', secret: 's' })
    expect(direct.error).toBeNull()
    expect(await stored(10187)).toEqual([{ id: 10187, name: 'n', secret: 's' }])

    const wrapped = await postgrest
      .from('s63_outer_cond_both')
      .insert({ id: 10188, name: 'n', secret: 's' })
    expect(wrapped.error).toBeNull()
    expect(await stored(10188)).toEqual([{ id: 10188, name: 'n', secret: 's' }])
  })
})

// A view that refuses a statement itself never forwards it to the view below: PostgreSQL stops at the refusal, so the INSTEAD OF
// trigger of migration 24 under `s65_outer_update_refused` takes no UPDATE of it. The UPDATE is not offered, the computed
// `secret` the view forwards included. The control is the same forwarding view without the rule (`s60_outer_update_trigger`,
// whose UPDATE the trigger takes, as the test above runs). No row is written: the refused UPDATE never reaches a table.
describe('a view that refuses a statement above a view whose trigger would take it', () => {
  test('is not offered the UPDATE, the computed column included', async () => {
    const withSecret = await postgrest
      .from('s65_outer_update_refused')
      // @ts-expect-error the view refuses the UPDATE itself, so the trigger below never receives it
      .update({ secret: 'u' })
      .eq('id', 10190)
    expect(withSecret.error?.message).toMatch(/cannot update view "s65_outer_update_refused"/)
    expect(withSecret.error?.details).toMatch(
      /Views with conditional DO INSTEAD rules are not automatically updatable/
    )
    const plain = await postgrest
      .from('s65_outer_update_refused')
      // @ts-expect-error the same for a column the database could write
      .update({ name: 'u' })
      .eq('id', 10190)
    expect(plain.error?.message).toMatch(/cannot update view "s65_outer_update_refused"/)
  })
})
