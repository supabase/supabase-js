import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

/**
 * Round 64 (the discovery engine), the findings whose claim is about dispatch or the scope3 interval, each with a strict
 * consumer:
 * - F1: a hook read through a finite computed member of a local object may drop `extra` (`s119_wide(a)`, the STRICT
 *   named overload) where the consumer reads `{a, extra}`: both key sets are planned and the value warns;
 * - F2: a hook assigned to a binding declared with no initializer is written evidence: the same dispatch and warning;
 * - F4: a spread of a held namespace key keeps the coverage of the argument beside the keys it recovers;
 * - F5: a tuple element passed as the whole argument plans its keys (`{n, extra}`), each one possible.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

async function generate(files: Record<string, string>) {
  const p = await createTempProject(acquired, files)
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    const checked = typecheckConsumer({
      files: { ...files, 'src/db.d.ts': result.text, 'src/helpers.ts': HELPERS },
    })
    return { result, errors: [...checked.byFile.values()].flat() }
  } finally {
    p.remove()
  }
}

describe('F1: a hook read through a constant key keeps both dispatch possibilities', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient

const key = 'payload'
const box = {
  payload: { toJSON() { return undefined } },
}
export async function load() {
  await supabase.rpc('s119_wide', {
    a: 1,
    extra: box[key],
  }).throwOnError()
}
`
  it('plans both key sets and warns at the value (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /^src\/app\.ts:11:12 escaped-builder: the argument object of s119_wide/
      ),
    ])
  }, 240_000)
})

describe('F2: a hook assigned to a binding with no initializer keeps both dispatch possibilities', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient

export async function load() {
  let extra: object
  extra = { toJSON() { return undefined } }
  await supabase.rpc('s119_wide', { a: 1, extra }).throwOnError()
}
`
  it('plans both key sets and warns at the value (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.stringMatching(/^src\/app\.ts:7:43 escaped-builder: the argument object of s119_wide/),
    ])
  }, 240_000)
})

describe('F4: a spread of a held key keeps the unknown-argument coverage', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import * as values from '../lib/values'
declare const supabase: PostgrestClient

export async function load(single: boolean) {
  const choice = { key: 'many' }
  if (single) choice.key = 'one'
  if (choice.key !== 'one') return
  const box = { ...values[choice.key] }
  return await supabase.rpc('s106_pick', box.args)
}
`
  const VALUES =
    'export const many = { args: { p: 1 } }\nexport const one = { args: { p: undefined } }\n'
  it('plans s106_pick() beside s106_pick(p) (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP, 'lib/values.ts': VALUES })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /^src\/app\.ts:10:42 escaped-builder: the argument object of s106_pick/
      ),
    ])
  }, 240_000)
})

describe('F5: a tuple element passed as the argument plans its keys', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient

const [args] = [{ n: 1, extra: { label: 'x' } }] as const

export async function load() {
  return await supabase.rpc('${FUNCTION}', args)
}
export type W = Expect<Equal<Data<ReturnType<typeof load>>, number>>
`
  it('plans the keys of the element (the witness)', async () => {
    const { result, errors } = await generate({ 'src/app.ts': APP })
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    expect(result.warnings).toEqual([])
  }, 240_000)
})
