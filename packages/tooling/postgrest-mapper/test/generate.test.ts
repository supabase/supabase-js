import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createGenerator,
  createProjectGenerator,
  generateDeclarations,
  writeSnapshot,
  type AcquiredSchema,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { nodeGeneratorFs } from '../src/generate'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { countingDeps } from './support/counting-deps'
import { TYPE_HELPERS, typecheckConsumer, type ConsumerResult } from './support/consumer'
import { createTempProject, type TempProject } from './support/project'

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

const APP = `
import type { PostgrestClient, PgrstJson, PgrstJsonText } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
import type { Json } from './db'
declare const supabase: PostgrestClient
type Status = 'ONLINE' | 'OFFLINE'

// alias, count, max, cast, json paths
const q1 = supabase.from('users').select('username, s:status, c:status.count(), m:status.max(), t:username::text, theme:data->>theme, deep:data->a->b')
export type T1 = Expect<Equal<Data<typeof q1>, {
  username: string
  s: Status | null
  c: number
  m: Status | null
  t: string
  theme: PgrstJsonText<Json | null, [{ op: '->>'; key: 'theme' }]>
  deep: PgrstJson<Json | null, [{ op: '->'; key: 'a' }, { op: '->'; key: 'b' }]>
}[]>>

// many-to-one embed, the key proves the row
const q2 = supabase.from('messages').select('id, channels(id)')
export type T2 = Expect<Equal<Data<typeof q2>, { id: number; channels: { id: number } }[]>>

// nullable foreign key column
const q3 = supabase.from('best_friends').select('id, third:users!third_wheel(username)')
export type T3 = Expect<Equal<Data<typeof q3>, { id: number; third: { username: string } | null }[]>>

// one-to-many embed
const q4 = supabase.from('users').select('username, messages(id)')
export type T4 = Expect<Equal<Data<typeof q4>, { username: string; messages: { id: number }[] }[]>>

// inner join
const q5 = supabase.from('messages').select('id, channels!inner(id, slug)')
export type T5 = Expect<Equal<Data<typeof q5>, { id: number; channels: { id: number; slug: string | null } }[]>>

// spreads
const q6 = supabase.from('messages').select('id, ...channels(slug)')
export type T6 = Expect<Equal<Data<typeof q6>, { id: number; slug: string | null }[]>>
const q7 = supabase.from('users').select('username, ...messages(id)')
export type T7 = Expect<Equal<Data<typeof q7>, { username: string; id: number[] }[]>>

// a mutation with .select(): a to-one embed is proven like a read's, except for the written relation itself
const q8 = supabase.from('messages').update({ message: 'x' }).eq('id', 1).select('id, channels(id)')
export type T8 = Expect<Equal<Data<typeof q8>, { id: number; channels: { id: number } }[]>>
const q8b = supabase.from('collections').update({ description: 'x' }).eq('id', 1).select('id, parent:parent_id(id)')
export type T8b = Expect<Equal<Data<typeof q8b>, { id: number; parent: { id: number } | null }[]>>

// the planner rejects the embed
// @ts-expect-error not indexed: nope is not a relationship of users
const q9 = supabase.from('users').select('username, nope(id)')
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const projects: TempProject[] = []
async function project(files: Record<string, string>): Promise<TempProject> {
  const p = await createTempProject(acquired, files)
  projects.push(p)
  return p
}
afterEach(() => {
  for (const p of projects.splice(0)) p.remove()
})

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 60_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const optionsOf = (p: TempProject, extra: Record<string, unknown> = {}) => ({
  ...p.options,
  defaultSchema: 'public',
  ...extra,
})

describe('generated declarations of a project', () => {
  it('type-checks the builder chains of the project against the entries', async () => {
    const p = await project({ 'src/app.ts': APP })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: optionsOf(p, { unplanned: 'error' }),
      deps: { wasmPath: plannerWasmPath() },
    })
    expect(result.diagnostics).toEqual([])
    expect(result.optionDiagnostics).toEqual([])
    // the overrides file is watched at its default place whether or not it exists yet
    expect(result.watchedFiles).toEqual(
      [
        join(p.dir, 'src/app.ts'),
        p.snapshotPath,
        p.configFileName,
        join(p.dir, 'supabase.overrides.ts'),
      ].sort()
    )
    expect(result.text).toContain("'r|public|messages|id, channels(id)': {")
    // an embed the planner rejects is an error entry carrying the planner's code and message
    expect(result.text).toMatch(
      /'r\|public\|users\|username, nope\(id\)': \{\n\s+error: "PGRST200: Could not find a relationship between 'users' and 'nope'/
    )
    // every source-backed leaf names its column, through the embed's own relation
    expect(result.text).toContain('slug: string | null')
    const checked: ConsumerResult = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 120_000)

  it('rejects a wrong expectation: the entries are what the types read', async () => {
    const wrong = APP.replace(
      '{ id: number; channels: { id: number } }[]>>\n\n// nullable',
      '{ id: number; channels: { id: number } | null }[]>>\n\n// nullable'
    )
    expect(wrong).not.toBe(APP)
    const p = await project({ 'src/app.ts': wrong })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: optionsOf(p, { unplanned: 'error' }),
      deps: { wasmPath: plannerWasmPath() },
    })
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': wrong },
    })
    expect([...checked.byFile.keys()]).toEqual(['app.ts'])
    expect(checked.byFile.get('app.ts')).toHaveLength(1)
  }, 120_000)

  it('imports every SDK type from the importFrom option, and from postgrest-js by default', async () => {
    const p = await project({
      'src/app.ts': `supabase.from('users').select('username, data->theme')`,
    })
    const run = (extra: Record<string, unknown>) =>
      generateDeclarations({
        configFileName: p.configFileName,
        options: optionsOf(p, extra),
        deps: { wasmPath: plannerWasmPath() },
      })
    const specifiers = (text: string): string[] => [
      ...new Set([...text.matchAll(/(?:from |import\()'([^']+)'/g)].map((m) => m[1]!)),
    ]
    const def = await run({})
    expect(def.diagnostics).toEqual([])
    expect(def.text).toContain("import('@supabase/postgrest-js').PgrstJson<")
    expect(specifiers(def.text)).toEqual(['@supabase/postgrest-js'])

    const sdk = await run({ importFrom: '@supabase/supabase-js' })
    expect(sdk.text).toContain("import type { Json, JsonIn } from '@supabase/supabase-js'")
    expect(sdk.text).toContain("import('@supabase/supabase-js').PgrstJson<")
    expect(specifiers(sdk.text)).toEqual(['@supabase/supabase-js'])
    expect(sdk.identity).not.toBe(def.identity)
  }, 120_000)

  it('honours the scan globs', async () => {
    const p = await project({
      'src/a.ts': `supabase.from('users').select('username')`,
      'src/b.ts': `supabase.from('users').select('status')`,
    })
    const generator = createGenerator({ wasmPath: plannerWasmPath() })
    try {
      const run = (scan?: string[]) =>
        generator.generate({
          configFileName: p.configFileName,
          options: { ...p.options, defaultSchema: 'public', ...(scan ? { scan } : {}) } as never,
        })
      expect((await run()).keys).toEqual(['r|public|users|status', 'r|public|users|username'])
      const only = await run(['src/a.ts'])
      expect(only.keys).toEqual(['r|public|users|username'])
      expect(only.watchedFiles).toEqual(
        [
          join(p.dir, 'src/a.ts'),
          p.snapshotPath,
          p.configFileName,
          join(p.dir, 'supabase.overrides.ts'),
        ].sort()
      )
    } finally {
      await generator.close()
    }
  }, 120_000)
})

const ORDER_APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient

// ordering by a column of a to-one embed is an order parameter, not a filter
const q1 = supabase.from('messages').select('id, channels(id)').order('channels(id)')
export type T1 = Expect<Equal<Data<typeof q1>, { id: number; channels: { id: number } }[]>>
supabase.from('messages').select('id, channels(id)').order('channels(id)', { ascending: false })
// a plain column of the row is read from the row
supabase.from('messages').select('id, channels(id)').order('id')
// an order column goes by the embed's alias
supabase.from('messages').select('id, ch:channels(id)').order('ch(id)')
// the original name of an aliased embed is not an embedded resource of the request
// @ts-expect-error PGRST108: channels is not an embedded resource in this request
supabase.from('messages').select('id, ch:channels(id)').order('channels(id)')
// an embed that is not in the select
// @ts-expect-error PGRST108: channels is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)')
// a to-many embed cannot order its parent
// @ts-expect-error PGRST118: a related order on messages is not possible
supabase.from('users').select('username, messages(id)').order('messages(id)')

// through a referencedTable the column is the embed's: users has no \`message\`, messages has
supabase.from('users').select('username, messages(id, message)').order('message', { referencedTable: 'messages' })
supabase.from('users').select('username, messages(id)').order('message', { foreignTable: 'messages' })
// a column messages does not have, though users does
// @ts-expect-error unresolved order column: messages has no status
supabase.from('users').select('username, messages(id)').order('status', { referencedTable: 'messages' })
// a nested embed, by its dotted path
supabase.from('users').select('username, messages(id, channels(id, slug))').order('slug', { referencedTable: 'messages.channels' })
// @ts-expect-error unresolved order column: channels has no message
supabase.from('users').select('username, messages(id, channels(id))').order('message', { referencedTable: 'messages.channels' })
// a related order of the embed
supabase.from('users').select('username, messages(id, channels(id))').order('channels(id)', { referencedTable: 'messages' })
// a JSON path of the embed's column
supabase.from('messages').select('id, users(username)').order('data->theme', { referencedTable: 'users' })
supabase.from('channels').select('id, messages(id)').order('id', { referencedTable: 'messages', ascending: false })
// a table that is not an embed of the select fails as it does on the server
// @ts-expect-error PGRST108: messages is not an embedded resource in this request
supabase.from('users').select('username').order('id', { referencedTable: 'messages' })
// @ts-expect-error PGRST108: channels is not an embedded resource in this request
supabase.from('users').select('username, messages(id)').order('id', { referencedTable: 'channels' })
// a table the type can't pin to one embed leaves the column unchecked
declare const table: string
supabase.from('users').select('username, messages(id)').order('nope', { referencedTable: table })
supabase.from('users').select('username, messages(id)').order('nope', { referencedTable: Math.random() > 0.5 ? 'messages' : 'other' })
supabase.from('users').select('username, messages(id)').order('nope', Math.random() > 0.5 ? { referencedTable: 'messages' } : {})

// a computed field is a column of the row it is computed on, the root's or the embed's
supabase.from('messages').select('id').order('blurb_message')
supabase.from('users').select('username, messages(id)').order('blurb_message', { referencedTable: 'messages' })
// what the planner's catalog leaves out and PostgreSQL accepts is not rejected: system columns, a computed field that returns a set
supabase.from('messages').select('id').order('ctid')
supabase.from('users').select('username, messages(id)').order('xmin', { referencedTable: 'messages' })
supabase.from('messages').select('id').order('message_channel')
supabase.from('users').select('username, messages(id)').order('message_channel', { referencedTable: 'messages' })
// an embed the order names as a column is inconclusive: neither accepted for sure nor rejected
supabase.from('messages').select('id, channels(id)').order('channels')
supabase.from('users').select('username, messages(id, channels(id))').order('channels', { referencedTable: 'messages' })

// an rpc or a mutation checks a column of an embed once its select is set: before it, the later select decides
supabase.rpc('get_messages_by_username', { search_username: 'a' }).order('nope', { referencedTable: 'channels' }).select('id, channels(id)')
supabase.from('users').update({ status: 'ONLINE' }).order('nope', { referencedTable: 'messages' }).select('username, messages(id)')
supabase.from('users').update({ status: 'ONLINE' }).order('nope', { referencedTable: 'messages' })
// @ts-expect-error unresolved order column: messages has no status
supabase.from('users').update({ status: 'ONLINE' }).select('username, messages(id)').order('status', { referencedTable: 'messages' })
// @ts-expect-error unresolved order column: channels has no nada
supabase.rpc('get_messages_by_username', { search_username: 'a' }).select('id, channels(id)').order('nada', { referencedTable: 'channels' })
`

describe('order columns', () => {
  it.each([
    ['loose', undefined],
    ['strict', 'error'],
  ] as const)(
    'validates an order column as an order, not as a filter (%s)',
    async (_policy, unplanned) => {
      const p = await project({ 'src/app.ts': ORDER_APP })
      const result = await generateDeclarations({
        configFileName: p.configFileName,
        options: optionsOf(p, unplanned ? { unplanned } : {}),
        deps: { wasmPath: plannerWasmPath() },
      })
      expect(result.diagnostics).toEqual([])
      const checked = typecheckConsumer({
        files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': ORDER_APP },
      })
      expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
      expect(checked.byFile.get('app.ts') ?? []).toEqual([])
      expect(result.text).toContain(
        "'order|r|public|messages|id, channels(id)|channels(id)': { ok: true }"
      )
      expect(result.text).toMatch(
        /'order\|r\|public\|users\|username, messages\(id\)\|messages\(id\)': \{ error: "PGRST118/
      )
      const entry = (key: string) =>
        result.text.split('\n').find((line) => line.trim().startsWith(`'${key}'`))
      expect(
        entry('order@messages|r|public|users|username, messages(id, message)|message')
      ).toContain('{ ok: true }')
      expect(entry('order@messages|r|public|users|username, messages(id)|message')).toContain(
        '{ ok: true }'
      )
      expect(entry('order@messages|r|public|users|username, messages(id)|status')).toContain(
        'error: "unresolved order column `status`: no column or computed field status on public.messages"'
      )
      expect(
        entry(
          'order@messages.channels|r|public|users|username, messages(id, channels(id, slug))|slug'
        )
      ).toContain('{ ok: true }')
      expect(entry('order@messages|r|public|users|username|id')).toContain('error: "PGRST108: ')
      // round 64 (scope4 §2 F13): each table the option may name has an entry; the consumer leaves a table its type
      // can't pin to one embed unchecked, so the entry of `nope` is never read
      expect(entry('order@messages|r|public|users|username, messages(id)|nope')).toContain('error:')
      expect(entry('order@users|r|public|messages|id, users(username)|data->theme')).toContain(
        '{ ok: true }'
      )
      // computed fields, system columns and set-returning computed fields are accepted
      for (const key of [
        'order|r|public|messages|id|blurb_message',
        'order@messages|r|public|users|username, messages(id)|blurb_message',
        'order|r|public|messages|id|ctid',
        'order|r|public|messages|id|message_channel',
        // an embed named as a column
        'order|r|public|messages|id, channels(id)|channels',
      ]) {
        expect([key, entry(key)]).toEqual([key, expect.stringContaining('{ ok: true }')])
      }
      // the order of an embed whose probe did not resolve a plain column (a system column, an embed named as a
      // column) may remove rows of the embed: the entry says so
      for (const key of [
        'order@messages|r|public|users|username, messages(id)|xmin',
        'order@messages|r|public|users|username, messages(id, channels(id))|channels',
      ]) {
        expect([key, entry(key)]).toEqual([
          key,
          expect.stringContaining('{ ok: true; removes: true }'),
        ])
      }
      // the set of one that orders an embed can be empty, which removes the row of the embed: the entry says so
      expect(
        entry('order@messages|r|public|users|username, messages(id)|message_channel')
      ).toContain('{ ok: true; removes: true }')
      // an order before the select of an rpc or a mutation has no entry: the later select decides
      expect(result.text).not.toMatch(/'order@messages\|[fw]\|[^']*\|\*\|nope'/)
      expect(entry('order@messages|w|public|users|username, messages(id)|status')).toContain(
        'error: "unresolved order column `status`'
      )
      expect(result.text).toMatch(
        /'order@channels\|f\|public\|get_messages_by_username\|id, channels\(id\)\|nada': \{\s+calls: \[\s+\{[^}]*error: "unresolved order column `nada`/
      )
    },
    120_000
  )
})

describe('filters on what an order accepts', () => {
  it('rejects a filter on a set-returning computed field, which only an order accepts', async () => {
    const source = `supabase.from('messages').select('id').is('message_channel', null)\nsupabase.from('messages').select('id').is('ctid', null)`
    const p = await project({ 'src/app.ts': source })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: optionsOf(p),
      deps: { wasmPath: plannerWasmPath() },
    })
    expect(result.diagnostics).toEqual([])
    const entry = (column: string) =>
      result.text
        .split('\n')
        .find((line) => line.trim().startsWith(`'r|public|messages|id|${column}'`))
    // PostgreSQL rejects a set-returning function in WHERE, so the filter keeps the planner's error
    expect(entry('message_channel')).toContain(
      'error: "unresolved filter `message_channel`: function public.message_channel returns a set"'
    )
    // a system column is accepted in a filter as in an order
    expect(entry('ctid')).toContain('{ type: unknown }')
  }, 120_000)
})

describe('schemas of a chain', () => {
  it('plans a chain whose .schema() does not resolve in every exposed schema, not only the default one', async () => {
    const p = await project({
      'src/app.ts': `
        declare const name: string
        supabase.schema(name).from('user_notes').select('id')
        supabase.from('users').select('username')
      `,
    })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: optionsOf(p),
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    expect(result.diagnostics).toEqual([])
    expect(result.keys).toContain('r|personal|user_notes|id')
    expect(result.text).toMatch(/'r\|personal\|user_notes\|id': \{\n\s+row: PgrstObject<\{ id: /)
    expect(result.text).not.toContain("'r|public|user_notes|id'")
    // a chain with no .schema() is the default schema's alone
    expect(result.keys).toContain('r|public|users|username')
    expect(result.keys).not.toContain('r|personal|users|username')
  }, 120_000)
})

describe('the files of a project', () => {
  it('watches the tsconfig and every config it extends, and rereads a changed parent', async () => {
    const p = await project({
      'src/app.ts': `supabase.from('users').select('username')`,
      'other/more.ts': `supabase.from('channels').select('slug')`,
      'configs/base.json': JSON.stringify({ include: ['../src'] }),
    })
    p.write('tsconfig.json', JSON.stringify({ extends: './configs/base.json' }))
    const g = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    try {
      const run = () =>
        g.generate({ configFileName: p.configFileName, options: optionsOf(p) as never })
      const first = await run()
      expect(first.watchedFiles).toEqual(
        [
          join(p.dir, 'src/app.ts'),
          p.snapshotPath,
          p.configFileName,
          join(p.dir, 'configs/base.json'),
          join(p.dir, 'supabase.overrides.ts'),
        ].sort()
      )
      expect(first.keys).toEqual(['r|public|users|username'])
      p.write('configs/base.json', JSON.stringify({ include: ['../src', '../other'] }))
      const second = await run()
      expect(second.keys).toEqual(['r|public|channels|slug', 'r|public|users|username'])
      expect(second.watchedFiles).toContain(join(p.dir, 'other/more.ts'))
    } finally {
      await g.close()
    }
  }, 120_000)
})

describe('failures are diagnostics, not exceptions', () => {
  it('reports invalid options without generating', async () => {
    const result = await generateDeclarations({
      projectDir: '/nowhere',
      options: { postgrest: 'latest', schema: { source: 'snapshot', path: 'x' } },
    })
    expect(result.text).toBe('export {}\n')
    expect(result.optionDiagnostics.map((d) => d.path)).toEqual([['postgrest']])
  })

  it('points a missing snapshot at its option and still watches it', async () => {
    const p = await project({ 'src/app.ts': '' })
    const missing = join(p.dir, 'nope.json')
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, schema: { source: 'snapshot', path: 'nope.json' } },
    })
    expect(result.text).toBe('export {}\n')
    expect(result.optionDiagnostics).toMatchObject([{ path: ['schema', 'path'], code: 1003 }])
    expect(result.watchedFiles).toEqual([missing])
  })

  it('reports a schema that cannot be acquired as 2002 on the index file', async () => {
    const p = await project({ 'src/app.ts': '' })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { postgrest: '16.8', schema: { source: 'postgrest', dbUrlEnv: 'NO_SUCH_DB_URL' } },
      deps: { env: {} },
    })
    expect(result.optionDiagnostics).toMatchObject([{ path: ['schema', 'dbUrlEnv'] }])
    expect(result.text).toBe('export {}\n')
  })

  it('reports a planner that cannot start as 2003', async () => {
    const p = await project({ 'src/app.ts': `supabase.from('users').select('username')` })
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: optionsOf(p),
      deps: { wasmPath: join(p.dir, 'missing.wasm'), cacheDirectory: false },
    })
    expect(result.diagnostics).toMatchObject([{ code: 2003, start: 0, length: 0 }])
    expect(result.text).toBe('export {}\n')
  }, 60_000)
})

describe('caching and identity', () => {
  const CHAINS = `
    supabase.from('users').select('username, messages(id)')
    supabase.from('messages').select('id, channels(id)')
  `

  it('plans only the keys the cache lacks, and changes identity with the key set', async () => {
    const p = await project({ 'src/app.ts': CHAINS })
    const gen = countingDeps()
    const g = createGenerator(gen.deps)
    try {
      const run = () =>
        g.generate({ configFileName: p.configFileName, options: optionsOf(p) as never })
      const first = await run()
      p.write('src/app.ts', `${CHAINS}\nsupabase.from('channels').select('id, slug')\n`)
      const grown = await run()
      expect(grown.cache).toBe('partial')
      expect(grown.keys).toHaveLength(first.keys.length + 1)
      expect(grown.identity).not.toBe(first.identity)
      expect(gen.logs).toContain('planning 1 of 3 keys')
      // the host is shared and the schema is loaded once
      expect(gen.calls).toEqual({ hosts: 1, loads: 1 })
      // removing the chain again gives the first identity back
      p.write('src/app.ts', CHAINS)
      expect((await run()).identity).toBe(first.identity)
    } finally {
      await g.close()
    }
  }, 120_000)

  it('gives another identity and a new cache file for another schema', async () => {
    const p = await project({ 'src/app.ts': CHAINS })
    const gen = countingDeps()
    const g = createGenerator(gen.deps)
    try {
      const run = () =>
        g.generate({ configFileName: p.configFileName, options: optionsOf(p) as never })
      const before = await run()
      // rewriting the snapshot with the same schema changes nothing
      await writeSnapshot(p.snapshotPath, acquired)
      expect((await run()).identity).toBe(before.identity)
      await writeSnapshot(p.snapshotPath, { ...acquired, pgVersionNum: acquired.pgVersionNum + 1 })
      const after = await run()
      expect(after.identity).not.toBe(before.identity)
      expect(after.cache).toBe('miss')
      expect(readdirSync(join(p.dir, 'node_modules', '.cache', 'postgrest-mapper'))).toHaveLength(2)
      expect(gen.calls.loads).toBe(2)
    } finally {
      await g.close()
    }
  }, 120_000)

  it('changes identity with the options', async () => {
    const p = await project({ 'src/app.ts': CHAINS })
    const g = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    try {
      const run = (extra: Record<string, unknown>) =>
        g.generate({ configFileName: p.configFileName, options: optionsOf(p, extra) as never })
      const loose = await run({})
      const strict = await run({ unplanned: 'error' })
      expect(loose.cache).toBe('disabled')
      expect(strict.identity).not.toBe(loose.identity)
      expect(strict.text).toContain("unplanned: 'error'")
    } finally {
      await g.close()
    }
  }, 120_000)

  it('shares the loaded schema and the host between projects of one process', async () => {
    const a = await project({ 'src/app.ts': CHAINS })
    const b = await project({ 'src/app.ts': `supabase.from('channels').select('id')` })
    const gen = countingDeps({ cacheDirectory: false })
    const generate = createProjectGenerator(gen.deps)
    try {
      const params = (p: TempProject) => ({
        configFileName: p.configFileName,
        projectHandle: p.dir,
        options: optionsOf(p) as never,
        compilerOptions: {},
      })
      const [ra, rb] = await Promise.all([generate(params(a)), generate(params(b))])
      expect(ra.text).toContain("'r|public|messages|id, channels(id)'")
      expect(rb.text).toContain("'r|public|channels|id'")
      expect(gen.calls).toEqual({ hosts: 1, loads: 1 })
    } finally {
      await generate.close()
    }
  }, 120_000)

  it('serves the last complete text while a source file has a syntax error, and carries the warnings', async () => {
    const p = await project({
      'src/app.ts': `supabase.from('users').select('username')`,
      'src/dynamic.ts': `declare const columns: string\nsupabase.from('users').select(columns)\n`,
    })
    const generate = createProjectGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    try {
      const params = {
        configFileName: p.configFileName,
        projectHandle: 'a',
        options: optionsOf(p) as never,
        compilerOptions: {},
      }
      const complete = await generate(params)
      // a select that does not resolve is reported where it is and does not make the module incomplete
      expect(
        complete.diagnostics.map((d) => [d.code, d.messageText.split(':').slice(0, 3).join(':')])
      ).toEqual([[2007, 'src/dynamic.ts:2:31 unresolved-select']])
      expect(complete.text).toContain("'r|public|users|username'")
      expect(complete.warnings).toEqual([])

      p.write('src/broken.ts', `supabase.from('channels').select('id'\n`)
      const broken = await generate(params)
      expect(broken.diagnostics.map((d) => d.messageText.split(':')[0])).toEqual([
        'src/broken.ts has syntax errors',
        'src/dynamic.ts',
      ])
      expect(broken.text).toBe(complete.text)
      expect(broken.identity).not.toBe(complete.identity)
    } finally {
      await generate.close()
    }
  }, 120_000)

  it('serves the module without declarations while the overrides file has an error', async () => {
    const declared = (reason: string) =>
      `export type Overrides = {\n  columns: {\n    'public.users.data': { read: { nullable: false }, ${reason} },\n  }\n}\n`
    const p = await project({
      'src/app.ts': `supabase.from('users').select('username, data')`,
      'src/supabase.overrides.ts': declared(''),
    })
    const generate = createProjectGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    const params = {
      configFileName: p.configFileName,
      projectHandle: 'a',
      options: optionsOf(p, { overrides: 'src/supabase.overrides.ts' }) as never,
      compilerOptions: {},
    }
    try {
      // no reason: the declaration is not applied
      const first = await generate(params)
      expect(first.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesMissingReason])

      p.write('src/supabase.overrides.ts', declared(`reason: 'every user has data'`))
      const valid = await generate(params)
      expect(valid.diagnostics).toEqual([])
      // the declaration changes what is printed, and the one with an error did not
      expect(valid.text).not.toBe(first.text)

      p.write('src/supabase.overrides.ts', declared(''))
      const broken = await generate(params)
      expect(broken.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesMissingReason])
      expect(broken.text).toBe(first.text)
    } finally {
      await generate.close()
    }
  }, 120_000)

  it('does not keep a module that imports a declaration the overrides file no longer holds', async () => {
    const MESSAGE = "'public.messages.message'"
    const CLAIM = (value: string, reason: string) =>
      `${MESSAGE}: { read: { value: ${value} }, ${reason} },`
    const declared = (...claims: string[]) =>
      `export type Overrides = {\n  columns: {\n    ${claims.join('\n    ')}\n  }\n}\n`
    const p = await project({
      'src/app.ts': `supabase.from('messages').select('message')`,
      'src/supabase.overrides.ts': declared(CLAIM("'a' | 'b'", "reason: 'two words'")),
    })
    const generate = createProjectGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    const params = {
      configFileName: p.configFileName,
      projectHandle: 'a',
      options: optionsOf(p, { overrides: 'src/supabase.overrides.ts' }) as never,
      compilerOptions: {},
    }
    const references = (text: string): boolean => text.includes("Overrides['columns']")
    try {
      const valid = await generate(params)
      expect(valid.diagnostics).toEqual([])
      expect(references(valid.text)).toBe(true)

      // the value is edited and the reason removed: the module kept would read the edited value through its import
      p.write('src/supabase.overrides.ts', declared(CLAIM("'a'", '')))
      const edited = await generate(params)
      expect(edited.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesMissingReason])
      expect(references(edited.text)).toBe(false)

      // the declaration is deleted, and another one is wrong: the kept module would index a key that is gone
      p.write(
        'src/supabase.overrides.ts',
        declared("'public.users.data': { read: { nullable: false } },")
      )
      const deleted = await generate(params)
      expect(deleted.diagnostics.map((d) => d.code)).toEqual([
        DiagnosticCode.OverridesMissingReason,
      ])
      expect(references(deleted.text)).toBe(false)

      // positive control: a valid file is served as ever
      p.write('src/supabase.overrides.ts', declared(CLAIM("'a' | 'b'", "reason: 'two words'")))
      expect(references((await generate(params)).text)).toBe(true)
    } finally {
      await generate.close()
    }
  }, 120_000)

  describe('while a source file has a syntax error', () => {
    const MESSAGE = "'public.messages.message'"
    const declared = (...claims: string[]) =>
      `export type Overrides = {\n  columns: {\n    ${claims.join('\n    ')}\n  }\n}\n`
    const VALUE = declared(`${MESSAGE}: { read: { value: 'a' | 'b' }, reason: 'two words' },`)
    const references = (text: string): boolean => text.includes("Overrides['columns']")
    const BROKEN = `supabase.from('channels').select('id'\n`

    async function opened(overrides: string | undefined, option: boolean) {
      const p = await project({
        'src/app.ts': `supabase.from('messages').select('message')`,
        ...(overrides !== undefined
          ? { [option ? 'src/supabase.overrides.ts' : 'supabase.overrides.ts']: overrides }
          : {}),
      })
      const generate = createProjectGenerator({
        wasmPath: plannerWasmPath(),
        cacheDirectory: false,
      })
      const params = {
        configFileName: p.configFileName,
        projectHandle: 'a',
        options: optionsOf(p, option ? { overrides: 'src/supabase.overrides.ts' } : {}) as never,
        compilerOptions: {},
      }
      return { p, generate, params }
    }

    it('does not serve a module that indexes a declaration a rejected generation removed', async () => {
      const { p, generate, params } = await opened(VALUE, true)
      try {
        const valid = await generate(params)
        expect(valid.diagnostics).toEqual([])
        expect(references(valid.text)).toBe(true)

        // the declaration is removed and another one is malformed: the rejected generation serves no declaration
        p.write(
          'src/supabase.overrides.ts',
          declared("'public.users.data': { read: { nullable: false } },")
        )
        expect((await generate(params)).diagnostics.map((d) => d.code)).toEqual([
          DiagnosticCode.OverridesMissingReason,
        ])

        // the file is corrected to hold only the other declaration while another source has a syntax error: what the
        // first generation printed indexes a declaration the file no longer has
        p.write(
          'src/supabase.overrides.ts',
          declared(
            "'public.users.data': { read: { nullable: false }, reason: 'every user has data' },"
          )
        )
        p.write('src/broken.ts', BROKEN)
        const incomplete = await generate(params)
        expect(incomplete.diagnostics.map((d) => d.messageText.split(':')[0])).toEqual([
          'src/broken.ts has syntax errors',
        ])
        expect(references(incomplete.text)).toBe(false)
      } finally {
        await generate.close()
      }
    }, 120_000)

    it('does not serve a module that imports a default overrides file deleted since', async () => {
      const { p, generate, params } = await opened(VALUE, false)
      try {
        const valid = await generate(params)
        expect(valid.diagnostics).toEqual([])
        expect(references(valid.text)).toBe(true)

        rmSync(join(p.dir, 'supabase.overrides.ts'))
        p.write('src/broken.ts', BROKEN)
        const incomplete = await generate(params)
        expect(incomplete.diagnostics.map((d) => d.messageText.split(':')[0])).toEqual([
          'src/broken.ts has syntax errors',
        ])
        expect(references(incomplete.text)).toBe(false)
      } finally {
        await generate.close()
      }
    }, 120_000)

    it('still serves the last complete module while the overrides file is as it was', async () => {
      const { p, generate, params } = await opened(VALUE, true)
      try {
        const valid = await generate(params)
        p.write('src/broken.ts', BROKEN)
        const incomplete = await generate(params)
        expect(incomplete.diagnostics.map((d) => d.messageText.split(':')[0])).toEqual([
          'src/broken.ts has syntax errors',
        ])
        expect(incomplete.text).toBe(valid.text)
        expect(references(incomplete.text)).toBe(true)
      } finally {
        await generate.close()
      }
    }, 120_000)

    it('does not serve a module that imports the path an unchanged overrides file has moved from', async () => {
      const { p, generate, params } = await opened(VALUE, true)
      try {
        const valid = await generate(params)
        expect(references(valid.text)).toBe(true)
        expect(valid.text).toContain('supabase.overrides.js')

        // the same contents at another path, named by the option, while another source has a syntax error
        rmSync(join(p.dir, 'src/supabase.overrides.ts'))
        p.write('src/moved.overrides.ts', VALUE)
        p.write('src/broken.ts', BROKEN)
        const moved = {
          ...params,
          options: optionsOf(p, { overrides: 'src/moved.overrides.ts' }) as never,
        }
        const incomplete = await generate(moved)
        expect(incomplete.diagnostics.map((d) => d.messageText.split(':')[0])).toEqual([
          'src/broken.ts has syntax errors',
        ])
        expect(incomplete.text).not.toContain('supabase.overrides.js')

        // and the module of the new path is the last good one once the file is fixed and then breaks again
        rmSync(join(p.dir, 'src/broken.ts'))
        const fixed = await generate(moved)
        expect(fixed.diagnostics).toEqual([])
        expect(fixed.text).toContain('moved.overrides.js')
        p.write('src/broken.ts', BROKEN)
        expect((await generate(moved)).text).toBe(fixed.text)
      } finally {
        await generate.close()
      }
    }, 120_000)
  })

  it('does not let a superseded open that finishes late replace the declarations an incomplete scan keeps', async () => {
    const p = await project({ 'src/app.ts': `supabase.from('users').select('username')` })
    const appPath = join(p.dir, 'src/app.ts')
    let reads = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const generate = createProjectGenerator({
      wasmPath: plannerWasmPath(),
      cacheDirectory: false,
      fs: {
        ...nodeGeneratorFs,
        // the first open reads the project as it was, and finishes after the others
        readFile: async (path) => {
          const text = await nodeGeneratorFs.readFile(path)
          if (path === appPath && ++reads === 1) await gate
          return text
        },
      },
    })
    const params = {
      configFileName: p.configFileName,
      projectHandle: 'a',
      options: optionsOf(p) as never,
      compilerOptions: {},
    }
    try {
      const older = generate(params)
      await until(() => reads === 1)
      p.write('src/app.ts', `supabase.from('users').select('status')`)
      const newer = await generate(params)
      expect(newer.text).toContain("'r|public|users|status'")
      release()
      expect((await older).text).toContain("'r|public|users|username'")

      p.write('src/broken.ts', `supabase.from('channels').select('id'\n`)
      const broken = await generate(params)
      expect(broken.diagnostics.map((d) => d.messageText)).toEqual([
        'src/broken.ts has syntax errors: the selects it holds may be missing',
      ])
      expect(broken.text).toBe(newer.text)
    } finally {
      release()
      await generate.close()
    }
  }, 120_000)

  it('gives two incomplete scans that serve different declarations different identities', async () => {
    const p = await project({
      'src/app.ts': `supabase.from('users').select('username')`,
      'src/extra.ts': `supabase.from('users').select('status')`,
    })
    const generate = createProjectGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    const params = {
      configFileName: p.configFileName,
      projectHandle: 'a',
      options: optionsOf(p) as never,
      compilerOptions: {},
    }
    try {
      const first = await generate(params)
      expect(first.text).toContain("'r|public|users|status'")

      // the scan that failed keeps what the first complete one declared
      p.write('src/extra.ts', `export {}\n`)
      p.write('src/broken.ts', `supabase.from('channels').select('id'\n`)
      const keepsFirst = await generate(params)
      expect(keepsFirst.text).toBe(first.text)

      // the next complete scan declares less; failing the same way again keeps that
      rmSync(join(p.dir, 'src/broken.ts'))
      const second = await generate(params)
      expect(second.diagnostics).toEqual([])
      expect(second.text).not.toBe(first.text)
      p.write('src/broken.ts', `supabase.from('channels').select('id'\n`)
      const keepsSecond = await generate(params)
      expect(keepsSecond.text).toBe(second.text)
      expect(keepsSecond.identity).not.toBe(keepsFirst.identity)
    } finally {
      await generate.close()
    }
  }, 120_000)

  it('warns of a file whose dynamic selects pair with more tables than are planned', async () => {
    const relations = ['users', 'messages', 'channels'].map(
      (r) => `supabase.from('${r}').select('id')`
    )
    const selects = Array.from({ length: 22 }, (_, i) => `q.select('id, a${i}:id')`)
    const p = await project({
      'src/app.ts': `declare const supabase: any\nfunction f(q: any) { ${selects.join('; ')} }\n${relations.join('\n')}\n`,
      'src/small.ts': `declare const supabase: any\nsupabase.from('users').select('username')\n`,
    })
    const generate = createProjectGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    try {
      const result = await generate({
        configFileName: p.configFileName,
        projectHandle: 'a',
        options: optionsOf(p) as never,
        compilerOptions: {},
      })
      expect((result.warnings ?? []).filter((w) => w.includes('planned per file'))).toEqual([
        'src/app.ts pairs more dynamic selects with tables than the 64 planned per file: the selects of the others are not typed',
      ])
    } finally {
      await generate.close()
    }
  }, 120_000)

  it('does not write the cache where there is none to write to', async () => {
    const p = await project({ 'src/app.ts': CHAINS })
    const g = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    try {
      await g.generate({ configFileName: p.configFileName, options: optionsOf(p) as never })
    } finally {
      await g.close()
    }
    expect(existsSync(join(p.dir, 'node_modules'))).toBe(false)
    writeFileSync(join(p.dir, 'keep'), '')
  }, 120_000)
})
