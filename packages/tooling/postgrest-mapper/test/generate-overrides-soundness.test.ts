import { generateDeclarations, type AcquiredSchema } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// A declaration of the overrides file is a claim about what the data is, and a claim removes a null or narrows a
// value only where the query and the function bodies behind it cannot put the null back. Every case here has a user
// declaration that would remove a null that something else introduces, and the generated declarations are read the
// way an application reads them: a consumer program through the real postgrest-js types.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
/** Whether the type is the narrowed value of a claim, \`{ interval: string }[]\`, and not the \`Json\` of the column */
export type Narrowed<X> = [X] extends [{ interval: string }[]] ? true : false
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect, Narrowed } from './helpers'
declare const supabase: PostgrestClient
`

/**
 * The names of the `export type Name = Expect<...>` assertions of `app` that the program of a consumer built from the
 * declarations the generator makes for `app` and `overrides` rejects, and the other errors of the program
 */
async function rejected(overrides: string, app: string, warned: string[] = []): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: overrides })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  expect(result.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual(warned)
  const text = result.text.replaceAll(
    /import\('[^']*supabase\.overrides\.js'\)/g,
    "import('./supabase.overrides.js')"
  )
  const checked = typecheckConsumer({
    files: {
      'db.d.ts': text,
      'supabase.overrides.ts': overrides,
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

describe('soundness: a JSON path under an aggregate that has no row to read', () => {
  // `min` and `max` of nothing are NULL, whatever the path walked and the claim made about the column it starts at
  const OVERRIDES_TEXT = `export type Overrides = {
  columns: {
    'public.users.data': { read: { value: { theme: 'light' | 'dark' }, nullable: false }, reason: 'r' },
  }
  functions: {
    'public.fc_org_profile(public.fc_orgs)': { returns: { value: { plan: 'free' | 'pro' }, nullable: false }, reason: 'r' },
    'public.users_payload_and_name()': { returns: { fields: { payload: { value: { kind: 'a' | 'b' }, nullable: false } } }, reason: 'r' },
  }
}
`
  const APP = `
const plain = supabase.from('users').select('latest:data->>theme.max()')
export type Plain = Expect<Equal<Data<typeof plain>, { latest: 'light' | 'dark' | null }[]>>
const plainMin = supabase.from('users').select('first:data->>theme.min()')
export type PlainMin = Expect<Equal<Data<typeof plainMin>, { first: 'light' | 'dark' | null }[]>>
const computed = supabase.from('fc_orgs').select('latest:fc_org_profile->>plan.max()')
export type Computed = Expect<Equal<Data<typeof computed>, { latest: 'free' | 'pro' | null }[]>>
const rpc = supabase.rpc('users_payload_and_name').select('latest:payload->>kind.max()')
export type Rpc = Expect<Equal<Data<typeof rpc>, { latest: 'a' | 'b' | null }[]>>
// the path of a row that exists keeps the claim
const row = supabase.from('users').select('theme:data->>theme')
export type Row = Expect<Equal<Data<typeof row>, { theme: 'light' | 'dark' }[]>>
`
  it('keeps the empty-input null after the path of a plain column, a computed field and an RPC output', async () => {
    expect(await rejected(OVERRIDES_TEXT, APP)).toEqual([])
  }, 180_000)
})

describe('soundness: an empty !inner() embed still joins its parent', () => {
  // `channels` is the embed of `messages` the declaration says is present when its `channel_details` is, and the
  // select asks for the details with `!inner()`: an inner join, whatever columns it outputs, filters the channel out
  const OVERRIDES_TEXT = `export type Overrides = {
  embeds: [
    { origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }], reason: 'r' },
    { origin: 'public.fc_projects', via: 'fc_projects_org_id_fkey', target: 'public.fc_orgs', nullable: false, requires: [{ via: 'public.fc_billing_subscriptions(public.fc_orgs)', target: 'public.fc_billing_subscriptions' }], reason: 'r' },
  ]
}
`
  const APP = `
const empty = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner())').eq('channel.details.id', -1)
export type Empty = Expect<Equal<Data<typeof empty>, { id: number; channel: { id: number } | null }[]>>
const filled = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner(id))').eq('channel.details.id', -1)
export type Filled = Expect<Equal<Data<typeof filled>, { id: number; channel: { id: number; details: { id: number } } | null }[]>>
const unfiltered = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner())')
export type Unfiltered = Expect<Equal<Data<typeof unfiltered>, { id: number; channel: { id: number } }[]>>
// the required descendant is a computed relationship
const computedEmpty = supabase.from('fc_projects').select('id, org:fc_orgs(id, subs:fc_billing_subscriptions!inner())').eq('org.subs.id', -1)
export type ComputedEmpty = Expect<Equal<Data<typeof computedEmpty>, { id: number; org: { id: number } | null }[]>>
const computedUnfiltered = supabase.from('fc_projects').select('id, org:fc_orgs(id, subs:fc_billing_subscriptions!inner())')
export type ComputedUnfiltered = Expect<Equal<Data<typeof computedUnfiltered>, { id: number; org: { id: number } }[]>>
// a descendant the declaration does not require
const other = supabase.from('messages').select('id, channel:channels(id, other:channel_details(id))')
export type Other = Expect<Equal<Data<typeof other>, { id: number; channel: { id: number; other: { id: number } | null } }[]>>
`
  it('keeps the join of an embed with no output when the declaration requires the descendant', async () => {
    expect(await rejected(OVERRIDES_TEXT, APP)).toEqual([])
  }, 180_000)
})

describe('soundness: a relationship guarantee reaches the rows of a function only through its body', () => {
  // the declaration is about `messages.channel_id`, and the rows of a function that returns messages are the
  // messages of its body: a join there drops the messages the guarantee is about, a body nothing is known of may
  // return any row of the type
  const OVERRIDES_TEXT = `export type Overrides = {
  embeds: [
    { origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }], reason: 'r' },
  ]
}
`
  const APP = `
type Details = { id: number; details: { id: number } }
const joined = supabase.from('users').select('username, claim_joined_messages(id, channel:channels(id, details:channel_details!inner(id)))')
export type Joined = Expect<Equal<Data<typeof joined>[number]['claim_joined_messages'][number]['channel'], Details | null>>
const untraced = supabase.from('users').select('username, claim_untraced_messages(id, channel:channels(id, details:channel_details!inner(id)))')
export type Untraced = Expect<Equal<Data<typeof untraced>[number]['claim_untraced_messages'][number]['channel'], Details | null>>
// the body is traced and returns the table rows unchanged
const traced = supabase.from('users').select('username, get_messages(id, channel:channels(id, details:channel_details!inner(id)))')
export type Traced = Expect<Equal<Data<typeof traced>[number]['get_messages'][number]['channel'], Details>>
const rpcTraced = supabase.rpc('get_messages_by_username', { search_username: 'x' }).select('id, channel:channels(id, details:channel_details!inner(id))')
export type RpcTraced = Expect<Equal<Data<typeof rpcTraced>[number]['channel'], Details>>
const rpcUntraced = supabase.rpc('s14_untraced_messages', { search_username: 'x' }).select('id, channel:channels(id, details:channel_details!inner(id))')
export type RpcUntraced = Expect<Equal<Data<typeof rpcUntraced>[number]['channel'], Details | null>>
// a table is not a function
const table = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner(id))')
export type Table = Expect<Equal<Data<typeof table>[number]['channel'], Details>>
`
  it('applies it to traced bodies and tables, not to a join or a body nothing is known of', async () => {
    expect(await rejected(OVERRIDES_TEXT, APP)).toEqual([])
  }, 180_000)
})

describe('soundness: a function field claim respects the null a join of its body adds', () => {
  // the same declaration about `message` for three bodies: one that outer joins the column's table (a missed refusal: the
  // query makes that null, and a join has no certificate), one that does not and one nothing is known of (both kept)
  const KEPT_TEXT = `export type Overrides = {
  functions: {
    'public.get_messages(public.users)': { returns: { fields: { message: { nullable: false } } }, reason: 'r' },
    'public.claim_untraced_messages(public.users)': { returns: { fields: { message: { nullable: false } } }, reason: 'r' },
  }
}
`
  const APP = `
const joined = supabase.from('users').select('username, claim_joined_messages(id, message)')
export type Joined = Expect<Equal<Data<typeof joined>[number]['claim_joined_messages'][number]['message'], string | null>>
const traced = supabase.from('users').select('username, get_messages(id, message)')
export type Traced = Expect<Equal<Data<typeof traced>[number]['get_messages'][number]['message'], string>>
const untraced = supabase.from('users').select('username, claim_untraced_messages(id, message)')
export type Untraced = Expect<Equal<Data<typeof untraced>[number]['claim_untraced_messages'][number]['message'], string>>
type Returned = SupabaseDatabase['public']['Functions']['claim_joined_messages']['Returns'][number]
export type JoinedReturns = Expect<Equal<Returned['message'], string | null>>
`
  it('removes the null nothing proves, and keeps the null of an outer join', async () => {
    expect(await rejected(KEPT_TEXT, APP)).toEqual([])
  }, 180_000)

  it.each([
    ['nullable only', '{ nullable: false }', 'string'],
    // a declared value prints as a reference to the overrides file
    [
      'a value as well',
      "{ value: 'a' | 'b', nullable: false }",
      "import\\(.*\\)\\.Overrides.*\\['message'\\]\\['value'\\]",
    ],
  ])(
    'accepts nullable: false over the null the outer join makes (%s), a missed refusal',
    async (_name, field, narrowed) => {
      const overrides = `export type Overrides = {
  functions: {
    'public.claim_joined_messages(public.users)': { returns: { fields: { message: ${field} } }, reason: 'r' },
  }
}
`
      const p = await createTempProject(acquired, { 'src/app.ts': PRELUDE, [OVERRIDES]: overrides })
      let result
      try {
        result = await generateDeclarations({
          configFileName: p.configFileName,
          options: {
            ...p.options,
            defaultSchema: 'public',
            unplanned: 'error',
            overrides: OVERRIDES,
          },
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
      } finally {
        p.remove()
      }
      // missed refusal (outside the refusal grammar): the certifier reads no join, so the NULL of the outer join is no
      // certificate, and the declaration narrows the generated type
      const conflicts = result.diagnostics.filter(
        (d) => d.code === DiagnosticCode.OverridesConflict
      )
      expect(conflicts).toEqual([])
      expect(result.diagnostics).toEqual([])
      expect(result.text).toMatch(
        new RegExp(`claim_joined_messages: \\{[\\s\\S]*?message: ${narrowed}\n`)
      )
    },
    180_000
  )
})

describe('soundness: the response of a write to a view is not what the view reads', () => {
  // `active_users` keeps the users that are online and takes writes without a CHECK OPTION: the row a write leaves
  // behind need not satisfy the query of the view, so a claim that holds for what the view reads says nothing of it
  const WRITES = `
const updated = supabase.from('active_users').update({ status: null }).eq('username', 'ada').select('status')
const updatedStar = supabase.from('active_users').update({ status: null }).eq('username', 'ada').select('*')
const updatedBare = supabase.from('active_users').update({ status: null }).eq('username', 'ada').select()
const updatedPath = supabase.from('active_users').update({ status: null }).eq('username', 'ada').select('theme:data->>theme')
const inserted = supabase.from('active_users').insert({ username: 'x' }).select('status')
const upserted = supabase.from('active_users').upsert({ username: 'x' }).select('status')
const deleted = supabase.from('active_users').delete().eq('username', 'ada').select('status')
`
  const VIEW_CLAIMS = `export type Overrides = {
  columns: {
    'public.active_users.status': { read: { nullable: false }, reason: 'r' },
    'public.active_users.data': { read: { value: { theme: 'light' | 'dark' }, nullable: false }, reason: 'r' },
    'public.users.status': { read: { nullable: false }, reason: 'r' },
  }
}
`
  const APP = `${WRITES}
// reading the view is what the claims are about
const read = supabase.from('active_users').select('status')
export type Read = Expect<Equal<Data<typeof read>, { status: 'ONLINE' | 'OFFLINE' }[]>>
const readStar = supabase.from('active_users').select('*')
export type ReadStar = Expect<Equal<Data<typeof readStar>[number]['status'], 'ONLINE' | 'OFFLINE'>>
const readPath = supabase.from('active_users').select('theme:data->>theme')
export type ReadPath = Expect<Equal<Data<typeof readPath>, { theme: 'light' | 'dark' }[]>>
export type Updated = Expect<Equal<Data<typeof updated>, { status: 'ONLINE' | 'OFFLINE' | null }[]>>
export type UpdatedStar = Expect<Equal<Data<typeof updatedStar>[number]['status'], 'ONLINE' | 'OFFLINE' | null>>
export type UpdatedBare = Expect<Equal<Data<typeof updatedBare>[number]['status'], 'ONLINE' | 'OFFLINE' | null>>
export type UpdatedPath = Expect<Equal<Data<typeof updatedPath>, { theme: string | null }[]>>
export type Inserted = Expect<Equal<Data<typeof inserted>, { status: 'ONLINE' | 'OFFLINE' | null }[]>>
export type Upserted = Expect<Equal<Data<typeof upserted>, { status: 'ONLINE' | 'OFFLINE' | null }[]>>
export type Deleted = Expect<Equal<Data<typeof deleted>, { status: 'ONLINE' | 'OFFLINE' | null }[]>>
// a write to the table the view is over answers with what holds for the table
const table = supabase.from('users').update({ status: 'ONLINE' }).eq('username', 'ada').select('status')
export type Table = Expect<Equal<Data<typeof table>, { status: 'ONLINE' | 'OFFLINE' }[]>>
`
  it('answers a write to the view without the claims about what the view reads, and a write to the table with its own', async () => {
    expect(await rejected(VIEW_CLAIMS, APP)).toEqual([])
  }, 180_000)
})

describe('soundness: a claim about a view reaches the rows of a function that reads the view', () => {
  // the stored column behind a view is the same column, but the rows of a function that bypasses the view need not
  // satisfy what the view says: the claim is about the view
  const OVERRIDES_TEXT = `export type Overrides = {
  columns: {
    'public.active_users.status': { read: { nullable: false }, reason: 'r' },
    'public.s14_subscriptions.price_intervals': { read: { value: { interval: string }[], nullable: false }, reason: 'r' },
  }
}
`
  const APP = `
const activeThrough = supabase.rpc('s14_active_through_view').select('username, status')
export type ActiveThrough = Expect<Equal<Data<typeof activeThrough>, { username: string; status: 'ONLINE' | 'OFFLINE' }[]>>
const activeBypassing = supabase.rpc('s14_active_bypassing_view').select('username, status')
export type ActiveBypassing = Expect<Equal<Data<typeof activeBypassing>, { username: string; status: 'ONLINE' | 'OFFLINE' | null }[]>>
const via = supabase.from('s14_orgs').select('id, s14_via_view(id, price_intervals)')
export type Via = Expect<Equal<Narrowed<Data<typeof via>[number]['s14_via_view'][number]['price_intervals']>, true>>
const bypassing = supabase.from('s14_orgs').select('id, s14_bypassing_view(id, price_intervals)')
export type Bypassing = Expect<Equal<Narrowed<Data<typeof bypassing>[number]['s14_bypassing_view'][number]['price_intervals']>, false>>
const mixed = supabase.from('s14_orgs').select('id, s14_through_and_bypassing_view(id, price_intervals)')
export type Mixed = Expect<Equal<Narrowed<Data<typeof mixed>[number]['s14_through_and_bypassing_view'][number]['price_intervals']>, false>>
`
  it('applies it to a function that reads the view and not to one that bypasses it', async () => {
    expect(await rejected(OVERRIDES_TEXT, APP)).toEqual([])
  }, 180_000)
})

describe('soundness: a claim about a view column that is an expression reaches the rows of a function that reads it', () => {
  // `s14_things_view.tier` is `meta->>'tier'` of the stored column: nothing the view passes through, but still the
  // column of the view, so the claim about it holds for the rows of a function that reads the view and for no other
  const OVERRIDES_TEXT = `export type Overrides = {
  columns: {
    'public.s14_things_view.tier': { read: { value: 'a' | 'b' }, reason: 'r' },
  }
}
`
  const APP = `
const direct = supabase.from('s14_things_view').select('tier')
export type Direct = Expect<Equal<Data<typeof direct>, { tier: 'a' | 'b' | null }[]>>
const via = supabase.from('s14_parents').select('id, s14_thing_via_view(tier)')
export type Via = Expect<Equal<NonNullable<Data<typeof via>[number]['s14_thing_via_view']>['tier'], 'a' | 'b' | null>>
const coalesced = supabase.from('s14_parents').select('id, s14_thing_via_view_coalesced(tier)')
export type Coalesced = Expect<Equal<NonNullable<Data<typeof coalesced>[number]['s14_thing_via_view_coalesced']>['tier'], string>>
const bypassing = supabase.from('s14_parents').select('id, s14_thing_bypassing_view(tier)')
export type Bypassing = Expect<Equal<NonNullable<Data<typeof bypassing>[number]['s14_thing_bypassing_view']>['tier'], string | null>>
`
  it('carries the claim through the view, drops it when the function changes the column or bypasses the view', async () => {
    expect(await rejected(OVERRIDES_TEXT, APP)).toEqual([])
  }, 180_000)
})
