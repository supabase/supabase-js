import { mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject, type TempProject } from './support/project'

/**
 * Discovery and coverage over small multi-file projects: the real scanner, module loader and generator run over a
 * temp directory, and what is asserted is what a user sees (the planned keys and the located findings).
 */
jest.setTimeout(30_000) // every test plans through the real WASM planner, and some run it twice
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const projects: TempProject[] = []
afterEach(() => {
  for (const p of projects.splice(0)) p.remove()
})

const CLIENT = `export declare const supabase: any\n`

interface Run {
  p: TempProject
  result: GenerateDeclarationsResult
  /** The `r|` keys of the public schema, without the `r|public|` prefix */
  selects: string[]
  /** `<file>:<line>:<column> <kind>` of every failing finding */
  failures: string[]
}

async function run(
  files: Record<string, string>,
  options: Record<string, unknown> = {},
  prepare?: (p: TempProject) => void
): Promise<Run> {
  const p = await createTempProject(acquired, { 'src/client.ts': CLIENT, ...files })
  projects.push(p)
  prepare?.(p)
  const result = await generateDeclarations({
    configFileName: p.configFileName,
    options: { ...p.options, defaultSchema: 'public', unplanned: 'error', ...options } as never,
    deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
  })
  return {
    p,
    result,
    selects: result.keys.filter((k) => k.startsWith('r|public|')).map((k) => k.slice(9)),
    failures: result.coverage.map(
      (c) => `${relative(p.dir, c.file)}:${c.line}:${c.column} ${c.kind}`
    ),
  }
}

describe('resolution through modules', () => {
  it('follows paths, a barrel, renamed and namespace imports, as const members and annotated consts', async () => {
    const { selects, failures, result } = await run({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          baseUrl: '.',
          paths: { '@app/*': ['src/*'] },
        },
        include: ['src'],
      }),
      'src/tables/index.ts': `export * from './names'\nexport { USERNAME as USER_COLS } from './selects'\n`,
      'src/tables/names.ts': `export const T = { users: 'users', messages: 'messages' } as const
export const channels: 'channels' = 'channels'
`,
      'src/tables/selects.ts': `export const USERNAME = 'username'\n`,
      'src/app.ts': `import { supabase } from './client'
import { T, channels as CH, USER_COLS } from '@app/tables'
import * as N from '@app/tables/names'

supabase.from(T.users).select(USER_COLS)
supabase.from(CH).select('slug')
supabase.from(N.T.messages).select('id')
supabase.from(\`\${T.users}\`).select('status')
`,
    })
    expect(selects).toEqual(['channels|slug', 'messages|id', 'users|status', 'users|username'])
    expect(failures).toEqual([])
    // an exported object is held (the frozen proof contract): a relation name read out of it is planned as written and
    // warns, as an rpc name does; an imported primitive const (CH, USER_COLS) is opaque and quiet
    const held = (line: number): string =>
      `src/app.ts:${line}:15 escaped-builder: the relation name may differ from what is written: it is read out of an object that something else holds`
    expect(result.warnings).toEqual([held(5), held(7), held(8)])
  })

  it('resolves a template over finitely many values and reports one that has too many', async () => {
    const many = Array.from({ length: 9 }, (_, i) => `const p${i} = flag ? 'a' : 'b'`).join('\n')
    const { selects, failures } = await run({
      'src/app.ts': `import { supabase } from './client'
declare const flag: boolean
const side = flag ? 'users' : 'channels'
supabase.from(side).select('id')
${many}
supabase.from(\`\${${Array.from({ length: 9 }, (_, i) => `p${i}`).join('}${')}}\`).select('id')
`,
    })
    expect(selects).toEqual(['channels|id', 'users|id'])
    expect(failures).toEqual(['src/app.ts:14:15 unresolved-relation'])
  })

  it('reads package exports of a linked workspace package and #imports, and leaves an installed dependency unresolved', async () => {
    const { selects, failures } = await run(
      {
        'package.json': JSON.stringify({ imports: { '#cols': './src/cols.ts' } }),
        'src/cols.ts': `export const COLS = 'username'\n`,
        'packages/queries/package.json': JSON.stringify({
          name: '@acme/queries',
          exports: { '.': { types: './src/index.ts', default: './dist/index.js' } },
        }),
        'packages/queries/src/index.ts': `export const TABLE = 'users'\n`,
        'node_modules/installed/package.json': JSON.stringify({
          name: 'installed',
          main: './index.ts',
        }),
        'node_modules/installed/index.ts': `export const TABLE = 'channels'\n`,
        'src/app.ts': `import { supabase } from './client'
import { TABLE } from '@acme/queries'
import { COLS } from '#cols'
import { TABLE as DEP } from 'installed'

supabase.from(TABLE).select(COLS)
supabase.from(DEP).select('slug')
`,
      },
      {},
      (p) => {
        mkdirSync(join(p.dir, 'node_modules/@acme'), { recursive: true })
        symlinkSync(join(p.dir, 'packages/queries'), join(p.dir, 'node_modules/@acme/queries'))
      }
    )
    // the installed dependency is not read: its table stays unknown (the select is only paired with a guess)
    expect(selects).toContain('users|username')
    expect(selects).not.toContain('channels|slug')
    expect(failures).toEqual(['src/app.ts:7:15 unresolved-relation'])
  })

  it('keeps joins and concatenation unresolved', async () => {
    const { selects, failures } = await run({
      'src/app.ts': `import { supabase } from './client'
const parts = ['id', 'username']
const A = 'username'
supabase.from('users').select(parts.join(','))
supabase.from('users').select('id,' + A)
`,
    })
    expect(selects).toEqual([])
    expect(failures).toEqual([
      'src/app.ts:4:31 unresolved-select',
      'src/app.ts:5:31 unresolved-select',
    ])

    // a column list plans like the star: it names no embed, so it is neither a request nor a failure
    const list = await run({
      'src/app.ts': `import { supabase } from './client'
const COLS = ['id', 'username'] as const
supabase.from('users').select(['id', 'username'] as const)
supabase.from('users').select(COLS)
supabase.from('users').insert({ username: 'a' }).select(['id'] as const)
`,
    })
    expect(list.failures).toEqual([])
    expect(list.selects).toEqual([])

    const name = await run({
      'src/app.ts': `import { supabase } from './client'
supabase.from('user' + 's').select('id')
`,
    })
    expect(name.failures).toEqual(['src/app.ts:2:15 unresolved-relation'])
  })
})

describe('coverage', () => {
  it('classifies each kind with its location, and fails only the unresolved ones', async () => {
    const { failures, result } = await run({
      'src/app.ts': `import { supabase } from './client'
declare const dyn: string
declare const rel: string
declare const fn: string
declare const col: string

supabase.from('users').select(dyn)
supabase.from(rel).select('id')
supabase.rpc(fn)
supabase.from('users').select('id').eq(col, 1)
`,
    })
    expect(failures).toEqual([
      'src/app.ts:7:31 unresolved-select',
      'src/app.ts:8:15 unresolved-relation',
      'src/app.ts:9:14 unresolved-function',
      'src/app.ts:10:40 unresolved-operand',
    ])
    expect(result.coverage.every((c) => c.message.startsWith(c.kind))).toBe(true)
  })

  it('reports unconnected, speculative and escaped calls without failing', async () => {
    const { failures, result } = await run({
      'src/app.ts': `import { supabase } from './client'
declare function makeBuilder(): any

export async function a() {
  return await makeBuilder().select('id')
}

export function escaped() {
  return supabase.from('users')
}

export async function b() {
  let lb = supabase.from('users')
  await lb.select('username')
}
`,
    })
    expect(failures).toEqual([])
    expect(result.warnings.map((w) => w.replace(/: .*/, ''))).toEqual([
      'src/app.ts:5:37 speculative-select',
      'src/app.ts:5:37 unconnected-select',
      'src/app.ts:9:10 escaped-builder',
      // a `let` holds the builder where the scanner does not follow it
      'src/app.ts:13:12 escaped-builder',
      'src/app.ts:14:19 speculative-select',
      'src/app.ts:14:19 unconnected-select',
    ])
  })

  it('reports a widening that an expression statement drops, on an embed only', async () => {
    const { failures } = await run({
      'src/app.ts': `import { supabase } from './client'
export async function f(x: boolean) {
  const q = supabase.from('messages').select('id, channels(slug)')
  if (x) {
    q.eq('channels.slug', 'a')
    q.limit(1, { referencedTable: 'channels' })
    q.eq('id', 1)
  }
  await q
}
`,
    })
    expect(failures).toEqual([
      'src/app.ts:5:7 discarded-widening',
      'src/app.ts:6:7 discarded-widening',
    ])
  })

  it('reports a discarded match on an embed by a literal key, and warns for a computed one', async () => {
    const { failures, result } = await run({
      'src/app.ts': `import { supabase } from './client'
export async function f(column: 'channels.id', x: boolean) {
  const computed = supabase.from('messages').select('id, channels(slug)')
  const literal = supabase.from('messages').select('id, channels(slug)')
  if (x) {
    computed.match({ [column]: 'a' })
    literal.match({ 'channels.slug': 'a' })
    literal.match({ id: 1 })
  }
  await computed
  await literal
}
`,
    })
    // round 36: a computed key that is not a constant string (even an annotated parameter) is a warning; it sits on
    // its own request, because a warned request gets no discarded-widening finding for the literal key
    expect(failures).toEqual(['src/app.ts:7:13 discarded-widening'])
    expect(result.warnings).toEqual([
      expect.stringMatching(/^src\/app\.ts:6:\d+ escaped-builder: /),
    ])
  })

  it('reports a discarded embed filter that a later call hides, and one on a JSON path of an embed', async () => {
    const { failures } = await run({
      'src/app.ts': `import { supabase } from './client'
export async function f(x: boolean) {
  const q = supabase.from('messages').select('id, channels(slug)')
  if (x) {
    q.match({ 'channels.slug': 'a' }).eq('id', 1)
    q.eq('channels.slug->>x', 'a')
    q.match({ id: 1 }).eq('id', 1)
    q.eq('id->>x', 'a')
  }
  await q
}
`,
    })
    expect(failures).toEqual([
      'src/app.ts:5:7 discarded-widening',
      'src/app.ts:6:7 discarded-widening',
    ])
  })

  it('does not take other libraries .from for a table', async () => {
    const { failures, result } = await run({
      'src/app.ts': `import { Readable } from 'node:stream'
import { supabase } from './client'
declare const client: any
declare const key: string
declare const KeyObject: any

client.storage.from('avatars').upload('a.png', key)
const r = Readable.from([1, 2, 3])
const a = Array.from(new Set([1]))
const b = Buffer.from('x')
const k = KeyObject.from(key)
supabase.from('users').select('username')
`,
    })
    expect(failures).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.keys.filter((k) => k.startsWith('r|'))).toEqual(['r|public|users|username'])
  })

  it('lets a project accept an unresolved call per file and kind, and reports an acceptance that matches nothing', async () => {
    const files = {
      'src/app.ts': `import { supabase } from './client'
declare const dyn: string
supabase.from('users').select(dyn)
`,
    }
    const accepted = await run(files, {
      unresolved: [
        {
          file: 'src/app.ts',
          kind: 'unresolved-select',
          reason: 'the select is built at run time',
        },
        { file: 'src/old.ts', kind: 'unresolved-select', reason: 'gone' },
      ],
    })
    expect(accepted.failures).toEqual([])
    expect(accepted.result.warnings).toEqual([
      expect.stringMatching(
        /^src\/app\.ts:3:31 unresolved-select: .* \(accepted: the select is built at run time\)$/
      ),
      expect.stringContaining('src/old.ts'),
    ])
  })

  it('lets an acceptance name a scanned file outside the project directory by its relative path', async () => {
    const p = await createTempProject(acquired, {
      'app/tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, noEmit: true },
        include: ['src', '../shared/src'],
      }),
      'app/src/client.ts': CLIENT,
      'shared/src/dyn.ts': `import { supabase } from '../../app/src/client'
declare const dyn: string
supabase.from('users').select(dyn)
`,
    })
    projects.push(p)
    const generate = async (unresolved: unknown[]) =>
      generateDeclarations({
        configFileName: join(p.dir, 'app/tsconfig.json'),
        options: {
          postgrest: '16.8',
          schema: { source: 'snapshot', path: p.snapshotPath },
          defaultSchema: 'public',
          unresolved,
        } as never,
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
      })
    const rejected = await generate([])
    expect(rejected.coverage.map((c) => [relative(p.dir, c.file), c.kind])).toEqual([
      ['shared/src/dyn.ts', 'unresolved-select'],
    ])
    const accepted = await generate([
      {
        file: '../shared/src/dyn.ts',
        kind: 'unresolved-select',
        reason: 'the select is built at run time',
      },
    ])
    expect(accepted.coverage).toEqual([])
    expect(accepted.warnings).toEqual([
      expect.stringMatching(
        /dyn\.ts:3:31 unresolved-select: .* \(accepted: the select is built at run time\)$/
      ),
    ])
  })

  it('rejects an acceptance of a kind that never fails', async () => {
    const { result } = await run(
      { 'src/app.ts': `import { supabase } from './client'\n` },
      { unresolved: [{ file: 'src/app.ts', kind: 'escaped-builder', reason: 'x' }] }
    )
    expect(result.optionDiagnostics.map((d) => [d.path, d.messageText])).toEqual([
      [
        ['unresolved', 0, 'kind'],
        expect.stringContaining("Option 'kind' must be one of: unresolved-select"),
      ],
    ])
  })
})

describe('what the result depends on', () => {
  it('watches the modules and package manifests a resolution read', async () => {
    const { p, result } = await run({
      'package.json': JSON.stringify({ imports: { '#cols': './lib/cols.ts' } }),
      'lib/cols.ts': `export const COLS = 'username'\n`,
      'src/app.ts': `import { supabase } from './client'
import { COLS } from '#cols'
supabase.from('users').select(COLS)
`,
    })
    expect(result.watchedFiles).toEqual(
      expect.arrayContaining([join(p.dir, 'lib/cols.ts'), join(p.dir, 'package.json')])
    )
  })
})

describe('finite argument types', () => {
  const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
  const IMPORT = `import { supabase } from './client'`
  const TYPED = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient`

  /** The tsc errors of `app` (written against `./client`) against the declarations generated for it */
  async function typeErrors(app: string): Promise<string[]> {
    const { result } = await run({ 'src/app.ts': app })
    const typed = app.replace(IMPORT, TYPED)
    expect(typed).not.toBe(app)
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': typed },
    })
    return [...checked.byFile.entries()].flatMap(([file, errors]) =>
      errors.map((e) => `${file}: ${e}`)
    )
  }

  it('plans every member of a table union with the select and operands of its parameters, end to end', async () => {
    const app = `${IMPORT}
export function both(table: 'messages' | 'channels', by: 'id' | 'slug') {
  return supabase.from(table).select('id').order(by)
}
`
    const { selects, failures } = await run({ 'src/app.ts': app })
    expect(failures).toEqual([])
    expect(selects).toEqual(['channels|id', 'messages|id'])
    // the SDK distributes over the planned union: the rows are those of either member, and a member the planner
    // rejects fails the whole call
    expect(
      await typeErrors(`${IMPORT}
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export async function both(table: 'messages' | 'channels') {
  return await supabase.from(table).select('id')
}
export async function broken(table: 'users' | 'channels') {
  // @ts-expect-error users has no id
  return await supabase.from(table).select('id')
}
export const r = both('messages')
export type T = Expect<Same<NonNullable<Awaited<typeof r>['data']>[number], { id: number }>>
`)
    ).toEqual([])
  }, 120_000)

  it('plans a sort parameter and an equality on it against every column of its union', async () => {
    const { selects, failures, result } = await run({
      'src/app.ts': `${IMPORT}
export async function sorted(by: 'id' | 'slug') {
  return await supabase.from('channels').select('id').order(by).eq(by, 'general')
}
`,
    })
    expect(failures).toEqual([])
    expect(selects).toEqual(['channels|id'])
    expect(result.warnings).toEqual([])
  })

  it('maps a column list parameter, array, tuple or generic constraint, to every column in select position', async () => {
    const { failures, result } = await run({
      'src/app.ts': `${IMPORT}
export async function array(cols: readonly ('id' | 'slug')[]) {
  return await supabase.from('channels').select(cols)
}
export async function tuple(cols: readonly ['id', 'slug']) {
  return await supabase.from('channels').select(cols)
}
export async function generic<const C extends readonly ('id' | 'slug')[]>(cols: C) {
  return await supabase.from('channels').select(cols)
}
export async function ordered<const C extends readonly ('id' | 'slug')[]>(cols: C) {
  return await supabase.from('channels').select(cols).order('id')
}
`,
    })
    expect(failures).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('still fails a column list that is not a finite list of literals', async () => {
    const { failures } = await run({
      'src/app.ts': `${IMPORT}
export async function open(cols: readonly string[]) {
  return await supabase.from('channels').select(cols)
}
export async function joined(cols: readonly ('id' | 'slug')[]) {
  return await supabase.from('channels').select(cols.join(','))
}
export async function operand(cols: readonly ('id' | 'slug')[]) {
  return await supabase.from('channels').select('id').eq(cols, 1)
}
`,
    })
    expect(failures).toEqual([
      'src/app.ts:3:49 unresolved-select',
      'src/app.ts:6:49 unresolved-select',
      'src/app.ts:9:58 unresolved-operand',
    ])
  })

  it('keeps a union with a member it cannot read unresolved, whole', async () => {
    const { selects, failures } = await run({
      'src/other.ts': `export type Other = string\n`,
      'src/app.ts': `${IMPORT}
import type { Other } from './other'
declare const wide: string
export function mixed(table: 'users' | Other) {
  return supabase.from(table).select('username')
}
export function open(by: 'id' | typeof wide) {
  return supabase.from('channels').select('id').order(by)
}
`,
    })
    expect(failures).toEqual([
      'src/app.ts:5:24 unresolved-relation',
      'src/app.ts:8:55 unresolved-operand',
    ])
    expect(selects).not.toContain('users|username')
  })

  it('respects a local declaration that shadows the parameter', async () => {
    const { failures } = await run({
      'src/app.ts': `${IMPORT}
declare const wide: string
export function f(table: 'users' | 'channels') {
  {
    const table = wide
    return supabase.from(table).select('id')
  }
}
`,
    })
    expect(failures).toEqual(['src/app.ts:6:26 unresolved-relation'])
  })

  it('reports a type of too many literals, and a call whose alternatives multiply past the budget, located with the reason', async () => {
    const union = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => `'${prefix}${i}'`).join(' | ')
    const { failures, result } = await run({
      'src/app.ts': `${IMPORT}
export async function huge(table: ${union(300, 't')}) {
  return await supabase.from(table).select('id')
}
export async function product(t: ${union(12, 't')}, s: ${union(12, 's')}, c: ${union(12, 'c')}) {
  return await supabase.from(t).select(s).eq(c, 1)
}
`,
    })
    expect(failures).toEqual([
      'src/app.ts:3:30 unresolved-relation',
      'src/app.ts:6:46 unresolved-operand',
    ])
    expect(result.coverage.map((c) => c.message)).toEqual([
      expect.stringContaining('a type of more than 256 literals'),
      expect.stringContaining('multiply to 1728 requests'),
    ])
  })

  it('still reports a filter on an embedded resource that the chain drops, once the table is resolved', async () => {
    const { failures } = await run({
      'src/app.ts': `${IMPORT}
export async function f(table: 'messages', x: boolean) {
  const q = supabase.from(table).select('id, channels(slug)')
  if (x) {
    q.eq('channels.slug', 'a')
  }
  await q
}
`,
    })
    expect(failures).toEqual(['src/app.ts:5:7 discarded-widening'])
  })

  it('does not take ReadableStream.from or Temporal.Instant.from for a table, but still any other Instant', async () => {
    const { failures, result } = await run({
      'src/app.ts': `${IMPORT}
declare const source: AsyncIterable<number>
declare const Temporal: any
declare const clock: any
declare const dyn: string

export const stream = ReadableStream.from(source)
export function now() {
  return Temporal.Instant.from('2020-01-01T00:00:00Z')
}
export const other = clock.Instant.from(dyn)
`,
    })
    expect(failures).toEqual(['src/app.ts:11:41 unresolved-relation'])
    expect(result.keys.filter((k) => k.startsWith('r|'))).toEqual([])
  })

  it('generates the same declarations from a clean tree and from one holding stale output', async () => {
    const files = {
      'src/app.ts': `${IMPORT}
export function both(table: 'messages' | 'channels') {
  return supabase.from(table).select('id')
}
`,
    }
    const clean = await run(files)
    // a previous output the project's tsconfig includes, written for other queries
    const stale = await run(files, {}, (p) =>
      p.write('src/postgrest.d.ts', `export type Stale = 'users'\ndeclare const keyof: 'users'\n`)
    )
    const outdated = await run(files, {}, (p) => p.write('src/postgrest.d.ts', clean.result.text))
    expect(stale.failures).toEqual([])
    expect(stale.result.text).toBe(clean.result.text)
    expect(outdated.result.text).toBe(clean.result.text)
  })
})
