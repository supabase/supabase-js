import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 56, the key interval of an rpc call (`argumentKeys`) and the range its overload intersection prints past the
 * enumeration bound (`variantsOf`, `rangesOf`), read by a strict consumer (`PickAll`), with the application of rounds 43
 * to 55 (`a`, `c`, `d`, `e`, `f`, `h`, `i`, `j` and `k` are typed `number`, `b` and `g` `number | undefined`). The
 * function's overloads are `(n int)` and the unnamed `(jsonb)`, which takes every key set `(n)` does not (the POST body
 * fallback):
 * - F3A: a local alias of a finite choice of optional foreign values next to a held member;
 * - F3B: a required foreign value next to two annotated optional members;
 * - F4: three held members and two annotated ones next to six sure keys;
 * - beyond the bound: ten varying keys, the two optional ones held members that the retired treatments fixed present.
 * Each strict key set lies in the call's range, whose answer is the planner's for a key set verified to reach `(jsonb)`.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'

const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const flip: boolean
declare const b: number | undefined
declare const c: number
declare const d: number
declare const e: number
declare const f: number
declare const g: number | undefined
declare const h: number
declare const i: number
declare const j: number
declare const k: number
`
const DATA = 'export type W = Expect<Equal<Data<typeof r>, number>>'

/** The reviewed module: two optional values read out of one object that the module reads twice */
const FIELDS = `declare function read(): number | undefined

const pair = { b: read(), g: read() }
export const low = pair.b
export const high = pair.g
`

const DEFAULTS = `declare function read(): number

export const defaults = { a: read() }
`

async function consumer(before: string, args: string, extra: Record<string, string> = {}) {
  return generated(
    `${PRELUDE}${before}
const r = supabase.rpc('${FUNCTION}', ${args})
${DATA}
`,
    extra
  )
}

async function generated(app: string, extra: Record<string, string> = {}, overrides?: string) {
  const p = await createTempProject(acquired, { 'src/app.ts': app, ...extra })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        unplanned: 'error',
        ...(overrides ? { overrides } : {}),
      } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { 'src/db.d.ts': result.text, 'src/helpers.ts': HELPERS, 'src/app.ts': app, ...extra },
    })
    return {
      result,
      diagnostics: [...checked.byFile.values()].flat(),
    }
  } finally {
    p.remove()
  }
}

const ESCAPED = [expect.stringMatching(/escaped-builder: /)]

describe('F3: the strict key sets lie in the interval whatever discovery finds out', () => {
  it('A: plans the set that omits b and g for local aliases of a finite foreign choice', async () => {
    const { result, diagnostics } = await consumer(
      `import * as fields from '../lib/fields'
const lo = fields[flip ? 'low' : 'high']
const hi = fields[flip ? 'high' : 'low']
const holder = { a: c }
console.log(holder)`,
      '{ a: holder.a, b: lo, c, d, e, f, g: hi, h }',
      { 'lib/fields.ts': FIELDS }
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual(ESCAPED)
  }, 240_000)

  it('B: plans the set that omits b and g next to a required foreign value', async () => {
    const { result, diagnostics } = await consumer(
      `import { defaults } from '../lib/defaults'
const hidden: { b: number | undefined; g: number | undefined } = { b, g }`,
      '{ a: defaults.a, b: hidden.b, c, d, e, f, g: hidden.g, h }',
      { 'lib/defaults.ts': DEFAULTS }
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual(ESCAPED)
  }, 240_000)
})

describe('F4: no omission is charged against a budget', () => {
  it('plans the set that omits b and g next to held and annotated members', async () => {
    const { result, diagnostics } = await consumer(
      `const holder = { a: d, b, c }
const hidden: { d: number; e: number } = { d, e }`,
      '{ a: holder.a, b: holder.b, c: holder.c, d: hidden.d, e: hidden.e, f, g, h, i, j, k }'
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual(ESCAPED)
  }, 240_000)
})

describe('beyond the bound: the optional keys are the held members the retired treatments fixed', () => {
  it('plans the set that omits both held members next to eight sure keys', async () => {
    const { result, diagnostics } = await consumer(
      `declare const yv: number | undefined
declare const zv: number | undefined
const holder = { y: yv, z: zv }
console.log(holder)`,
      '{ c, d, e, f, h, i, j, k, y: holder.y, z: holder.z }'
    )
    expect(result.diagnostics).toEqual([])
    expect(diagnostics).toEqual([])
    expect(result.warnings).toEqual(ESCAPED)
  }, 240_000)
})

// The safeguards of the ranges, on the functions of migration 119 (`s119_*`)
const WIDE =
  'public.s119_wide(integer,integer,integer,integer,integer,integer,integer,integer,integer,integer)'
const OVERRIDES = 'src/supabase.overrides.ts'
const DECLARED = `export type Overrides = {
  functions: {
    '${WIDE}': { returns: { nullable: false }, reason: 'the caller always passes n' }
  }
}
`
const KS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8']
// eight members of an annotated object: the scanner cannot tell they are present, the types can
const HELD = `const held: { ${KS.map((k) => `${k}: number`).join('; ')} } = { ${KS.map((k) => `${k}: 1`).join(', ')} }
`
const SURE = `a: 1, ${KS.map((k) => `${k}: held.${k}`).join(', ')}`

describe('the safeguards of a range', () => {
  // the call escapes (`escaped-builder`), so the scanner holds every key but `a` maybe: ten keys vary, past the bound
  it('answers a STRICT function at its lower bound, and prints a range two calls share once', async () => {
    const { result, diagnostics } = await generated(
      `${PRELUDE}${HELD}declare const nv: number | undefined
const r = supabase.rpc('s119_wide', { ${SURE}, n: nv })
const again = supabase.rpc('s119_wide', { ${SURE}, n: nv })
export type W = Expect<Equal<Data<typeof r>, number | null>>
export type V = Expect<Equal<Data<typeof again>, number | null>>
`,
      { [OVERRIDES]: DECLARED },
      OVERRIDES
    )
    expect(result.diagnostics).toEqual([])
    // the key sets without n answer NULL (n defaults to NULL), the one the call writes is planned on its own
    expect(diagnostics).toEqual([])
    const text = result.text
    expect(text.split(`overload: '${WIDE}'`)).toHaveLength(2)
    expect(text).toMatch(
      new RegExp(
        `overload: '${WIDE.replace(/[()]/g, '\\$&')}'\\n\\s*form: 'single-scalar'\\n\\s*row: number \\| null\\n`
      )
    )
    // every key set of the body fallback's range is the integer overload's: none of its plans reaches the fallback
    expect(text.split("overload: 'public.s119_wide(jsonb)'")).toHaveLength(2)
    expect(result.warnings).toEqual([
      ...ESCAPED,
      ...ESCAPED,
      expect.stringMatching(
        /s119_wide\|\*: no planned key set .* reached public\.s119_wide\(jsonb\)/
      ),
    ])
  }, 240_000)

  // round 58: `s119_amb`'s range is planned at an interior key set that tells its overloads apart (`representativesOf`),
  // so the range that stays opaque is one no key set tells apart: `s120_shadow`, the same names for integers and text
  it('leaves a range opaque when no planned key set reaches its overload, and says so', async () => {
    const { result, diagnostics } = await generated(
      `${PRELUDE}${HELD.replace('k1: number; ', '').replace('k1: 1, ', '')}declare const kv: number | undefined
const r = supabase.rpc('s120_shadow', { ${SURE.replace('k1: held.k1, ', '')}, k1: kv })
`
    )
    expect(result.diagnostics).toEqual([])
    // the key set with k1 is ambiguous (PGRST203) on its own: its error wins over the range
    expect(diagnostics).toEqual([expect.stringMatching(/TS2345: .*PGRST203/)])
    for (const type of ['integer', 'text']) {
      expect(result.text).toMatch(
        new RegExp(
          `overload: 'public\\.s120_shadow\\(${type}(,${type}){8},${type}\\[\\]\\)'\\n\\s*dynamic: true\\n`
        )
      )
    }
    const unknown = (type: string) =>
      'f|public|s120_shadow|*: no planned key set from ["a"] to ["a","k1","k2","k3","k4","k5","k6","k7","k8"] (POST) ' +
      `reached public.s120_shadow(${type},${type},${type},${type},${type},${type},${type},${type},${type},${type}[]), ` +
      'so their result is unknown'
    expect(result.warnings).toEqual([...ESCAPED, unknown('integer'), unknown('text')])
  }, 240_000)
})
