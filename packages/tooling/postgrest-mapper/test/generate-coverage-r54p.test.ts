import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 54, provenance, through the generator. `lib/` is outside the `include` of the project (the generator loads it for
 * import resolution only), `src/` is scanned.
 * - F1: a value read through a computed key that something holds carries the key: `values[mode.key]` where `mode.key` may
 *   name another export than the one it resolves to is a maybe-key at the argument, with a warning there. The one row of
 *   `s106_pick()` and the set of `s106_pick(p)` are both planned, and the discarded `limit(0)` that only the call without
 *   `p` could lose is the warning's, not a finding. The first call (without `p`) is the keyless plan the second one's
 *   discovery does not depend on.
 */
jest.setTimeout(30_000)
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const projects: TempProject[] = []
afterEach(() => {
  for (const p of projects.splice(0)) p.remove()
})

const CLIENT = `export declare const supabase: any\n`

async function run(files: Record<string, string>) {
  const p = await createTempProject(acquired, { 'src/client.ts': CLIENT, ...files })
  projects.push(p)
  const result = await generateDeclarations({
    configFileName: p.configFileName,
    options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
    deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
  })
  return {
    findings: result.coverage.map((c) => `${relative(p.dir, c.file)}:${c.line} ${c.kind}`),
    warnings: result.warnings.map((w) => w.replace(/^.*?(src\/)/, '$1').replace(/:\d+ /, ' ')),
    keys: [...result.text.matchAll(/keys: (never|'p')\n/g)].map((m) => m[1]).sort(),
  }
}

const VALUES = `export const many = 1\nexport const one = undefined\n`
const app = (value: string, ...before: string[]): string => `import { supabase } from './client'
import * as values from '../lib/values'
export async function load(single: boolean, flag: boolean) {
  await supabase.rpc('s106_pick', {}, { get: true })
  const mode = { key: 'many' }
  if (single) mode.key = 'one'
  if (mode.key !== 'one') return
${before.join('\n')}
  const q = supabase.rpc('s106_pick', { p: ${value} }, { get: true })
  q.limit(0)
  return await q.throwOnError()
}
`

describe('F1: a value reached through a held computed key', () => {
  it.each([
    ['the member', 'values[mode.key]', []],
    ['an alias of the member', 'chosen', ['  const chosen = values[mode.key]']],
    ['an arm of a conditional', 'flag ? values[mode.key] : 2', []],
  ] as [string, string, string[]][])(
    'warns at the argument and plans both key sets for %s (the witness)',
    async (_what, value, before) => {
      const out = await run({ 'lib/values.ts': VALUES, 'src/app.ts': app(value, ...before) })
      expect(out.findings).toEqual([])
      expect(out.warnings).toEqual([
        expect.stringMatching(
          /^src\/app.ts.* escaped-builder: the argument object of s106_pick may change/
        ),
      ])
      // the call without `p` (one row) is planned next to the one with it (a set)
      expect(out.keys).toEqual(["'p'", 'never'])
    }
  )
})
