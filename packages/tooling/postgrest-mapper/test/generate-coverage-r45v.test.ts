import { relative } from 'node:path'
import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * Round 45, provenance, through the generator. `lib/` is outside the `include` of the project (the generator loads it for
 * import resolution only), `src/` is scanned.
 * - F1: an object another module exports by default is held like a named export: the call that reads it is planned as it
 *   is written and warns, and is no finding;
 * - F2: a parameter that defaults to a held object, and a variable of a `for...of` over one, are held the same;
 * - F3: a `var` of a nested block is the function's, so the outer constant is not what the request reads.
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
    text: result.text,
  }
}

const READ = "supabase.rpc('s106_pick', { p: %s }).limit(0).throwOnError()"
const read = (value: string): string => READ.replace('%s', value)

describe('F1: a default export read in another file', () => {
  const app = (...before: string[]): string => `import { supabase } from './client'
import opts from '../lib/options'
${before.join('\n')}
export const run = async () => await ${read('opts.p')}
`

  it.each([
    ['unmutated', 'export default { p: 1 }', []],
    ['mutated', 'export default { p: 1 }', ['Object.assign(opts, { p: undefined })']],
    [
      'a const',
      'const base = { p: 1 }\nexport default base',
      ['Object.assign(opts, { p: undefined })'],
    ],
  ] as [string, string, string[]][])(
    'plans the key as written and warns (%s)',
    async (_n, lib, before) => {
      const out = await run({ 'lib/options.ts': lib, 'src/app.ts': app(...before) })
      expect(out.findings).toEqual([])
      expect(out.warnings).toEqual([
        expect.stringMatching(
          /^src\/app.ts.* escaped-builder: the argument object of s106_pick may change/
        ),
      ])
      // planned as it is written, with the warning: what the object holds now is not seen
      expect(out.keys).toEqual(["'p'"])
    }
  )

  it('keeps a default export that is a primitive quiet (control)', async () => {
    const out = await run({
      'lib/options.ts': 'export default 1',
      'src/app.ts': `import { supabase } from './client'
import p from '../lib/options'
export const run = async () => await ${read('p')}
`,
    })
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  })
})

describe('F2: a parameter default and a loop variable that hold an object', () => {
  const held = ['const opts = { p: 1 }', 'Object.assign(opts, { p: undefined })']

  it('plans both key sets and warns at a parameter that defaults to it', async () => {
    const out = await run({
      'src/app.ts': `import { supabase } from './client'
${held.join('\n')}
export async function load({ p } = opts) {
  return await ${read('p')}
}
`,
    })
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(
        /^src\/app.ts.* escaped-builder: the argument object of s106_pick may change/
      ),
    ])
    expect(out.keys).toEqual(["'p'", 'never'])
  })

  it('plans both key sets and warns at a parameter that is written', async () => {
    const out = await run({
      'src/app.ts': `import { supabase } from './client'
export async function load(opts: { p?: number }) {
  Object.assign(opts, { p: undefined })
  return await ${read('opts.p')}
}
`,
    })
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(
        /^src\/app.ts.* escaped-builder: the argument object of s106_pick may change/
      ),
    ])
    expect(out.keys).toEqual(["'p'", 'never'])
  })

  it('stays quiet at a parameter that is only read (control)', async () => {
    const out = await run({
      'src/app.ts': `import { supabase } from './client'
export async function load(opts: { p?: number }) {
  return await ${read('opts.p')}
}
`,
    })
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  })
})

describe('F3: a var of a nested block', () => {
  const load = (declaration: string): string => `import { supabase } from './client'
const options = { head: true } as const
export async function load() {
  {
    ${declaration}
  }
  const q = supabase.from('users').select('username', options).limit(1)
  q.single()
  return await q
}
`

  it('is not the outer constant: the request is a warned one, not a HEAD', async () => {
    const out = await run({
      'src/app.ts': load('var options = { head: false } as const'),
    })
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([expect.stringMatching(/^src\/app.ts.* escaped-builder/)])
  })

  it('is the outer constant where the block declares a let (control)', async () => {
    const out = await run({
      'src/app.ts': load('let options = { head: false } as const'),
    })
    expect(out.warnings).toEqual([])
  })
})
