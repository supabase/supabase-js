import { generateDeclarations, type AcquiredSchema } from '../src'
import { relationKey } from '../src/keys'
import { anyOfEnforcements, createWriteTargets, writeEnforcement } from '../src/schema'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { withThemeCheck } from './support/declarations'
import { createTempProject } from './support/project'

// What a statement an INSTEAD OF trigger takes accepts and answers with is the trigger's to say: it receives the row the
// application wrote and returns the row it chooses, usually `NEW`. The view's query proves nothing of either, so the
// columns are optional and NULL-able and the response is the wire type. A view PostgreSQL updates by itself keeps what
// its query proves. The generated declarations are read the way an application reads them: a consumer program through
// the real postgrest-js types.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** The names of the `export type Name = Expect<...>` assertions of `app` that fail, and the other errors of the program */
async function rejected(
  app: string,
  schema: AcquiredSchema = acquired,
  overrides?: string
): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(schema, {
    'src/app.ts': source,
    ...(overrides === undefined ? {} : { [OVERRIDES]: overrides }),
  })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        unplanned: 'error',
        ...(overrides === undefined ? {} : { overrides: OVERRIDES }),
      },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  const checked = typecheckConsumer({
    files: {
      'db.d.ts': result.text.replaceAll(
        /import\('[^']*supabase\.overrides\.js'\)/g,
        "import('./supabase.overrides.js')"
      ),
      ...(overrides === undefined ? {} : { 'supabase.overrides.ts': overrides }),
      'helpers.ts': HELPERS,
      'app.ts': source,
    },
  })
  const lines = source.split('\n')
  return [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
}

describe('a statement an INSTEAD OF trigger takes', () => {
  // `s22_trigger_things` selects the constant `marker` and has triggers for INSERT and UPDATE that return `NEW`;
  // `s22_plain_things` is the same query with no trigger
  const APP = `
// the trigger returns NEW, in which a column the application did not write is NULL: nothing is proven of the response
const inserted = supabase.from('s22_trigger_things').insert({ label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s22_trigger_things').update({ id: null }).eq('id', 1).select('id')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null }[]>>
// every column is optional and takes NULL, the key of the table included
supabase.from('s22_trigger_things').insert({ id: null, label: null, marker: null })
supabase.from('s22_trigger_things').update({ id: null, label: null, marker: null })
// the view still reads what its query proves
const read = supabase.from('s22_trigger_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// the trigger of the other view reaches nothing of this one
const control = supabase.from('s22_plain_things').insert({ label: 'a' }).select('id, label, marker')
export type ControlInserted = Expect<Equal<Data<typeof control>, { id: number; label: string; marker: number }[]>>
const controlUpdated = supabase.from('s22_plain_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type ControlUpdated = Expect<Equal<Data<typeof controlUpdated>, { id: number; marker: number }[]>>
// an automatic write takes a column the table has, and no NULL for one that is NOT NULL
// @ts-expect-error label is NOT NULL in the table the view updates
supabase.from('s22_plain_things').update({ label: null })
// the trigger of migration 20 returns NEW as well
const s20 = supabase.from('s20_visible_accounts').update({ id: null }).eq('id', 1).select('id, name')
export type S20Updated = Expect<Equal<Data<typeof s20>, { id: number | null; name: string | null }[]>>
`
  it('answers with the wire type, accepts NULL, and leaves an automatic write its proofs', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// The row a statement answers with is the trigger's only for a statement the trigger takes: a view's write row used to be
// shared by every statement, so a trigger for one of them widened the answers of the others, which PostgreSQL writes by
// itself and which keep what the query proves. `secret` is a CASE with ELSE NULL; `id` and `name` are stored columns.
describe('a statement an INSTEAD OF trigger does not take', () => {
  const APP = `
// the trigger takes the insert: its response is the row the trigger returns, and the update and the delete keep their proofs
const insertedOnInsert = supabase.from('s24_insert_only_items').insert({ id: 1, name: 'a' }).select('id, name')
export type InsertOnInsertTrigger = Expect<Equal<Data<typeof insertedOnInsert>, { id: number | null; name: string | null }[]>>
const updatedOnInsert = supabase.from('s24_insert_only_items').update({ name: 'b' }).eq('id', 1).select('id, name')
export type UpdateOnInsertTrigger = Expect<Equal<Data<typeof updatedOnInsert>, { id: number; name: string }[]>>
const deletedOnInsert = supabase.from('s24_insert_only_items').delete().eq('id', 1).select('id, name')
export type DeleteOnInsertTrigger = Expect<Equal<Data<typeof deletedOnInsert>, { id: number; name: string }[]>>
// the trigger takes the update: the insert and the delete keep their proofs
const insertedOnUpdate = supabase.from('s24_update_only_items').insert({ id: 1, name: 'a' }).select('id, name')
export type InsertOnUpdateTrigger = Expect<Equal<Data<typeof insertedOnUpdate>, { id: number; name: string }[]>>
const updatedOnUpdate = supabase.from('s24_update_only_items').update({ name: 'b' }).eq('id', 1).select('id, name')
export type UpdateOnUpdateTrigger = Expect<Equal<Data<typeof updatedOnUpdate>, { id: number | null; name: string | null }[]>>
const deletedOnUpdate = supabase.from('s24_update_only_items').delete().eq('id', 1).select('id, name')
export type DeleteOnUpdateTrigger = Expect<Equal<Data<typeof deletedOnUpdate>, { id: number; name: string }[]>>
// a trigger for both statements widens both, and the delete keeps its proofs
const deletedBoth = supabase.from('s20_visible_accounts').delete().eq('id', 1).select('id, name')
export type DeleteBoth = Expect<Equal<Data<typeof deletedBoth>, { id: number; name: string }[]>>
const updatedBoth = supabase.from('s20_visible_accounts').update({ name: 'b' }).eq('id', 1).select('id, name')
export type UpdateBoth = Expect<Equal<Data<typeof updatedBoth>, { id: number | null; name: string | null }[]>>
// the input of the statement the trigger does not take is the view's: no secret for the insert of the update-only view
// @ts-expect-error secret is no column the insert of this view takes
supabase.from('s24_update_only_items').insert({ id: 1, name: 'a', secret: 'x' })
supabase.from('s24_insert_only_items').insert({ id: 1, name: 'a', secret: 'x' })
`
  it('keeps its proofs, and only the statement the trigger takes answers with the wire type', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A JSON path of the row a trigger returns walks the same column a plain selection of it does: the column's own type
// and NULL, not the shape the view's stored column is constrained to (`s28_profiles.data` is `jsonb NOT NULL` and holds
// `{ theme: 'light' | 'dark' }`, a constraint the test lays over the acquired schema). A filter on the path is not a
// response: it keeps the shape the view reads.
describe('a JSON path of the row an INSTEAD OF trigger returns', () => {
  const APP = `
const updated = supabase.from('s28_trigger_profiles').update({ data: { theme: 'blue' } }).eq('id', 1).select('data, theme:data->>theme, arrow:data->theme')
export type PathIsText = Expect<Equal<Data<typeof updated>[number]['theme'], string | null>>
export type PathIsNullable = Expect<Equal<null extends Data<typeof updated>[number]['arrow'] ? true : false, true>>
export type DocumentIsNullable = Expect<Equal<null extends Data<typeof updated>[number]['data'] ? true : false, true>>
const aggregated = supabase.from('s28_trigger_profiles').update({ data: { theme: 'blue' } }).eq('id', 1).select('best:data->>theme.max()')
export type AggregateIsText = Expect<Equal<Data<typeof aggregated>[number]['best'], string | null>>
// the view still reads what its query proves of the stored column
const read = supabase.from('s28_trigger_profiles').select('theme:data->>theme')
export type Read = Expect<Equal<Data<typeof read>, { theme: 'light' | 'dark' }[]>>
// a statement the trigger does not take, and a view with no trigger, keep what the column proves
const control = supabase.from('s28_plain_profiles').update({ data: { theme: 'dark' } }).eq('id', 1).select('theme:data->>theme')
export type Control = Expect<Equal<Data<typeof control>, { theme: 'light' | 'dark' }[]>>
const inserted = supabase.from('s28_plain_profiles').insert({ id: 1, data: { theme: 'dark' } }).select('theme:data->>theme')
export type ControlInserted = Expect<Equal<Data<typeof inserted>, { theme: 'light' | 'dark' }[]>>
// a filter on the path compares against the shape the view reads
const filtered = supabase.from('s28_trigger_profiles').update({ data: { theme: 'dark' } }).eq('data->>theme', 'light').select('id')
// @ts-expect-error the path is 'light' or 'dark' for a filter, whatever the trigger returns
supabase.from('s28_trigger_profiles').update({ data: { theme: 'dark' } }).eq('data->>theme', 'blue').select('id')
`
  it('is typed from the column the response is: its own, NULL, and no shape the query proves', async () => {
    expect(await rejected(APP, withThemeCheck(acquired, 's28_profiles'))).toEqual([])
  }, 180_000)
})

// A write to a view PostgreSQL updates by itself is rewritten to the view below it, and when an INSTEAD OF trigger takes
// that one, the response is the row the trigger returns: nothing the query of the view below proves holds of it. What
// the outer view enforces itself (a CHECK OPTION, which the returned row is checked against) still does, and a statement
// the trigger below does not take is written by PostgreSQL and keeps its proofs. `s28_outer_things` selects from the
// `s22_trigger_things` of migration 22, `s28_checked_things` is the same with `WHERE marker IS NOT NULL WITH CHECK
// OPTION`.
describe('a statement written through a view over a view an INSTEAD OF trigger takes', () => {
  const APP = `
// the trigger returns NEW, in which a column the application did not write is NULL
const inserted = supabase.from('s28_outer_things').insert({ id: 9204, label: 'outer' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s28_outer_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null; marker: number | null }[]>>
// two rewrites away
const deeper = supabase.from('s28_outer_outer_things').insert({ id: 9205, label: 'deeper' }).select('id, label, marker')
export type Deeper = Expect<Equal<Data<typeof deeper>, { id: number | null; label: string | null; marker: number | null }[]>>
// the trigger receives what the application writes, NULL included
supabase.from('s28_outer_things').insert({ id: null, label: null, marker: null })
// the outer view still reads what the query proves
const read = supabase.from('s28_outer_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// what the outer view enforces itself survives: the returned row is checked against its CHECK OPTION
const checked = supabase.from('s28_checked_things').insert({ id: 9206, label: 'checked', marker: 1 }).select('id, label, marker')
export type Checked = Expect<Equal<Data<typeof checked>, { id: number | null; label: string | null; marker: number }[]>>
// the statement the trigger below does not take keeps the proofs of the query, and the one it takes does not
const insertedOnInsert = supabase.from('s28_outer_insert_only_items').insert({ id: 1, name: 'a' }).select('id, name')
export type InsertOnInsertTrigger = Expect<Equal<Data<typeof insertedOnInsert>, { id: number | null; name: string | null }[]>>
const updatedOnInsert = supabase.from('s28_outer_insert_only_items').update({ name: 'b' }).eq('id', 1).select('id, name')
export type UpdateOnInsertTrigger = Expect<Equal<Data<typeof updatedOnInsert>, { id: number; name: string }[]>>
// no trigger below: PostgreSQL writes it and answers with the row of the query
const control = supabase.from('s28_outer_plain_things').insert({ label: 'a' }).select('id, label, marker')
export type Control = Expect<Equal<Data<typeof control>, { id: number; label: string; marker: number }[]>>
`
  it('answers with the wire type for the statement the trigger below takes, and keeps what the outer view proves', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// An INSTEAD OF trigger on a view outside the exposed schemas takes a write to the exposed view over it as well: the
// answer is the row the trigger returns, whatever schema the view the trigger is on belongs to. `s32_outer_private_things`
// selects from `s32_private.trigger_things`, which selects the constant `marker` and has triggers that return `NEW`.
describe('a view over a trigger view of a schema PostgREST does not expose', () => {
  const APP = `
// the trigger returns NEW, in which a column the application did not write is NULL
const inserted = supabase.from('s32_outer_private_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
// the trigger receives what the application writes, NULL included
supabase.from('s32_outer_private_things').insert({ id: null, label: null, marker: null })
// the outer view still reads what its query proves
const read = supabase.from('s32_outer_private_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// the control: the same chain with the trigger view in an exposed schema
const exposed = supabase.from('s28_outer_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Exposed = Expect<Equal<Data<typeof exposed>, { id: number | null; label: string | null; marker: number | null }[]>>
`
  it('answers with the wire type, as it does over a trigger view of an exposed schema', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A view PostgreSQL cannot update by itself does not inherit the statements of a trigger view it selects from: only a
// view it rewrites a write of to the view below does, and of that one the columns that pass through. `s32_thing_summary`
// aggregates the trigger view of migration 22, `s32_display_things` selects its columns and adds `upper(label)`.
describe('a view that PostgreSQL cannot update over a trigger view', () => {
  const APP = `
// an aggregate takes no write
// @ts-expect-error no write to an aggregate view is rewritten to the view below
supabase.from('s32_thing_summary').insert({ n: 1 })
// @ts-expect-error no write to an aggregate view is rewritten to the view below
supabase.from('s32_thing_summary').update({ n: 1 })
// the view that PostgreSQL updates takes the columns that pass through, NULL included, and answers as the trigger does
supabase.from('s32_display_things').insert({ id: null, label: null, marker: null })
supabase.from('s32_display_things').update({ id: null, label: null, marker: null })
const inserted = supabase.from('s32_display_things').insert({ id: 1, label: 'a' }).select('id, label')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null }[]>>
// an expression is no column a write can set
// @ts-expect-error display is an expression of the view
supabase.from('s32_display_things').insert({ id: 1, label: 'a', display: 'A' })
// @ts-expect-error display is an expression of the view
supabase.from('s32_display_things').update({ display: 'A' })
// the controls: the view the trigger is on takes its columns
supabase.from('s22_trigger_things').insert({ id: null, label: null, marker: null })
`
  it('takes no write, or the columns that pass through, and no more than the view PostgreSQL rewrites it to', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// Of the row a trigger takes, only a CHECK OPTION proves a column: a predicate without one is not looked at, so the
// response of the outer view over a trigger view is the trigger's, whether PostgreSQL can update the trigger view by
// itself or not. `s38_trigger_things` is a DISTINCT view (no write is rewritten past it) with triggers that return `NEW`
// and the constant `marker`; `s38_unchecked_things` and `s38_checked_things` select the rows with a `marker`, the second
// WITH CHECK OPTION.
describe('an outer predicate over a trigger view that PostgreSQL cannot update by itself', () => {
  const APP = `
// no CHECK OPTION: the trigger returns NEW, in which a column the application did not write is NULL, and the predicate does not reject it
const inserted = supabase.from('s38_unchecked_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s38_unchecked_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null; marker: number | null }[]>>
// the trigger receives what the application writes, NULL included
supabase.from('s38_unchecked_things').insert({ id: null, label: null, marker: null })
// a read goes through the queries, and the constant holds
const read = supabase.from('s38_unchecked_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// the control: the CHECK OPTION checks the returned row against the predicate
const checked = supabase.from('s38_checked_things').insert({ id: 1, label: 'a', marker: 1 }).select('id, label, marker')
export type Checked = Expect<Equal<Data<typeof checked>, { id: number | null; label: string | null; marker: number }[]>>
const checkedUpdated = supabase.from('s38_checked_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type CheckedUpdated = Expect<Equal<Data<typeof checkedUpdated>, { id: number | null; marker: number }[]>>
`
  it('answers with the wire type, and only a CHECK OPTION proves the response', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A view inherits what a trigger view below takes only when PostgreSQL rewrites a write to it through every layer on the
// way, and of each layer the columns that pass through. `s38_display_wrapper` selects every column of `s32_display_things`
// (itself over the trigger view of migration 22, with `display` an expression of `label`); `s38_guarded_plain_things`
// updates the plain view of migration 22, and a trigger view only its WHERE mentions.
describe('a view over a view over a trigger view, and a view only a predicate ties to one', () => {
  const APP = `
// the columns that pass through every layer are the trigger's, NULL included, and its response is the row it returns
supabase.from('s38_display_wrapper').insert({ id: null, label: null, marker: null })
supabase.from('s38_display_wrapper').update({ id: null, label: null, marker: null })
const inserted = supabase.from('s38_display_wrapper').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
// an expression of the layer in the middle is no column a write can set, however many views it passes through after that
// @ts-expect-error display is an expression of the view below
supabase.from('s38_display_wrapper').insert({ id: 1, label: 'a', display: 'A' })
// @ts-expect-error display is an expression of the view below
supabase.from('s38_display_wrapper').update({ display: 'A' })
// the trigger view of a predicate takes no write of this view: PostgreSQL updates the plain view below it by itself
const guarded = supabase.from('s38_guarded_plain_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Guarded = Expect<Equal<Data<typeof guarded>, { id: number; label: string; marker: number }[]>>
const guardedUpdated = supabase.from('s38_guarded_plain_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type GuardedUpdated = Expect<Equal<Data<typeof guardedUpdated>, { id: number; marker: number }[]>>
// @ts-expect-error marker is the constant of the plain view, which takes no write of it
supabase.from('s38_guarded_plain_things').insert({ id: 1, label: 'a', marker: 1 })
// @ts-expect-error label is NOT NULL in the table the views update
supabase.from('s38_guarded_plain_things').update({ label: null })
`
  it('takes the columns that pass through every layer, and a trigger no write is rewritten to grants nothing', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A CHECK OPTION on the view above a trigger is what the returned row is checked against: it proves a column of the
// response, and says nothing of what the trigger accepts. `s32_normalized_things` has a trigger that stores a `marker` of
// 1 where the write holds NULL, and `s32_checked_normalized_things` selects the rows with a `marker` WITH CHECK OPTION.
describe('a CHECK OPTION above an INSTEAD OF trigger', () => {
  const APP = `
// the trigger takes a NULL marker, and what it returns is never NULL
supabase.from('s32_checked_normalized_things').insert({ id: 1, label: 'a', marker: null })
supabase.from('s32_checked_normalized_things').update({ marker: null })
supabase.from('s32_checked_normalized_things').insert({ id: 1, label: 'a' })
const inserted = supabase.from('s32_checked_normalized_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number }[]>>
const updated = supabase.from('s32_checked_normalized_things').update({ label: 'b' }).eq('id', 1).select('marker')
export type Updated = Expect<Equal<Data<typeof updated>, { marker: number }[]>>
`
  it('proves the response and leaves the input of the trigger alone', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A relation union keeps the pairing of each member with the statement it is written by: the view with a trigger is
// looked up as the one the trigger answers, the other as the write PostgreSQL does itself.
describe('a union of a trigger view and a view PostgreSQL updates', () => {
  const APP = `
declare const flag: boolean
const inserted = supabase.from(flag ? 's22_trigger_things' : 's22_plain_things').insert({ id: 1, label: 'x' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>,
  ({ id: number | null; label: string | null; marker: number | null } | { id: number; label: string; marker: number })[]>>
const updated = supabase.from(flag ? 's22_plain_things' : 's22_trigger_things').update({ label: 'y' }).eq('id', 1).select('id, marker')
export type Updated = Expect<Equal<Data<typeof updated>,
  ({ id: number | null; marker: number | null } | { id: number; marker: number })[]>>
// the statement the trigger does not take is no member's trigger: both keep their proofs
const deleted = supabase.from(flag ? 's22_trigger_things' : 's22_plain_things').delete().eq('id', 1).select('id')
export type Deleted = Expect<Equal<Data<typeof deleted>[number]['id'], number>>
// a table next to a trigger view keeps what it proves
const withTable = supabase.from(flag ? 's22_trigger_things' : 's22_things').insert({ id: 1, label: 'x' }).select('id')
export type WithTable = Expect<Equal<Data<typeof withTable>, ({ id: number | null } | { id: number })[]>>
// the controls: each member alone
const alone = supabase.from('s22_plain_things').insert({ id: 1, label: 'x' }).select('id, marker')
export type Alone = Expect<Equal<Data<typeof alone>, { id: number; marker: number }[]>>
const triggerAlone = supabase.from('s22_trigger_things').insert({ id: 1, label: 'x' }).select('id, marker')
export type TriggerAlone = Expect<Equal<Data<typeof triggerAlone>, { id: number | null; marker: number | null }[]>>
`
  it('plans each member by the statement that answers it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A read applies the predicate of a view over a trigger view; only the row a write answers with escapes it. `marker` of
// `s40_trigger_things` is a CASE with no ELSE (NULL for an `id` that is not positive), and `s40_unchecked_things` keeps
// the rows with a `marker`, with no CHECK OPTION: its reads have a `marker`, and the response of the trigger below is
// whatever the trigger returns. `s40_nested_things` selects from it.
describe('the read predicate of a view over a trigger view with a marker that can be NULL', () => {
  const APP = `
// a read keeps the rows the predicate keeps, whatever the view below it makes NULL
const read = supabase.from('s40_unchecked_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
const nestedRead = supabase.from('s40_nested_things').select('id, label, marker')
export type NestedRead = Expect<Equal<Data<typeof nestedRead>, { id: number; label: string; marker: number }[]>>
// the response of a write is the row the trigger returns: the predicate is not looked at without a CHECK OPTION
const inserted = supabase.from('s40_unchecked_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s40_unchecked_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null; marker: number | null }[]>>
const nestedInserted = supabase.from('s40_nested_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type NestedInserted = Expect<Equal<Data<typeof nestedInserted>, { id: number | null; label: string | null; marker: number | null }[]>>
// the control: the view below the predicate reads the NULL its CASE makes
const below = supabase.from('s40_trigger_things').select('id, marker')
export type Below = Expect<Equal<Data<typeof below>, { id: number; marker: number | null }[]>>
`
  it('keeps the proofs of a read, and the response of a write stays the wire type', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  it('accepts a declaration that the marker is never NULL in a read, and leaves the response alone', async () => {
    const declared = `export type Overrides = {
  columns: {
    'public.s40_unchecked_things.marker': { read: { nullable: false }, reason: 'every row the predicate keeps has a marker' },
  }
}
`
    // the predicate proves what the declaration says: no conflict is reported, and a write still answers with NULL
    expect(await rejected(APP, acquired, declared)).toEqual([])
  }, 180_000)
})

// What a write to a view takes is the columns that pass through every layer down to the view with the trigger, in a layer
// of a schema PostgREST does not expose as well. `s40_outer_display` selects from `s40_private.display_things`, which
// adds `upper(label)` to the trigger view; `s40_outer_passthrough` selects from a private layer that adds nothing.
describe('a layer of a schema PostgREST does not expose between a view and a trigger view', () => {
  const APP = `
// a private layer that computes a column does not pass it to the trigger
// @ts-expect-error display is an expression of the private view below
supabase.from('s40_outer_display').insert({ id: 1, label: 'a', display: 'A' })
// @ts-expect-error display is an expression of the private view below
supabase.from('s40_outer_display').update({ display: 'A' })
// the columns that pass through are the trigger's, NULL included
supabase.from('s40_outer_display').insert({ id: null, label: null, marker: null })
supabase.from('s40_outer_display').update({ id: null, label: null, marker: null })
const inserted = supabase.from('s40_outer_display').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
// the control: a private layer that passes every column through
supabase.from('s40_outer_passthrough').insert({ id: null, label: null, marker: null })
supabase.from('s40_outer_passthrough').update({ id: null, label: null, marker: null })
const passed = supabase.from('s40_outer_passthrough').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Passed = Expect<Equal<Data<typeof passed>, { id: number | null; label: string | null; marker: number | null }[]>>
`
  it('takes the columns that pass through it, and no expression it computes', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// The same as migration 40 with `DISTINCT` removed from the trigger view, which PostgreSQL then updates by itself where
// no trigger takes the statement: a read still applies the predicate of the view over it, and a write answers without
// it, the trigger's row or PostgreSQL's own. `s43_noted` has no trigger anywhere.
describe('the read predicate of an unchecked view PostgreSQL updates by itself', () => {
  const APP = `
// a read keeps the rows the predicate keeps
const read = supabase.from('s43_unchecked_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// the statements the trigger takes answer with the row it returns
const inserted = supabase.from('s43_unchecked_things').insert({ id: 1, label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s43_unchecked_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null; marker: number | null }[]>>
// the control: no trigger, and no CHECK OPTION to refuse a row the predicate rejects
const noted = supabase.from('s43_noted').select('id, note')
export type Noted = Expect<Equal<Data<typeof noted>, { id: number; note: string }[]>>
// the predicate does not narrow what the write takes: the view accepts the NULL the read leaves out
supabase.from('s43_noted').insert({ id: 2, note: null })
supabase.from('s43_noted').update({ note: null })
const notedInserted = supabase.from('s43_noted').insert({ id: 1 }).select('id, note')
export type NotedInserted = Expect<Equal<Data<typeof notedInserted>, { id: number; note: string | null }[]>>
const notedUpdated = supabase.from('s43_noted').update({ note: null }).eq('id', 1).select('note')
export type NotedUpdated = Expect<Equal<Data<typeof notedUpdated>, { note: string | null }[]>>
`
  it('keeps the proofs of a read, and no write answers more than the database guarantees', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  it('accepts a declaration that the marker is never NULL in a read, and leaves the response alone', async () => {
    const declared = `export type Overrides = {
  columns: {
    'public.s43_unchecked_things.marker': { read: { nullable: false }, reason: 'every row the predicate keeps has a marker' },
    'public.s43_noted.note': { read: { nullable: false }, reason: 'the predicate keeps the rows with a note' },
  }
}
`
    expect(await rejected(APP, acquired, declared)).toEqual([])
  }, 180_000)
})

// A LOCAL CHECK OPTION enforces its own view's predicate only: the predicate of the unchecked view below it (`s43_noted`
// keeps the rows with a `note`) is bypassed by a write, so the row a write answers with can have none. Every surface a
// write answers through says the same: a bare select, a column list, and a select string. A CASCADED one does enforce
// the predicates below it, so the row a write through it answers with has a `note`, and every surface proves it.
describe('a CHECK OPTION over an unchecked view PostgreSQL updates by itself', () => {
  const APP = `
const localBare = supabase.from('s45_local_noted').insert({ id: 1, note: null }).select()
export type LocalBare = Expect<Equal<Data<typeof localBare>, { id: number; note: string | null }[]>>
const localColumns = supabase.from('s45_local_noted').insert({ id: 1, note: null }).select(['id', 'note'] as const)
export type LocalColumns = Expect<Equal<Data<typeof localColumns>, { id: number; note: string | null }[]>>
const localString = supabase.from('s45_local_noted').insert({ id: 1, note: null }).select('id, note')
export type LocalString = Expect<Equal<Data<typeof localString>, { id: number; note: string | null }[]>>
const localUpdated = supabase.from('s45_local_noted').update({ note: null }).eq('id', 1).select()
export type LocalUpdated = Expect<Equal<Data<typeof localUpdated>, { id: number; note: string | null }[]>>
// a read applies both predicates
const localRead = supabase.from('s45_local_noted').select()
export type LocalRead = Expect<Equal<Data<typeof localRead>, { id: number; note: string }[]>>
// CASCADED: the predicate of the view below is enforced too, and the same surfaces agree with each other
const cascadedBare = supabase.from('s45_cascaded_noted').insert({ id: 1, note: 'a' }).select()
export type CascadedBare = Expect<Equal<Data<typeof cascadedBare>, { id: number; note: string }[]>>
const cascadedColumns = supabase.from('s45_cascaded_noted').insert({ id: 1, note: 'a' }).select(['id', 'note'] as const)
export type CascadedColumns = Expect<Equal<Data<typeof cascadedColumns>, { id: number; note: string }[]>>
const cascadedString = supabase.from('s45_cascaded_noted').insert({ id: 1, note: 'a' }).select('id, note')
export type CascadedString = Expect<Equal<Data<typeof cascadedString>, { id: number; note: string }[]>>
// the control: the predicate is on the table below, and the CHECK OPTION enforces it
const checkedBare = supabase.from('s45_checked_noted').insert({ id: 1, note: 'a' }).select()
export type CheckedBare = Expect<Equal<Data<typeof checkedBare>, { id: number; note: string }[]>>
const checkedColumns = supabase.from('s45_checked_noted').insert({ id: 1, note: 'a' }).select(['id', 'note'] as const)
export type CheckedColumns = Expect<Equal<Data<typeof checkedColumns>, { id: number; note: string }[]>>
const checkedString = supabase.from('s45_checked_noted').insert({ id: 1, note: 'a' }).select('id, note')
export type CheckedString = Expect<Equal<Data<typeof checkedString>, { id: number; note: string }[]>>
`
  it('answers with the NULL the view below bypasses on every surface, and keeps the proofs of its own predicate', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

const capitalized = (name: string): string => name[0]!.toUpperCase() + name.slice(1)
/** The surfaces of a write through `view` (`id`, `note`) and what each answers with for `id` and `note` */
const answers = (
  name: string,
  view: string,
  note: string,
  update = true,
  id = 'number'
): string => {
  const type = capitalized(name)
  const surface = (suffix: string, call: string): string => `
const ${name}${suffix} = supabase.from('${view}')${call}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, { id: ${id}; note: ${note} }[]>>`
  return [
    surface('Bare', `.insert({ id: 1 }).select()`),
    surface('Columns', `.insert({ id: 1 }).select(['id', 'note'] as const)`),
    surface('String', `.insert({ id: 1 }).select('id, note')`),
    ...(update ? [surface('Updated', `.update({ id: 1 }).eq('id', 1).select()`)] : []),
  ].join('')
}

// What a write enforces is what the layers it is rewritten through say, not what the outermost view says: a CHECK OPTION
// enforces the predicate of its own view, a CASCADED one that of every view below it as well, and an option anywhere in
// the chain counts. An INSTEAD rule takes the write out of the chain and PostgreSQL drops every check option of the
// query, the ones above the rule too. The views are those of migration 47 over `s43_noted` (the rows with a `note`, no
// option), `s45_local_noted` and `s45_cascaded_noted`. The types of every surface a write answers through, and of the
// input it takes, follow the chain: a bare select, a column list, a select string, and the update of the same row.
describe('the CHECK OPTIONs along the write chain of a view', () => {
  /** What the statements take: a view that enforces the predicate refuses a row without a `note`, so the types do too */
  const takes = (view: string, refused: boolean, update = true): string => {
    const reason = '// @ts-expect-error the CHECK OPTION refuses a row without a note'
    const insert = `supabase.from('${view}').insert({ id: 1, note: null })`
    const updated = `supabase.from('${view}').update({ note: null })`
    return `
${refused ? `${reason}\n` : ''}${insert}${update ? `\n${refused ? `${reason}\n` : ''}${updated}` : ''}
`
  }
  const APP = [
    // LOCAL over CASCADED over unchecked: the option of the middle view enforces `s43_noted`
    answers('localOverCascaded', 's47_local_over_cascaded', 'string'),
    takes('s47_local_over_cascaded', true),
    // the control: nothing in LOCAL over LOCAL over unchecked reaches `s43_noted`
    answers('localOverLocal', 's47_local_over_local', 'string | null'),
    takes('s47_local_over_local', false),
    // CASCADED over LOCAL over unchecked, and over a layer with no option: the outer option reaches every layer
    answers('cascadedOverLocal', 's47_cascaded_over_local', 'string'),
    takes('s47_cascaded_over_local', true),
    answers('cascadedOverPlain', 's47_cascaded_over_plain', 'string'),
    takes('s47_cascaded_over_plain', true),
    // an INSTEAD rule takes the insert before any option is looked at: its own view's, and the one above it
    answers('ruled', 's47_ruled', 'string | null', false, 'number | null'),
    takes('s47_ruled', false, false),
    answers('overRuled', 's47_over_ruled', 'string | null', false, 'number | null'),
    takes('s47_over_ruled', false, false),
    // the control: no rule, the CASCADED option of the same view enforces `s43_noted`
    answers('cascaded', 's45_cascaded_noted', 'string'),
    takes('s45_cascaded_noted', true),
  ].join('')

  it('follows every option of the chain, and the rule that takes the write out of it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A declaration of what a view reads is a claim about the rows a read returns. The row a write answers with is one the
// view's predicates need not accept when its option does not enforce them: `s47_named_active_users` has a LOCAL option
// over `active_users`, whose predicate (the online users) the option does not enforce. The raw nullability of the row is
// the same in a read and in the write the database cannot prove either, so only the chain says the claim does not carry
// over to the write. The CASCADED view enforces the predicate, and keeps the claim.
describe('a declaration of what a view reads, over a view a write does not enforce', () => {
  const declared = `export type Overrides = {
  columns: {
    'public.s47_named_active_users.status': { read: { nullable: false }, reason: 'the view below keeps the online users' },
    'public.s47_named_active_users_cascaded.status': { read: { nullable: false }, reason: 'the view below keeps the online users' },
  }
}
`
  const APP = `
type Status = 'ONLINE' | 'OFFLINE'
// a read keeps the declaration
const read = supabase.from('s47_named_active_users').select('username, status')
export type Read = Expect<Equal<Data<typeof read>, { username: string; status: Status }[]>>
// the LOCAL option does not enforce the predicate of the view below: the write answers with what it stored
const localBare = supabase.from('s47_named_active_users').insert({ username: 'a', status: null }).select()
export type LocalBare = Expect<Equal<Data<typeof localBare>, { username: string; status: Status | null }[]>>
const localColumns = supabase.from('s47_named_active_users').insert({ username: 'a', status: null }).select(['username', 'status'] as const)
export type LocalColumns = Expect<Equal<Data<typeof localColumns>, { username: string; status: Status | null }[]>>
const localString = supabase.from('s47_named_active_users').insert({ username: 'a', status: null }).select('username, status')
export type LocalString = Expect<Equal<Data<typeof localString>, { username: string; status: Status | null }[]>>
const localUpdated = supabase.from('s47_named_active_users').update({ status: null }).eq('username', 'a').select('status')
export type LocalUpdated = Expect<Equal<Data<typeof localUpdated>, { status: Status | null }[]>>
// the control: CASCADED enforces it, so the claim holds of the write too
const cascadedRead = supabase.from('s47_named_active_users_cascaded').select('username, status')
export type CascadedRead = Expect<Equal<Data<typeof cascadedRead>, { username: string; status: Status }[]>>
const cascadedBare = supabase.from('s47_named_active_users_cascaded').insert({ username: 'a' }).select()
export type CascadedBare = Expect<Equal<Data<typeof cascadedBare>, { username: string; status: Status }[]>>
const cascadedString = supabase.from('s47_named_active_users_cascaded').insert({ username: 'a' }).select('username, status')
export type CascadedString = Expect<Equal<Data<typeof cascadedString>, { username: string; status: Status }[]>>
`
  it('is not claimed of the row a write answers with, and is where the option enforces the predicate', async () => {
    expect(await rejected(APP, acquired, declared)).toEqual([])
  }, 180_000)
})

// A layer an INSTEAD rule takes answers with what the rule returns, so nothing its definition reads constrains the row:
// not the view it selects from, and not the views under that one, whatever the shape of the definition. The views are
// those of migration 49 over `s43_noted` (the rows with a `note`, no option) and `s47_plain_noted`, with the UPDATE and
// the DELETE taken by a rule that does nothing so that the columns count as writable. A read keeps what the definition
// proves.
describe('the relations a view an INSTEAD rule takes reads', () => {
  const read = (name: string, view: string): string => `
const ${name}Read = supabase.from('${view}').select('id, note')
export type ${capitalized(name)}Read = Expect<Equal<Data<typeof ${name}Read>, { id: number; note: string }[]>>`
  const views: [name: string, view: string][] = [
    // a subquery in FROM: the shape of the reviewed repro
    ['subquery', 's49_ruled_subquery'],
    // the subquery reads a view over a view
    ['nested', 's49_ruled_nested'],
    ['join', 's49_ruled_join'],
    ['cte', 's49_ruled_cte'],
    ['union', 's49_ruled_union'],
    // a CASCADED option over such a view: the rule drops it with every other option of the query
    ['cascadedSubquery', 's49_cascaded_over_ruled_subquery'],
    ['cascadedJoin', 's49_cascaded_over_ruled_join'],
  ]
  const APP = [
    ...views.flatMap(([name, view]) => [
      answers(name, view, 'string | null', false, 'number | null'),
      `\nsupabase.from('${view}').insert({ id: 1, note: null })\n`,
      read(name, view),
    ]),
    // the control: a rule over a view that selects from one relation
    answers('ruled', 's47_ruled', 'string | null', false, 'number | null'),
    answers('overRuled', 's47_over_ruled', 'string | null', false, 'number | null'),
  ].join('')

  it('answers with the NULL the rule can store, on every surface, whatever shape the definition has', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// An INSTEAD OF trigger takes the write as a rule does, and answers with the row it returns: the definition of the view
// says nothing of that row, and the CHECK OPTION above the trigger checks it.
describe('the relations a view an INSTEAD OF trigger takes reads', () => {
  const APP = `
const inserted = supabase.from('s49_triggered_subquery').insert({ id: 1, note: 'a' }).select('id, note')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; note: string | null }[]>>
const updated = supabase.from('s49_triggered_subquery').update({ note: 'b' }).eq('id', 1).select('id, note')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null; note: string | null }[]>>
// the option of the view above checks the row the trigger returns: its predicate proves the id
const checked = supabase.from('s49_cascaded_over_triggered_subquery').insert({ id: 1, note: 'a' }).select('id, note')
export type Checked = Expect<Equal<Data<typeof checked>, { id: number; note: string | null }[]>>
// a read keeps what the definition proves
const read = supabase.from('s49_triggered_subquery').select('id, note')
export type Read = Expect<Equal<Data<typeof read>, { id: number; note: string }[]>>
`
  it('answers with the wire type, and keeps the proofs of the option above it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A layer PostgreSQL updates by itself bypasses a predicate only if it has one: its only row filter is its WHERE. A view
// that selects columns of a table has none, so a LOCAL option over it enforces the only predicate of the chain, and the
// declaration of what the view reads holds of what a write answers with. `s49_checked_online_users` is the reviewed
// repro: the predicate is the LOCAL option's own, over the projection `s49_user_columns` of `users`.
describe('a CHECK OPTION over a view without a predicate', () => {
  const declared = `export type Overrides = {
  columns: {
    'public.s49_checked_online_users.status': { read: { nullable: false }, reason: 'the option keeps the online users' },
    'public.s49_cascaded_named_users.status': { read: { nullable: false }, reason: 'every user has a status' },
    'public.s49_local_over_online_columns.status': { read: { nullable: false }, reason: 'the view below keeps the online users' },
    'public.s49_cascaded_over_online_columns.status': { read: { nullable: false }, reason: 'the view below keeps the online users' },
  }
}
`
  const surfaces = (name: string, view: string, status: string): string => `
const ${name}Bare = supabase.from('${view}').insert({ username: 'a' }).select()
export type ${capitalized(name)}Bare = Expect<Equal<Data<typeof ${name}Bare>, { username: string; status: ${status} }[]>>
const ${name}Columns = supabase.from('${view}').insert({ username: 'a' }).select(['username', 'status'] as const)
export type ${capitalized(name)}Columns = Expect<Equal<Data<typeof ${name}Columns>, { username: string; status: ${status} }[]>>
const ${name}String = supabase.from('${view}').insert({ username: 'a' }).select('username, status')
export type ${capitalized(name)}String = Expect<Equal<Data<typeof ${name}String>, { username: string; status: ${status} }[]>>
const ${name}Read = supabase.from('${view}').select('username, status')
export type ${capitalized(name)}Read = Expect<Equal<Data<typeof ${name}Read>, { username: string; status: Status }[]>>`
  const APP = `
type Status = 'ONLINE' | 'OFFLINE'
${[
  // LOCAL over a projection: the option's own predicate is the only one in the chain, and it is enforced
  surfaces('local', 's49_checked_online_users', 'Status'),
  // CASCADED over a projection: nothing to bypass either
  surfaces('cascaded', 's49_cascaded_named_users', 'Status'),
  // the controls: the projection selects from a view that keeps the online users, which only CASCADED enforces
  surfaces('localOverFiltering', 's49_local_over_online_columns', 'Status | null'),
  surfaces('cascadedOverFiltering', 's49_cascaded_over_online_columns', 'Status'),
].join('')}
`
  it('keeps the declaration where the chain bypasses no predicate, and drops it where one is bypassed', async () => {
    expect(await rejected(APP, acquired, declared)).toEqual([])
  }, 180_000)
})

// An interception of one statement is not one of the other: PostgreSQL asks whether the layer has a trigger for the event of
// the statement it rewrites (`view_has_instead_trigger`), and rewrites every other statement through the layer, down to
// whatever the chain holds below it, a rule that drops the check options of the query included. The views are those of
// migration 51, all over `s43_noted` (the rows with a `note`): the CASCADED option over each keeps the rows with a `note`,
// and what it enforces of a statement depends on where that statement is taken.
describe('a trigger for one statement over a rule, below a CHECK OPTION', () => {
  /** The surfaces of each statement of a write through `view` (`id`, `note`), and the row each answers with */
  const perStatement = (name: string, view: string, insert: string, update: string): string => {
    const type = capitalized(name)
    const surface = (suffix: string, call: string, row: string): string => `
const ${name}${suffix} = supabase.from('${view}')${call}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, ${row}[]>>`
    return [
      surface('InsertBare', `.insert({ id: 1 }).select()`, insert),
      surface('InsertColumns', `.insert({ id: 1 }).select(['id', 'note'] as const)`, insert),
      surface('InsertString', `.insert({ id: 1 }).select('id, note')`, insert),
      surface('UpdateBare', `.update({ id: 1 }).eq('id', 1).select()`, update),
      surface(
        'UpdateColumns',
        `.update({ id: 1 }).eq('id', 1).select(['id', 'note'] as const)`,
        update
      ),
      surface('UpdateString', `.update({ id: 1 }).eq('id', 1).select('id, note')`, update),
    ].join('')
  }
  /** What the statements accept of a `note`: the option refuses a NULL one only where it checks the row the write stores */
  const accepts = (view: string, insert: boolean, update: boolean): string => {
    const reason = '// @ts-expect-error the CHECK OPTION refuses a row without a note'
    return `
${insert ? '' : `${reason}\n`}supabase.from('${view}').insert({ id: 1, note: null })
${update ? '' : `${reason}\n`}supabase.from('${view}').update({ note: null })
`
  }
  const CHECKED = '{ id: number | null; note: string }'
  const RULED = '{ id: number | null; note: string | null }'
  const APP = [
    // the trigger takes the UPDATE, whose row the option checks. The INSERT is rewritten through the view to the INSERT rule
    // of `s47_ruled`, which drops the option and answers with its RETURNING list. Both statements are intercepted, so they
    // answer with the one row the interceptions return, and a rule among them drops the option for it
    perStatement('updateIntercepted', 's51_checked_over_update_intercepted', RULED, RULED),
    accepts('s51_checked_over_update_intercepted', true, true),
    // the reverse: the trigger takes the INSERT, the UPDATE is rewritten to the UPDATE rule
    perStatement('insertIntercepted', 's51_checked_over_insert_intercepted', RULED, RULED),
    accepts('s51_checked_over_insert_intercepted', true, true),
    // the controls: a trigger for both statements takes both, a rule for both takes both out of the chain ...
    perStatement('bothIntercepted', 's51_checked_over_both_intercepted', CHECKED, CHECKED),
    accepts('s51_checked_over_both_intercepted', true, true),
    perStatement('bothRuled', 's51_checked_over_both_ruled', RULED, RULED),
    accepts('s51_checked_over_both_ruled', true, true),
    // ... and where nothing intercepts, the option enforces the predicate of the chain for both
    perStatement(
      'plain',
      's51_checked_over_plain',
      '{ id: number; note: string }',
      '{ id: number; note: string }'
    ),
    accepts('s51_checked_over_plain', false, false),
  ].join('')

  it('answers each statement by what it is rewritten through, and not by what the other is taken at', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A DELETE a rule takes answers with the rule's RETURNING list, which PostgreSQL substitutes into the query, and a view above
// the rule composes its own RETURNING over it (`rewriteHandler.c`). The rule is free to return what the views it is on and
// below never hold: the rules of migration 53 return no note under a predicate that keeps the notes that have one. So the
// statement answers as an interception does, with the columns' own types, each NULL, and a predicate above it does not
// narrow the row it returns. A DELETE nothing takes removes rows the view reads and answers with them, and no CHECK OPTION
// applies to it: it keeps the narrow row of a view whose INSERT and UPDATE enforce every predicate.
describe('a DELETE an INSTEAD rule takes', () => {
  const NARROW = '{ id: number; note: string }'
  const TAKEN = '{ id: number | null; note: string | null }'
  /** The surfaces of a statement through `view` (`id`, `note`), and the row each answers with */
  const surfaces = (name: string, view: string, call: string, row: string): string => {
    const type = capitalized(name)
    const surface = (suffix: string, select: string): string => `
const ${name}${suffix} = supabase.from('${view}')${call}.${select}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, ${row}[]>>`
    return [
      surface('Bare', 'select()'),
      surface('Columns', `select(['id', 'note'] as const)`),
      surface('String', `select('id, note')`),
    ].join('')
  }
  const deleted = (name: string, view: string, row: string): string =>
    surfaces(name, view, `.delete().eq('id', 1)`, row)
  const APP = [
    // the rule is on the view
    deleted('ruledDelete', 's53_ruled_delete', TAKEN),
    // the rule is below it: the predicate above it is one of the rows removed, not of the row the rule returns, and a layer
    // without a predicate is no different
    deleted('overRuledDelete', 's53_over_ruled_delete', TAKEN),
    deleted('plainOverRuledDelete', 's53_plain_over_ruled_delete', TAKEN),
    deleted('overOverRuledDelete', 's53_over_over_ruled_delete', TAKEN),
    // the rule is on a table, whose note is NOT NULL: the DELETE of the table itself is taken by it, and so is the one of a
    // view over it
    deleted('archive', 's53_archive', TAKEN),
    deleted('overArchive', 's53_over_archive', TAKEN),
    // an INSERT trigger takes the INSERT, the UPDATE enforces the LOCAL option, a rule takes the DELETE
    deleted('checkedTriggerDelete', 's53_checked_trigger_notes', TAKEN),
    surfaces('checkedTriggerInsert', 's53_checked_trigger_notes', `.insert({ id: 1 })`, TAKEN),
    surfaces(
      'checkedTriggerUpdate',
      's53_checked_trigger_notes',
      `.update({ id: 1 }).eq('id', 1)`,
      NARROW
    ),
    // the controls: no rule, and the INSERT and UPDATE of the view enforce its predicate: the DELETE keeps the narrow row
    deleted('checkedDelete', 's53_checked_notes', NARROW),
    // an INSTEAD OF trigger for the DELETE answers with the row as the view reads it
    deleted('checkedDeleteTriggered', 's53_checked_delete_triggered', NARROW),
    // a rule for another statement is no rule for this one: the DELETE shares the ordinary write row, which the INSERT
    // rule's bypass widens in the note alone (a rule it takes would widen the id as well)
    deleted('insertRuled', 's53_insert_ruled', '{ id: number; note: string | null }'),
    deleted('overInsertRuled', 's53_over_insert_ruled', '{ id: number; note: string | null }'),
  ].join('')

  it('answers with the wire type wherever the rule is, and keeps the narrow row where none takes it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// The row an intercepted statement answers with replaces the stored one, so nothing the stored row proves is proved of it:
// every fact about the response is the interception's, the expressions computed over a column of it and the relationships it
// keys included. The objects are those of migrations 53 and 55; the rules return a NULL where the table says NOT NULL, no key
// where the foreign key says every row has one, and an object where a CHECK says the column holds a string.
describe('a planned cast of the row a DELETE an INSTEAD rule takes', () => {
  const APP = `
// the rule returns no note, which the table says is NOT NULL: the column and the cast of it are both NULL
const archive = supabase.from('s53_archive').delete().eq('id', 1).select('note, copy:note::text')
export type Archive = Expect<Equal<Data<typeof archive>, { note: string | null; copy: string | null }[]>>
const archiveOnly = supabase.from('s53_archive').delete().eq('id', 1).select('copy:note::text')
export type ArchiveOnly = Expect<Equal<Data<typeof archiveOnly>, { copy: string | null }[]>>
// a view over the table, and the rule on a view
const overArchive = supabase.from('s53_over_archive').delete().eq('id', 1).select('note, copy:note::text')
export type OverArchive = Expect<Equal<Data<typeof overArchive>, { note: string | null; copy: string | null }[]>>
const ruled = supabase.from('s53_ruled_delete').delete().eq('id', 1).select('note, copy:note::text')
export type Ruled = Expect<Equal<Data<typeof ruled>, { note: string | null; copy: string | null }[]>>
// the cast reads the key of the table: the rule returns the id of the row it removed, which is its own to say too
const key = supabase.from('s53_archive').delete().eq('id', 1).select('id, key:id::text')
export type Key = Expect<Equal<Data<typeof key>, { id: number | null; key: string | null }[]>>
// the controls: nothing takes the DELETE of a table whose key is NOT NULL, so the cast keeps its proof
const plain = supabase.from('s55_plain_orders').delete().eq('id', 1).select('account_id, key:account_id::text')
export type Plain = Expect<Equal<Data<typeof plain>, { account_id: number; key: string }[]>>
// ... and so does a read of the table the rule is on
const read = supabase.from('s53_archive').select('note, copy:note::text')
export type Read = Expect<Equal<Data<typeof read>, { note: string; copy: string }[]>>
`
  it('is NULL where the column it casts is: the row the rule returns, not the stored one, is its operand', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('an embed of the row a DELETE an INSTEAD rule takes', () => {
  const APP = `
// the rule returns no key, where the table says every row has one and the constraint is validated: PostgREST joins on the key
// of the response, so the embed is NULL
const orders = supabase.from('s55_orders').delete().eq('id', 1).select('account_id, s55_accounts(id)')
export type Orders = Expect<Equal<Data<typeof orders>, { account_id: number | null; s55_accounts: { id: number } | null }[]>>
const embedOnly = supabase.from('s55_orders').delete().eq('id', 1).select('s55_accounts(id)')
export type EmbedOnly = Expect<Equal<Data<typeof embedOnly>, { s55_accounts: { id: number } | null }[]>>
const spread = supabase.from('s55_orders').delete().eq('id', 1).select('...s55_accounts(id)')
export type Spread = Expect<Equal<Data<typeof spread>, { id: number | null }[]>>
// a row read inside the embed is an ordinary one, and its own key proves its target
const nested = supabase.from('s55_orders').delete().eq('id', 1).select('s55_accounts(id, s55_regions(id))')
export type Nested = Expect<Equal<Data<typeof nested>, { s55_accounts: { id: number; s55_regions: { id: number } } | null }[]>>
// the controls: a read of the same table, and a DELETE nothing takes, keep the proof
const read = supabase.from('s55_orders').select('account_id, s55_accounts(id)')
export type Read = Expect<Equal<Data<typeof read>, { account_id: number; s55_accounts: { id: number } }[]>>
const plain = supabase.from('s55_plain_orders').delete().eq('id', 1).select('account_id, s55_accounts(id)')
export type Plain = Expect<Equal<Data<typeof plain>, { account_id: number; s55_accounts: { id: number } }[]>>
`
  it('is NULL where the key of the response is: the proof of the stored key is not the response key', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a declaration about an embed of the row a DELETE an INSTEAD rule takes', () => {
  // both relationships hold for every stored row, which the declaration says: the account is present when its region is.
  // The rule returns no key, so the response row has no account whatever the stored one has (and a declaration about
  // the stored rows cannot say otherwise); the same declaration holds where the response is the stored row
  const OVERRIDES_TEXT = `export type Overrides = {
  embeds: [
    { origin: 'public.s55_orders', via: 's55_orders_account_id_fkey', target: 'public.s55_accounts', nullable: false, requires: [{ via: 's55_accounts_region_id_fkey', target: 'public.s55_regions' }], reason: 'every order has an account with a region' },
    { origin: 'public.s55_plain_orders', via: 's55_plain_orders_account_id_fkey', target: 'public.s55_accounts', nullable: false, requires: [{ via: 's55_accounts_region_id_fkey', target: 'public.s55_regions' }], reason: 'every order has an account with a region' },
  ]
}
`
  const APP = `
type Account = { id: number; s55_regions: { id: number } }
// the response of the rule: the key is the rule's, so the declaration about the stored rows removes nothing
const taken = supabase.from('s55_orders').delete().eq('id', 1).select('account_id, s55_accounts(id, s55_regions!inner(id))')
export type Taken = Expect<Equal<Data<typeof taken>, { account_id: number | null; s55_accounts: Account | null }[]>>
const takenOnly = supabase.from('s55_orders').delete().eq('id', 1).select('s55_accounts(id, s55_regions!inner(id))')
export type TakenOnly = Expect<Equal<Data<typeof takenOnly>, { s55_accounts: Account | null }[]>>
// the controls: the same declaration holds for a read of the table, and for a DELETE nothing takes
const read = supabase.from('s55_orders').select('account_id, s55_accounts(id, s55_regions!inner(id))')
export type Read = Expect<Equal<Data<typeof read>, { account_id: number; s55_accounts: Account }[]>>
const plain = supabase.from('s55_plain_orders').delete().eq('id', 1).select('account_id, s55_accounts(id, s55_regions!inner(id))')
export type Plain = Expect<Equal<Data<typeof plain>, { account_id: number; s55_accounts: Account }[]>>
`
  it('restores no presence on the response of the rule, and keeps it where the row is the stored one', async () => {
    expect(await rejected(APP, acquired, OVERRIDES_TEXT)).toEqual([])
  }, 180_000)
})

describe('the JSON of the row a DELETE an INSTEAD rule takes', () => {
  /** A CHECK that says the `data` of `table` holds a string (the test database has no JSON Schema extension) */
  const stringCheck = (table: string) => ({
    schema: 'public',
    table,
    constraint: `${table}_data_is_string`,
    definition: `CHECK (((data IS NULL) OR extensions.jsonb_matches_schema('{"type":"string"}'::json, data)))`,
    columns: ['data'],
    validated: true,
  })
  const withChecks = (): AcquiredSchema => ({
    ...acquired,
    supplementary: {
      ...acquired.supplementary,
      jsonSchemaChecks: [stringCheck('s55_jsoned'), stringCheck('s55_jsoned_plain')],
    },
  })
  const APP = `
import type { Json } from '@supabase/postgrest-js'
// the rule returns an object where the CHECK says the table holds a string: the column, a bare select, and a path through it
const column = supabase.from('s55_jsoned').delete().eq('id', 1).select('data')
export type Column = Expect<Equal<Data<typeof column>, { data: Json | null }[]>>
const bare = supabase.from('s55_jsoned').delete().eq('id', 1).select()
export type Bare = Expect<Equal<Data<typeof bare>, { id: number | null; data: Json | null }[]>>
const path = supabase.from('s55_jsoned').delete().eq('id', 1).select('deleted:data->deleted')
export type Path = Expect<Equal<Data<typeof path>, { deleted: Json | null }[]>>
// a view over the table
const viewed = supabase.from('s55_over_jsoned').delete().eq('id', 1).select('data')
export type Viewed = Expect<Equal<Data<typeof viewed>, { data: Json | null }[]>>
// the controls: a read of the table, and a DELETE nothing takes, keep the string the CHECK proves
const read = supabase.from('s55_jsoned').select('data')
export type Read = Expect<Equal<Data<typeof read>, { data: string | null }[]>>
const plain = supabase.from('s55_jsoned_plain').delete().eq('id', 1).select('data')
export type Plain = Expect<Equal<Data<typeof plain>, { data: string | null }[]>>
const plainBare = supabase.from('s55_jsoned_plain').delete().eq('id', 1).select()
export type PlainBare = Expect<Equal<Data<typeof plainBare>, { id: number; data: string | null }[]>>
`
  it('is not the type of the CHECK of the table: the rule returns what the CHECK never saw', async () => {
    expect(await rejected(APP, withChecks())).toEqual([])
  }, 180_000)
})

// A rule PostgreSQL does not fire in a normal session takes nothing (`pg_rewrite.ev_enabled`: 'O' and 'A' fire, 'D' never,
// 'R' only for the replica role), so the statement is its own. Migration 55 has the same rule on four tables: the origin
// default, enabled always, disabled, and replica only, each with a view over it.
describe('an INSTEAD rule that does not fire in a normal session', () => {
  const TAKEN = '{ id: number | null; note: string | null }'
  const NARROW = '{ id: number; note: string }'
  const deleted = (name: string, relation: string, row: string): string => {
    const type = capitalized(name)
    const surface = (suffix: string, select: string): string => `
const ${name}${suffix} = supabase.from('${relation}').delete().eq('id', 1).${select}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, ${row}[]>>`
    return [
      surface('Bare', 'select()'),
      surface('Columns', `select(['id', 'note'] as const)`),
      surface('String', `select('id, note')`),
    ].join('')
  }
  const APP = [
    // the rules that fire, and the views over them
    deleted('origin', 's55_archive_origin', TAKEN),
    deleted('always', 's55_archive_always', TAKEN),
    deleted('overOrigin', 's55_over_archive_origin', TAKEN),
    // the rules that do not: the DELETE removes the rows and answers with them
    deleted('disabled', 's55_archive_disabled', NARROW),
    deleted('replica', 's55_archive_replica', NARROW),
    deleted('overDisabled', 's55_over_archive_disabled', NARROW),
    deleted('overReplica', 's55_over_archive_replica', NARROW),
  ].join('')

  it('answers a DELETE with the row it removed, and a rule that fires with the rule', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  // The INSERT and UPDATE rules of `s55_stored_enabled` drop every check option of the query, the CASCADED one of the view
  // over it included. Those of `s55_stored_disabled` are disabled (INSERT) and replica-only (UPDATE): the option enforces
  // the predicate of the view (a `note`), on the input and on the row the write answers with.
  const refused = '// @ts-expect-error the CHECK OPTION refuses a row without a note'
  const WRITES = [
    answers('enabled', 's55_checked_over_enabled_rules', 'string | null', true, 'number | null'),
    answers('disabled', 's55_checked_over_disabled_rules', 'string'),
    `
supabase.from('s55_checked_over_enabled_rules').insert({ id: 1, note: null })
supabase.from('s55_checked_over_enabled_rules').update({ note: null })
${refused}
supabase.from('s55_checked_over_disabled_rules').insert({ id: 1, note: null })
${refused}
supabase.from('s55_checked_over_disabled_rules').update({ note: null })
`,
  ].join('')

  it('leaves the check options of the view above it in force, and a rule that fires drops them', async () => {
    expect(await rejected(WRITES)).toEqual([])
  }, 180_000)
})

// An INSERT or an UPDATE an INSTEAD rule takes is answered as a DELETE is: with the rule's RETURNING list, whatever the table
// says of its own rows, and each statement by its own rule (migration 56). The rules return a NULL where the tables say
// NOT NULL, and no key. A rule that does not fire in a normal session takes nothing (migration 55: disabled for the
// INSERT, replica-only for the UPDATE).
describe('an INSERT or an UPDATE an INSTEAD rule takes', () => {
  const TAKEN = '{ id: number | null; note: string | null }'
  const NARROW = '{ id: number; note: string }'
  const LOOSE = '{ id: number; note: string | null }'
  /** The surfaces of a statement on `relation` (`id`, `note`), and the row each answers with */
  const surfaces = (name: string, relation: string, call: string, row: string): string => {
    const type = capitalized(name)
    const surface = (suffix: string, select: string): string => `
const ${name}${suffix} = supabase.from('${relation}')${call}.${select}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, ${row}[]>>`
    return [
      surface('Bare', 'select()'),
      surface('Columns', `select(['id', 'note'] as const)`),
      surface('String', `select('id, note')`),
    ].join('')
  }
  const inserted = (name: string, relation: string, row: string): string =>
    surfaces(`${name}Inserted`, relation, `.insert({ id: 1, note: 'a' })`, row)
  const updated = (name: string, relation: string, row: string): string =>
    surfaces(`${name}Updated`, relation, `.update({ note: 'a' }).eq('id', 1)`, row)
  const deleted = (name: string, relation: string, row: string): string =>
    surfaces(`${name}Deleted`, relation, `.delete().eq('id', 1)`, row)
  const APP = [
    // the rules are on the table: both statements are the rules', and the DELETE is the table's own
    inserted('ruled', 's56_ruled', TAKEN),
    updated('ruled', 's56_ruled', TAKEN),
    deleted('ruled', 's56_ruled', NARROW),
    // a rule for one statement takes nothing of the other
    inserted('insertRuled', 's56_insert_ruled', TAKEN),
    updated('insertRuled', 's56_insert_ruled', NARROW),
    deleted('insertRuled', 's56_insert_ruled', NARROW),
    inserted('updateRuled', 's56_update_ruled', NARROW),
    updated('updateRuled', 's56_update_ruled', TAKEN),
    deleted('updateRuled', 's56_update_ruled', NARROW),
    // a rule enabled always fires as the default one does
    inserted('always', 's56_always', TAKEN),
    updated('always', 's56_always', TAKEN),
    // the rule is below the view, whether or not a layer has a predicate, and only for the statement it is for
    inserted('over', 's56_over_ruled', TAKEN),
    updated('over', 's56_over_ruled', TAKEN),
    inserted('overOver', 's56_over_over_ruled', TAKEN),
    updated('overOver', 's56_over_over_ruled', TAKEN),
    inserted('overInsertRuled', 's56_over_insert_ruled', TAKEN),
    updated('overInsertRuled', 's56_over_insert_ruled', NARROW),
    // the rule is on the view: a DELETE is rewritten to the table, which no rule takes
    inserted('ruleView', 's56_rule_view', TAKEN),
    updated('ruleView', 's56_rule_view', TAKEN),
    deleted('ruleView', 's56_rule_view', NARROW),
    // the controls: no rule, and a view only a predicate ties to the table with the rule, whose writes are rewritten to
    // `s56_plain`
    inserted('plain', 's56_plain', NARROW),
    updated('plain', 's56_plain', NARROW),
    inserted('readsRuled', 's56_reads_ruled', NARROW),
    updated('readsRuled', 's56_reads_ruled', NARROW),
    // a rule that fires, and rules that do not: disabled (INSERT) and replica-only (UPDATE)
    inserted('stored', 's55_stored_enabled', TAKEN),
    updated('stored', 's55_stored_enabled', TAKEN),
    inserted('disabled', 's55_stored_disabled', LOOSE),
    updated('disabled', 's55_stored_disabled', LOOSE),
  ].join('')

  it('answers with the rule that takes the statement, and keeps the row of the table for the ones none takes', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// An upsert is an INSERT that may update, and PostgREST makes it a plain INSERT when the target has no key to conflict on:
// it is typed by both statements. Each statement answers by what it is rewritten through (migration 51): the row a rule or
// a trigger returns. Where both are intercepted they answer with the one row the interceptions return, which a rule among
// them frees of the CHECK OPTION above, on every surface and whichever of the two statements the rule takes.
describe('an upsert whose statements are intercepted by a rule and by a trigger', () => {
  const RULED = '{ id: number | null; note: string | null }'
  const CHECKED = '{ id: number | null; note: string }'
  const upserted = (name: string, view: string, row: string): string => {
    const type = capitalized(name)
    const surface = (suffix: string, select: string): string => `
const ${name}${suffix} = supabase.from('${view}').upsert({ id: 1 }).${select}
export type ${type}${suffix} = Expect<Equal<Data<typeof ${name}${suffix}>, ${row}[]>>`
    return [
      surface('Bare', 'select()'),
      surface('Columns', `select(['id', 'note'] as const)`),
      surface('String', `select('id, note')`),
    ].join('')
  }
  const APP = [
    // the INSERT is rewritten to the rule, the UPDATE is taken by the trigger: the table has no key, so the upsert is an INSERT
    upserted('keyless', 's53_checked_over_keyless', RULED),
    upserted('updateIntercepted', 's51_checked_over_update_intercepted', RULED),
    // the reverse: the trigger takes the INSERT, the UPDATE is rewritten to the rule
    upserted('insertIntercepted', 's51_checked_over_insert_intercepted', RULED),
    // the controls: both statements are answered alike, and the response is that one
    upserted('bothIntercepted', 's51_checked_over_both_intercepted', CHECKED),
    upserted('bothRuled', 's51_checked_over_both_ruled', RULED),
    upserted('plain', 's51_checked_over_plain', '{ id: number; note: string }'),
  ].join('')

  it('answers with the row the interceptions return, and keeps the row of statements that answer alike', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// The walk behind the types above, read directly where a type cannot tell: a layer an INSTEAD OF trigger takes answers with
// the row the trigger returns, and the statement answers through a trace in which the trigger view is opaque, so the
// closure of what it reads is invisible in a consumer. The same walk over the chains of the tests above: the views a write
// does not enforce, and whether it bypasses anything.
describe('the views a write through a chain leaves unenforced', () => {
  const walk = async (
    name: string,
    ...statements: ('insert' | 'update' | 'delete')[]
  ): Promise<{ unenforced: string[]; bypass: boolean }> => {
    const all = [...acquired.supplementary.relations, ...acquired.supplementary.referencedRelations]
    const byKey = new Map(all.map((r) => [relationKey(r.schema, r.name), r]))
    const view = byKey.get(relationKey('public', name))!
    const targetOf = await createWriteTargets()
    const walks = []
    for (const statement of statements)
      walks.push(await writeEnforcement(view, byKey, targetOf, statement))
    const { unenforced, bypass } = anyOfEnforcements(walks)
    return { unenforced: [...unenforced].map((key) => key.replace(/^public\./, '')).sort(), bypass }
  }
  /** What a relation that answers both statements alike is asked: the union of the two walks */
  const enforcement = (name: string) => walk(name, 'insert', 'update')

  it('takes in everything a layer an INSTEAD rule or trigger takes reads, in any shape', async () => {
    expect(await enforcement('s49_ruled_subquery')).toEqual({
      unenforced: ['s43_noted', 's49_ruled_subquery'],
      bypass: true,
    })
    expect(await enforcement('s49_ruled_nested')).toEqual({
      unenforced: ['s43_noted', 's47_plain_noted', 's49_ruled_nested'],
      bypass: true,
    })
    expect(await enforcement('s49_ruled_join')).toEqual({
      unenforced: ['s43_noted', 's49_ruled_join'],
      bypass: true,
    })
    expect(await enforcement('s49_ruled_cte')).toEqual({
      unenforced: ['s43_noted', 's49_ruled_cte'],
      bypass: true,
    })
    expect(await enforcement('s49_ruled_union')).toEqual({
      unenforced: ['s43_noted', 's49_ruled_union'],
      bypass: true,
    })
    // the rule drops the CASCADED option above it
    expect(await enforcement('s49_cascaded_over_ruled_join')).toEqual({
      unenforced: ['s43_noted', 's49_cascaded_over_ruled_join', 's49_ruled_join'],
      bypass: true,
    })
    // the trigger takes the write at its own layer: the option above it checks what the trigger returns
    expect(await enforcement('s49_triggered_subquery')).toEqual({
      unenforced: ['s43_noted', 's49_triggered_subquery'],
      bypass: true,
    })
    expect(await enforcement('s49_cascaded_over_triggered_subquery')).toEqual({
      unenforced: ['s43_noted', 's49_triggered_subquery'],
      bypass: true,
    })
    // the control of migration 47: one relation, the same chain as before
    expect(await enforcement('s47_over_ruled')).toEqual({
      unenforced: ['s43_noted', 's47_over_ruled', 's47_ruled'],
      bypass: true,
    })
  })

  it('leaves a layer without a predicate out, and bypasses nothing where the options enforce the rest', async () => {
    // the only predicate of the chain is the LOCAL option's own, and a CASCADED option enforces all it finds
    expect(await enforcement('s49_checked_online_users')).toEqual({ unenforced: [], bypass: false })
    expect(await enforcement('s49_cascaded_named_users')).toEqual({ unenforced: [], bypass: false })
    expect(await enforcement('s49_cascaded_over_online_columns')).toEqual({
      unenforced: [],
      bypass: false,
    })
    // `active_users` keeps the online users: a LOCAL option over it bypasses it, through the layer without a predicate too
    expect(await enforcement('s49_local_over_online_columns')).toEqual({
      unenforced: ['active_users'],
      bypass: true,
    })
    expect(await enforcement('s47_named_active_users')).toEqual({
      unenforced: ['active_users'],
      bypass: true,
    })
  })

  // Each statement is walked on its own (migration 51): the layer a trigger takes one statement at is a layer the other
  // statement is rewritten through, so what lies below it (a rule that drops the option above) is as much part of the
  // chain of that statement as if the trigger was not there.
  it('walks past a trigger for the other statement, to the rule that drops the option above', async () => {
    // the INSERT: `s51_update_intercepted` has an UPDATE trigger only, so the rule of `s47_ruled` takes the INSERT and
    // the CASCADED option of the view above it is dropped, `note IS NOT NULL` with it
    expect(await walk('s51_checked_over_update_intercepted', 'insert')).toEqual({
      unenforced: ['s43_noted', 's47_ruled', 's51_checked_over_update_intercepted'],
      bypass: true,
    })
    // the UPDATE: the trigger takes it, the option above checks the row it returns, and what the trigger view reads is
    // not enforced
    expect(await walk('s51_checked_over_update_intercepted', 'update')).toEqual({
      unenforced: ['s43_noted', 's47_ruled', 's51_update_intercepted'],
      bypass: true,
    })
    // the reverse: the INSERT is taken at the trigger, the UPDATE rewritten to the UPDATE rule below
    expect(await walk('s51_checked_over_insert_intercepted', 'insert')).toEqual({
      unenforced: ['s43_noted', 's51_insert_intercepted', 's51_update_ruled'],
      bypass: true,
    })
    expect(await walk('s51_checked_over_insert_intercepted', 'update')).toEqual({
      unenforced: ['s43_noted', 's51_checked_over_insert_intercepted', 's51_update_ruled'],
      bypass: true,
    })
  })

  it('answers where one answer is consumed with what either statement leaves unenforced', async () => {
    expect(await enforcement('s51_checked_over_update_intercepted')).toEqual({
      unenforced: [
        's43_noted',
        's47_ruled',
        's51_checked_over_update_intercepted',
        's51_update_intercepted',
      ],
      bypass: true,
    })
    expect(await enforcement('s51_checked_over_insert_intercepted')).toEqual({
      unenforced: [
        's43_noted',
        's51_checked_over_insert_intercepted',
        's51_insert_intercepted',
        's51_update_ruled',
      ],
      bypass: true,
    })
  })

  it('leaves the statements alike where the interception is, and bypasses nothing where there is none', async () => {
    // a trigger for both statements takes both at the layer
    for (const statement of ['insert', 'update'] as const) {
      expect(await walk('s51_checked_over_both_intercepted', statement)).toEqual({
        unenforced: ['s43_noted', 's47_ruled', 's51_both_intercepted'],
        bypass: true,
      })
      // a rule for both drops the option from both
      expect(await walk('s51_checked_over_both_ruled', statement)).toEqual({
        unenforced: ['s43_noted', 's51_both_ruled', 's51_checked_over_both_ruled'],
        bypass: true,
      })
      // nothing intercepts: the CASCADED option enforces every predicate of the chain
      expect(await walk('s51_checked_over_plain', statement)).toEqual({
        unenforced: [],
        bypass: false,
      })
    }
  })

  // A DELETE stores no row, so no CHECK OPTION applies to it and nothing is bypassed unless a rule takes it (migration 53):
  // the rule answers with what it returns, so the view it is on and everything that view reads is unenforced, and so is the
  // predicate of every layer above it. A rule for another statement takes nothing of it.
  it('walks a DELETE to the rule that takes it, and bypasses nothing where none does', async () => {
    expect(await walk('s53_ruled_delete', 'delete')).toEqual({
      unenforced: ['s53_noted', 's53_ruled_delete'],
      bypass: true,
    })
    // a predicate above the rule is not enforced on what the rule returns; a layer without one has nothing to bypass
    expect(await walk('s53_over_ruled_delete', 'delete')).toEqual({
      unenforced: ['s53_noted', 's53_over_ruled_delete', 's53_ruled_delete'],
      bypass: true,
    })
    expect(await walk('s53_plain_over_ruled_delete', 'delete')).toEqual({
      unenforced: ['s53_noted', 's53_ruled_delete'],
      bypass: true,
    })
    expect(await walk('s53_over_over_ruled_delete', 'delete')).toEqual({
      unenforced: [
        's53_noted',
        's53_over_over_ruled_delete',
        's53_over_ruled_delete',
        's53_ruled_delete',
      ],
      bypass: true,
    })
    // the rule is on a table, which reads nothing
    expect(await walk('s53_over_archive', 'delete')).toEqual({
      unenforced: ['s53_over_archive'],
      bypass: true,
    })
    // the rule of a view that also has an INSERT trigger and a CHECK OPTION: that option does not matter to a DELETE
    expect(await walk('s53_checked_trigger_notes', 'delete')).toEqual({
      unenforced: ['s53_checked_trigger_notes'],
      bypass: true,
    })
    // the controls: no rule, or a rule for another statement, or an INSTEAD OF trigger for the DELETE itself, whose row is
    // the one the view reads
    for (const name of [
      's53_checked_notes',
      's53_checked_delete_triggered',
      's53_insert_ruled',
      's53_over_insert_ruled',
      's51_checked_over_both_ruled',
    ])
      expect(await walk(name, 'delete')).toEqual({ unenforced: [], bypass: false })
    // and the rule for the DELETE is no rule for the other statements
    expect(await walk('s53_over_ruled_delete', 'insert', 'update')).toEqual({
      unenforced: ['s53_noted', 's53_over_ruled_delete'],
      bypass: true,
    })
  })

  // Where the walk cannot see the chain (a layer outside the catalog), the acquired account of the rules below the view
  // says whether any is a DELETE rule: only then is the DELETE taken somewhere unseen.
  it('trusts the acquired account of the DELETE rules below a chain it cannot see', async () => {
    const all = [...acquired.supplementary.relations, ...acquired.supplementary.referencedRelations]
    const byKey = new Map(all.map((r) => [relationKey(r.schema, r.name), r]))
    const view = byKey.get(relationKey('public', 's53_over_ruled_delete'))!
    byKey.delete(relationKey('public', 's53_ruled_delete'))
    const targetOf = await createWriteTargets()
    expect(view.insteadRulesBelow.delete).toBe(true)
    const names = (set: ReadonlySet<string>) => [...set].map((key) => key.replace(/^public\./, ''))
    const seen = await writeEnforcement(view, byKey, targetOf, 'delete')
    expect({ unenforced: names(seen.unenforced), bypass: seen.bypass }).toEqual({
      unenforced: ['s53_over_ruled_delete'],
      bypass: true,
    })
    const none = await writeEnforcement(
      { ...view, insteadRulesBelow: { ...view.insteadRulesBelow, delete: false } },
      byKey,
      targetOf,
      'delete'
    )
    // the walk is blind either way, so it bypasses; what it does not claim is a predicate bypassed by a rule it was not told of
    expect({ unenforced: names(none.unenforced), bypass: none.bypass }).toEqual({
      unenforced: [],
      bypass: true,
    })
  })

  // The same for an INSERT and an UPDATE: a rule below voids the CASCADED option of the view above it, and the option
  // enforces the predicate where the account says there is none.
  it('trusts the acquired account of the INSERT and UPDATE rules below a chain it cannot see', async () => {
    const all = [...acquired.supplementary.relations, ...acquired.supplementary.referencedRelations]
    const byKey = new Map(all.map((r) => [relationKey(r.schema, r.name), r]))
    const view = byKey.get(relationKey('public', 's55_checked_over_enabled_rules'))!
    byKey.delete(relationKey('public', 's55_stored_enabled'))
    const targetOf = await createWriteTargets()
    const names = (set: ReadonlySet<string>) => [...set].map((key) => key.replace(/^public\./, ''))
    for (const statement of ['insert', 'update'] as const) {
      expect(view.insteadRulesBelow[statement]).toBe(true)
      const seen = await writeEnforcement(view, byKey, targetOf, statement)
      expect({ unenforced: names(seen.unenforced), bypass: seen.bypass }).toEqual({
        unenforced: ['s55_checked_over_enabled_rules'],
        bypass: true,
      })
      const none = await writeEnforcement(
        { ...view, insteadRulesBelow: { ...view.insteadRulesBelow, [statement]: false } },
        byKey,
        targetOf,
        statement
      )
      expect({ unenforced: names(none.unenforced), bypass: none.bypass }).toEqual({
        unenforced: [],
        bypass: true,
      })
    }
  })
})

// An INSTEAD rule receives the whole `NEW` row as an INSTEAD OF trigger does, a computed column of the view included, and
// PostgreSQL answers with the rule when a view has both (`RewriteQuery` looks for a trigger only when no unqualified rule
// took the statement). Which interception answers a statement is not which columns the statement forwards to it: a view
// above one hands on a column the rule receives as it hands on one the trigger does. `secret` is computed in every inner
// view of migration 60, and the outer views only forward it; PostgreSQL takes it in an INSERT where the inner view is
// taken at the INSERT, and in an UPDATE where it is taken at the UPDATE, whether the interception is a rule, a trigger or
// both, and in no other statement.
describe('a computed column a view above a rule and a trigger forwards', () => {
  const WIRE = '{ id: number | null; name: string | null; secret: string | null }[]'
  // a statement the interception takes accepts the column and answers with the row the rule returns: every column NULL-able
  const takes = (name: string, view: string, statement: 'insert' | 'update'): string => {
    const call =
      statement === 'insert'
        ? `.insert({ id: 1, name: 'n', secret: 's' })`
        : `.update({ secret: 's' }).eq('id', 1)`
    return `
const ${name} = supabase.from('${view}')${call}.select('id, name, secret')
export type ${capitalized(name)} = Expect<Equal<Data<typeof ${name}>, ${WIRE}>>`
  }
  // a statement nothing intercepts does not: PostgreSQL cannot update a column its query computes
  const leaves = (view: string, statement: 'insert' | 'update'): string =>
    statement === 'insert'
      ? `
// @ts-expect-error no rule and no trigger takes the INSERT of ${view}: a computed column is not one it writes
supabase.from('${view}').insert({ id: 1, name: 'n', secret: 's' })
supabase.from('${view}').insert({ id: 1, name: 'n' })`
      : `
// @ts-expect-error no rule and no trigger takes the UPDATE of ${view}: a computed column is not one it writes
supabase.from('${view}').update({ secret: 's' })
supabase.from('${view}').update({ name: 'n' })`
  const APP = [
    // F9: the rule and the trigger of the inner view take the INSERT, and the column the outer view forwards stays
    takes('insertBoth', 's60_outer_insert_both', 'insert'),
    leaves('s60_outer_insert_both', 'update'),
    // the same for the UPDATE. Its INSERT is no control here: a rule for the UPDATE makes `pg_column_is_updatable` true of the
    // computed column (the rule is the UPDATE, the view's own DELETE is automatic), the one flag the Insert shares, and
    // PostgreSQL refuses the column in the INSERT all the same
    takes('updateBoth', 's60_outer_update_both', 'update'),
    // the controls: the rule alone takes the column of its statement, and no other ...
    takes('insertRule', 's60_outer_insert_rule', 'insert'),
    leaves('s60_outer_insert_rule', 'update'),
    takes('updateRule', 's60_outer_update_rule', 'update'),
    // ... and so does the trigger alone (migration 24, whose outer view is migration 28's)
    takes('insertTrigger', 's28_outer_insert_only_items', 'insert'),
    leaves('s28_outer_insert_only_items', 'update'),
    takes('updateTrigger', 's60_outer_update_trigger', 'update'),
    leaves('s60_outer_update_trigger', 'insert'),
  ].join('')

  it('is taken in the statement the rule and the trigger take, as it is by either alone, and in no other', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// PostgreSQL does not rewrite a statement of a view to the table below when the view has a conditional INSTEAD rule for it:
// it refuses the statement, whether or not the row satisfies the rule's condition (`RewriteQuery`, "Views with
// conditional DO INSTEAD rules are not automatically updatable"). Only an INSTEAD OF trigger or an unconditional rule takes
// the statement, and either receives the whole `NEW` row, the computed column `secret` of migration 63 included. So a view
// whose only rule for a statement is conditional accepts no column of that statement, `secret` or any other, and a view
// above it forwards no computed column to it; the other statement of the same view is the database's own. A conditional rule
// beside a trigger, or beside an unconditional rule, changes nothing for the interception that takes the statement.
describe('a view whose only INSTEAD rule for a statement is conditional', () => {
  const APP = `
// the INSERT is refused: no column of it is written, the computed one least of all
// @ts-expect-error the only INSERT rule is conditional, and PostgreSQL refuses an INSERT of a view without a taker
supabase.from('s63_cond_insert').insert({ id: 1, name: 'n', secret: 's' })
// @ts-expect-error the same for an INSERT without the computed column
supabase.from('s63_cond_insert').insert({ id: 1, name: 'n' })
// the UPDATE of the view is the database's own, which cannot write a computed column
supabase.from('s63_cond_insert').update({ name: 'n' }).eq('id', 1)
// @ts-expect-error no rule and no trigger takes the UPDATE, and \`secret\` is computed
supabase.from('s63_cond_insert').update({ secret: 's' }).eq('id', 1)
// a view above it forwards no computed column to a rule that is not a taker
// @ts-expect-error the inner view refuses the INSERT, whichever column the outer one forwards
supabase.from('s63_outer_cond_insert').insert({ id: 1, name: 'n', secret: 's' })
// the UPDATE of the inner view is the database's own, and so is the one above it
supabase.from('s63_outer_cond_insert').update({ name: 'n' }).eq('id', 1)

// the mirror image: the UPDATE is refused, the INSERT is the database's own
supabase.from('s63_cond_update').insert({ id: 1, name: 'n' })
// @ts-expect-error the only UPDATE rule is conditional, and PostgreSQL refuses an UPDATE of a view without a taker
supabase.from('s63_cond_update').update({ name: 'n' }).eq('id', 1)
// @ts-expect-error the same for the computed column
supabase.from('s63_cond_update').update({ secret: 's' }).eq('id', 1)

// the controls: an INSTEAD OF trigger takes the INSERT whatever the conditional rule beside it does ...
supabase.from('s63_cond_trigger').insert({ id: 1, name: 'n', secret: 's' })
supabase.from('s63_outer_cond_trigger').insert({ id: 1, name: 'n', secret: 's' })
// ... and so does an unconditional rule
supabase.from('s63_cond_both').insert({ id: 1, name: 'n', secret: 's' })
supabase.from('s63_outer_cond_both').insert({ id: 1, name: 'n', secret: 's' })
`
  it('takes no column of the statement, and a view above it forwards none to it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

// A statement a view refuses itself never reaches the view below: PostgreSQL stops at the refusal, so an INSTEAD OF trigger
// there takes nothing of it. `s65_outer_update_refused` forwards the view of migration 24 (an INSTEAD OF UPDATE trigger,
// `secret` computed) and has a conditional UPDATE rule of its own: its UPDATE is refused and the trigger is out of reach, so
// the UPDATE is not offered and neither is the computed column. Its INSERT is the database's own. The control is the same
// forwarding view without the rule, whose UPDATE the trigger takes.
describe('a view that refuses a statement above a view whose trigger would take it', () => {
  const APP = `
// @ts-expect-error the UPDATE is refused by the view itself, whichever column the trigger below would take
supabase.from('s65_outer_update_refused').update({ secret: 's' }).eq('id', 1)
// @ts-expect-error the same for a column the database could write
supabase.from('s65_outer_update_refused').update({ name: 'n' }).eq('id', 1)
// the INSERT is the database's own, and it cannot write a computed column
supabase.from('s65_outer_update_refused').insert({ id: 1, name: 'n' })
// @ts-expect-error no rule and no trigger takes the INSERT, and \`secret\` is computed
supabase.from('s65_outer_update_refused').insert({ id: 1, name: 'n', secret: 's' })
// the control: without the rule the trigger below takes the UPDATE and receives the computed column
supabase.from('s60_outer_update_trigger').update({ secret: 's' }).eq('id', 1)
`
  it('is not offered the UPDATE, the computed column included', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
