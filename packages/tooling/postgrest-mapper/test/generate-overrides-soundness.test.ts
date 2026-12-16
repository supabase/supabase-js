import { generateDeclarations, type AcquiredSchema } from '../src'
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
async function rejected(overrides: string, app: string): Promise<string[]> {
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
  expect(result.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([])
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
