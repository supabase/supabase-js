import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 58, the ranges of an rpc call's key-set interval (`rangesOf`, `rangesByEntry`), on the functions of migration 120:
 * - `s120_msgs` has the three overloads of `s119_amb`, each answering `SETOF public.messages`: the interval's two ends
 *   are ambiguous, and an interior key set is the integer overload's alone (`representativesOf`);
 * - `s120_shadow` is declared for integers and for text under the same names, the last argument VARIADIC: no key set
 *   tells either range apart, so both stay opaque (`dynamic: true`) with a warning.
 * An opaque range is not an absence: a declaration that embed is valid (F2), the operand of the select is printed for
 * the range (F3), and a restriction of the transport the planner knows is still printed (F9).
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`
const KS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8']
// seven keys the types say are numbers and one that is undefined: the scanner holds every key but `a` maybe
const DECLS = `${KS.slice(0, 7)
  .map((k) => `declare const ${k}: number`)
  .join('\n')}
const k8: undefined = undefined
`
const ARGS = `{ a: 1, ${KS.join(', ')} }`
const OVERRIDES = 'src/supabase.overrides.ts'

async function generated(app: string, overrides?: string) {
  const p = await createTempProject(acquired, {
    'src/app.ts': app,
    ...(overrides ? { [OVERRIDES]: overrides } : {}),
  })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        unplanned: 'error',
        ...(overrides ? { overrides: OVERRIDES } : {}),
      } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { 'src/db.d.ts': result.text, 'src/helpers.ts': HELPERS, 'src/app.ts': app },
    })
    return {
      result,
      diagnostics: [...checked.byFile.values()].flat().map(String),
    }
  } finally {
    p.remove()
  }
}

/** An embed declaration of `messages → users`, narrowed to the selects it names */
const declared = (queries?: string[], origin = 'public.messages', via = 'messages_username_fkey') =>
  `export type Overrides = {
  embeds: [
    { origin: '${origin}', via: '${via}', target: 'public.users', nullable: false, ${
      queries ? `queries: [${queries.map((q) => `'${q}'`).join(', ')}], ` : ''
    }reason: 'r' },
  ]
}
`
const SHADOW_SELECT = 'id,users(username)'
const SHADOW_QUERY = `f|public|s120_shadow|${SHADOW_SELECT}`
const SHADOW = `${PRELUDE}${DECLS}const r = supabase.rpc('s120_shadow', ${ARGS}).select('${SHADOW_SELECT}')
`

const UNKNOWN = /no planned key set .* so their result is unknown/
const AMBIGUOUS = /PGRST203|No overload matches/

describe('a range whose two ends are ambiguous is planned at an interior key set', () => {
  it('answers a select over it, so an embed declaration is applied (F2)', async () => {
    const { result, diagnostics } = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s120_msgs', ${ARGS}).select('${SHADOW_SELECT}')
export type W = Expect<Equal<Data<typeof r>, { id: number; users: { username: string } }[]>>
`,
      declared([`f|public|s120_msgs|${SHADOW_SELECT}`])
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    // the interior key set proves the embed present: the declaration says what the planner already proves
    expect(result.warnings).toEqual([expect.stringMatching(/says what the planner already proves/)])
  }, 240_000)

  it('answers the operand of a select over it, so a strict consumer orders by its column (F3)', async () => {
    const { result, diagnostics } = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s119_amb', ${ARGS}).select('pgrst_scalar').order('pgrst_scalar')
`
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual([])
  }, 240_000)
})

const ID = (type: string) => `public.s120_shadow(${`${type},`.repeat(9)}${type}[])`
const INT = ID('integer')
const TEXT = ID('text')
const RANGE = "range: ['a', 'a' | 'k1' | 'k2' | 'k3' | 'k4' | 'k5' | 'k6' | 'k7' | 'k8']"

/** What the rpc entries print for their ranges, in order: the method, the overload and what the consumer is told */
const printedRanges = (text: string) =>
  [
    ...text.matchAll(
      /\n\s*range: \[[^\n]*\n\s*method: '(\w+)'\n\s*overload: '([^']+)'\n\s*(dynamic: true|error: "[^"]*")/g
    ),
  ].map(([, method, overload, tail]) => [method, overload, tail])

/** The calls an operand prints, one per line, with the overloads named by their types */
const operandCalls = (text: string, key: string) =>
  text
    .match(
      new RegExp(`'${key.replace(/\|/g, '\\|')}': \\{\\n\\s*calls: \\[\\n([\\s\\S]*?)\\n\\s*\\]`)
    )?.[1]
    ?.split('\n')
    .map((l) => l.trim().split(INT).join('<int>').split(TEXT).join('<text>'))

describe('a range no key set tells apart stays opaque, and nothing downstream reads it as an absence', () => {
  it('keeps the embed declaration valid, and applies none of it (F2)', async () => {
    const { result, diagnostics } = await generated(SHADOW, declared([SHADOW_QUERY]))
    // the query is a planned select, its shape is unknown: not an unmatched query, not unused, not redundant
    expect(result.diagnostics).toEqual([])
    expect(result.warnings.filter((w) => !UNKNOWN.test(w))).toEqual([])
    expect(result.warnings.filter((w) => UNKNOWN.test(w))).not.toEqual([])
    // the key sets of both overloads are ambiguous: the consumer is told so, and nothing else
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(diagnostics.every((d) => AMBIGUOUS.test(d))).toBe(true)
  }, 240_000)

  // a declaration that names no select reaches every planned select, the one with a range of unknown shape too
  it('keeps a declaration that names no select valid (F2)', async () => {
    const { result } = await generated(SHADOW, declared())
    expect(result.diagnostics).toEqual([])
    expect(result.warnings.filter((w) => !UNKNOWN.test(w))).toEqual([])
  }, 240_000)

  it('keeps a requirement below such a declaration valid: no planned select is known to lack it (F2)', async () => {
    const { result } = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s120_shadow', ${ARGS}).select('id,channels(id,channel_details!inner(id))')
`,
      `export type Overrides = {
  embeds: [
    { origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }], reason: 'r' },
  ]
}
`
    )
    expect(result.diagnostics).toEqual([])
    expect(result.warnings.filter((w) => !UNKNOWN.test(w))).toEqual([])
  }, 240_000)

  it('prints the operand of a select, with the range of each overload (F3)', async () => {
    const { result, diagnostics } = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s120_shadow', ${ARGS}).select('id').order('id')
`
    )
    expect(result.diagnostics).toEqual([])
    expect(operandCalls(result.text, 'order|f|public|s120_shadow|id|id')).toEqual([
      `{ ${RANGE}; method: 'POST'; overload: '<int>'; dynamic: true },`,
      `{ ${RANGE}; method: 'POST'; overload: '<text>'; dynamic: true },`,
    ])
    // the consumer is told the key sets are ambiguous, not that the column has no operand entry
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(diagnostics.every((d) => AMBIGUOUS.test(d))).toBe(true)
    expect(diagnostics.some((d) => /no operand entry/.test(d))).toBe(false)
  }, 240_000)

  it('does not take a column of the rows for plain while a range has not said it has the column (F3)', async () => {
    const { result } = await generated(
      `${PRELUDE}${DECLS}declare const zv: number | undefined
const r = supabase.rpc('s120_shadow', { a: 1, z: zv, ${KS.join(', ')} }).select('id').order('id')
`
    )
    expect(result.diagnostics).toEqual([])
    // the call `{a, z}` is the third overload's, which has the column: the two ranges say nothing, the operand stays
    expect(operandCalls(result.text, 'order|f|public|s120_shadow|id|id')).toEqual([
      "{ keys: 'a' | 'z'; method: 'POST'; ok: true },",
      `{ ${RANGE}; method: 'POST'; overload: '<int>'; dynamic: true },`,
      `{ ${RANGE}; method: 'POST'; overload: '<text>'; dynamic: true },`,
    ])
  }, 240_000)

  it('keeps the transport restriction the planner knows, which only a POST carries (F9)', async () => {
    const post = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s120_shadow', ${ARGS}).select('id')
`
    )
    // the `*` select of the call and the one it writes
    expect(printedRanges(post.result.text)).toEqual(
      [INT, TEXT, INT, TEXT].map((id) => ['POST', id, 'dynamic: true'])
    )
    const get = await generated(
      `${PRELUDE}${DECLS}const r = supabase.rpc('s120_shadow', ${ARGS}, { get: true }).select('id')
`
    )
    expect(get.result.diagnostics).toEqual([])
    expect(printedRanges(get.result.text)).toEqual(
      [INT, TEXT, INT, TEXT].map((id) => ['GET', id, `error: "${id} cannot be called with GET"`])
    )
    expect(get.result.warnings.filter((w) => UNKNOWN.test(w))).not.toEqual([])
  }, 240_000)
})
