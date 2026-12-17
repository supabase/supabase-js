import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const DECLARED = `export type Overrides = {
  columns: {
    'public.users.status': { read: { nullable: false }, reason: 'every user has a status' },
    'public.messages.message': { read: { value: 'a' | 'b' }, reason: 'message is one of two words' },
  }
}
`

// Each select names a way a declaration can reach, or fail to reach, the members the output keeps.
const SOURCE = `
supabase.from('users').select('status')
supabase.from('users').select('x:status, y:status')
supabase.from('users').select('x:status, x:username')
supabase.from('users').select('username, messages(message, id)')
supabase.from('users').select('username, messages(m:message, m:id)')
supabase.from('users').select('username, m:messages(message), m:messages(id)')
supabase.rpc('get_username_and_status', { name_param: 'x' }).select('x:status, y:status')
supabase.rpc('get_username_and_status', { name_param: 'x' }).select('x:status, x:username')
`

let generated: GenerateDeclarationsResult
beforeAll(async () => {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: DECLARED })
  try {
    generated = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}, 180_000)

const manifest = () => JSON.parse(generated.overrides!.manifest.text)

/** Where the declaration of `column` applied, apart from the database types */
const selectsOf = (column: string): string[] =>
  manifest()
    .claims.find((c: { column?: string }) => c.column === column)
    .applied.filter((site: string) => site.startsWith('select '))

describe('where a declaration applied: the members the output keeps', () => {
  it('has no diagnostic that would hide a select from the manifest', () => {
    expect(generated.diagnostics).toEqual([])
  })

  it('records one application per member the output keeps, at its path', () => {
    const sites = selectsOf('public.users.status')
    // the same column under two names is two members: two places the output has what was declared
    expect(sites).toContain('select r|public|users|x:status, y:status @ x')
    expect(sites).toContain('select r|public|users|x:status, y:status @ y')
    // the plain read stays what it was: one application, at the member
    expect(sites).toContain('select r|public|users|status @ status')
  })

  it('records none for a member a later one of the same name replaces', () => {
    const sites = selectsOf('public.users.status')
    expect(sites.filter((s) => s.includes('users|x:status, x:username'))).toEqual([])
    // in the projection of a function, only the unprojected row it also lists (`source`) holds the column
    expect(sites.filter((s) => s.includes('get_username_and_status|x:status, x:username'))).toEqual(
      [
        "select f|public|get_username_and_status|x:status, x:username @ calls[allowed: 'name_param'; method: 'POST'] @ source.status",
      ]
    )
  })

  it('names the embed the application is in, and drops it with an embed the row replaces', () => {
    const sites = selectsOf('public.messages.message')
    expect(sites).toContain(
      'select r|public|users|username, messages(message, id) @ messages.message'
    )
    // `m:id` replaces `m:message` inside the embed: what was declared of `message` is not in the output
    expect(sites.filter((s) => s.includes('messages(m:message, m:id)'))).toEqual([])
    // the embed itself is replaced by a later one of the same name
    expect(sites.filter((s) => s.includes('m:messages(message), m:messages(id)'))).toEqual([])
  })

  it('says which call of a function an application is in', () => {
    const sites = selectsOf('public.users.status').filter((s) =>
      s.includes('get_username_and_status|x:status, y:status')
    )
    const call = "calls[allowed: 'name_param'; method: 'POST']"
    expect(sites.map((s) => s.split(' @ ').slice(1).join(' @ '))).toEqual([
      `${call} @ source.status`,
      `${call} @ x`,
      `${call} @ y`,
    ])
  })
})
