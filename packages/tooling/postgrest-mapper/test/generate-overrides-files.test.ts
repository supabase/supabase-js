import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GENERATOR_REVISION, type AcquiredSchema } from '../src'
import { runCli } from '../src/cli'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { withThemeCheck } from './support/declarations'
import { createTempProject, type TempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

let project: TempProject
afterEach(() => project?.remove())

const OVERRIDES = 'src/supabase.overrides.ts'
const CHECK = 'src/supabase.overrides.check.ts'
const MANIFEST = 'src/supabase.overrides.manifest.json'
const OUT = 'types/supabase.d.ts'

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true },
  include: ['src'],
  contentMappers: [
    {
      package: '@supabase/postgrest-mapper',
      extensions: ['.pgrst-index'],
      options: {
        postgrest: '16.8',
        defaultSchema: 'public',
        schema: { source: 'snapshot', path: 'schema.snapshot.json' },
        overrides: OVERRIDES,
      },
    },
  ],
})

const APP = `declare const supabase: any
export const q = supabase.from('inference_cases').select('id, note')
`

const declare = (columns: string): string =>
  `export type Overrides = {\n  columns: {\n${columns}\n  }\n}\n`
const declareFunctions = (functions: string): string =>
  `export type Overrides = {\n  functions: {\n${functions}\n  }\n}\n`
const NOTE = (value: string, reason = 'note holds one of two words') =>
  declare(`    'public.inference_cases.note': { read: { value: ${value} }, reason: '${reason}' },`)

async function setup(overrides: string, app = APP, schema = acquired): Promise<TempProject> {
  project = await createTempProject(schema, { 'src/app.ts': app, [OVERRIDES]: overrides })
  project.write('tsconfig.json', TSCONFIG)
  return project
}

async function generate(...extra: string[]) {
  let stdout = ''
  let stderr = ''
  const wasm = plannerWasmPath()
  const code = await runCli(['generate', '--project', 'tsconfig.json', '--out', OUT, ...extra], {
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    cwd: project.dir,
    env: { ...process.env },
    ...(wasm ? { deps: { wasmPath: wasm } } : {}),
  })
  // the fixtures export their builders: that is an `escaped-builder` warning, which this suite does not look at
  return { code, stdout, stderr: stderr.replace(/^warning: \S+ escaped-builder: .*\n/gm, '') }
}

const read = (name: string): string => readFileSync(join(project.dir, name), 'utf8')

describe('postgrest-mapper generate with an overrides file', () => {
  it('writes the check file and the manifest next to the overrides file', async () => {
    await setup(NOTE(`'a' | 'b'`))
    const written = await generate()
    expect(written).toMatchObject({ code: 0, stderr: '' })
    expect(written.stdout.split('\n').filter(Boolean)).toEqual([
      `wrote ${OUT}`,
      `wrote ${CHECK}`,
      `wrote ${MANIFEST}`,
    ])
    // the declarations import the overrides file relative to themselves, as NodeNext spells it
    expect(read(OUT)).toContain(
      "import('../src/supabase.overrides.js').Overrides['columns']['public.inference_cases.note']['read']['value']"
    )
    expect(read(CHECK)).toContain("import('./supabase.overrides.js')")
    expect(JSON.parse(read(MANIFEST))).toMatchObject({
      generator: GENERATOR_REVISION,
      overrides: { file: 'supabase.overrides.ts' },
      claims: [
        {
          kind: 'column',
          column: 'public.inference_cases.note',
          dimension: 'read',
          redundant: false,
        },
      ],
      coverage: { claims: 1, redundant: 0 },
    })
    expect((await generate()).stdout).toBe(`${OUT} is up to date\n`)
  }, 120_000)

  it('lists what was proven, what was declared and what was classified, in an order the file does not decide', async () => {
    // three declarations, written out of order: the quantity one first, a redundant one (price is NOT NULL) in the middle
    await setup(
      declare(`    'public.inference_cases.quantity': { insert: { required: true }, reason: 'q' },
    'public.inference_cases.price': { read: { nullable: false }, reason: 'p' },
    'public.inference_cases.note': { read: { value: 'a' | 'b' }, update: { value: 'a' | 'b' }, reason: 'n' },`)
    )
    expect((await generate()).code).toBe(0)
    const manifest = JSON.parse(read(MANIFEST))
    expect(Object.keys(manifest)).toEqual([
      'generator',
      'schemaInputFingerprint',
      'overrides',
      'proofs',
      'claims',
      'coverage',
    ])
    expect(manifest.schemaInputFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.overrides).toEqual({
      file: 'supabase.overrides.ts',
      fingerprint: createHash('sha256').update(read(OVERRIDES)).digest('hex'),
    })
    expect(manifest.claims).toEqual([
      {
        kind: 'column',
        column: 'public.inference_cases.note',
        dimension: 'read',
        declares: ['value'],
        reason: 'n',
        redundant: false,
        applied: [
          'database public.inference_cases Row',
          'select r|public|inference_cases|id, note @ note',
        ],
      },
      {
        kind: 'column',
        column: 'public.inference_cases.note',
        dimension: 'update',
        declares: ['value'],
        reason: 'n',
        redundant: false,
        applied: ['database public.inference_cases Update'],
      },
      {
        kind: 'column',
        column: 'public.inference_cases.price',
        dimension: 'read',
        declares: ['nullable'],
        reason: 'p',
        redundant: true,
        applied: [],
      },
      {
        kind: 'column',
        column: 'public.inference_cases.quantity',
        dimension: 'insert',
        declares: ['required'],
        reason: 'q',
        redundant: false,
        applied: ['database public.inference_cases Insert'],
      },
    ])
    // what the generation proved is listed apart from the claims, each with its basis, sorted
    const columns: { column: string; basis: string }[] = manifest.proofs.columns
    expect(columns).toContainEqual({
      column: 'public.active_users.username',
      basis: 'view trace: passes through public.users.username',
    })
    expect(columns.map((p) => p.column)).toEqual(columns.map((p) => p.column).sort())
    const routines: { routine: string; basis: string }[] = manifest.proofs.routines
    expect(routines).toContainEqual({
      routine: 'public.proof_count_messages(text)',
      basis:
        'count() never returns NULL; an ungrouped aggregate query returns exactly one row, even over no input',
    })
    expect(routines.map((r) => r.routine)).toEqual(routines.map((r) => r.routine).sort())
    expect(manifest.coverage).toMatchObject({
      proofs: columns.length + routines.length,
      claims: 4,
      redundant: 1,
      applications: 4,
      calls: {},
      speculativePairings: 0,
    })
  }, 120_000)

  it('counts the calls the scanner classified, the speculative ones included', async () => {
    await setup(NOTE(`'a' | 'b'`))
    // a select on a builder the scanner cannot follow is planned against what its file names: a classified call, a pairing
    project.write(
      'src/loose.ts',
      `declare const supabase: any
declare function builder(): any
export const q = supabase.from('inference_cases').select('id')
export const loose = builder().select('id, note')
`
    )
    expect((await generate()).code).toBe(0)
    expect(JSON.parse(read(MANIFEST)).coverage).toMatchObject({
      calls: { 'speculative-select': 1 },
      speculativePairings: 1,
    })
  }, 120_000)

  describe('without the `overrides` option', () => {
    const DEFAULT = 'supabase.overrides.ts'
    const withoutOption = JSON.stringify({
      ...JSON.parse(TSCONFIG),
      contentMappers: [
        {
          ...JSON.parse(TSCONFIG).contentMappers[0],
          options: { ...JSON.parse(TSCONFIG).contentMappers[0].options, overrides: undefined },
        },
      ],
    })

    it('reads supabase.overrides.ts next to the tsconfig when it exists', async () => {
      project = await createTempProject(acquired, {
        'src/app.ts': APP,
        [DEFAULT]: NOTE(`'a' | 'b'`),
      })
      project.write('tsconfig.json', withoutOption)
      const written = await generate()
      expect(written).toMatchObject({ code: 0, stderr: '' })
      expect(written.stdout.split('\n').filter(Boolean)).toEqual([
        `wrote ${OUT}`,
        'wrote supabase.overrides.check.ts',
        'wrote supabase.overrides.manifest.json',
      ])
      expect(read(OUT)).toContain("import('../supabase.overrides.js')")
    }, 120_000)

    it('generates no declarations of its own, no check file and no manifest, when it does not', async () => {
      project = await createTempProject(acquired, { 'src/app.ts': APP })
      project.write('tsconfig.json', withoutOption)
      const written = await generate()
      expect(written).toMatchObject({ code: 0, stderr: '', stdout: `wrote ${OUT}\n` })
      expect(existsSync(join(project.dir, 'supabase.overrides.check.ts'))).toBe(false)
      expect(existsSync(join(project.dir, 'supabase.overrides.manifest.json'))).toBe(false)
    }, 120_000)
  })

  describe('--check', () => {
    it('fails for each of the three files that would change, and never writes', async () => {
      const p = await setup(NOTE(`'a' | 'b'`))
      await generate()
      expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })

      // declarations: a new claim
      const before = { out: read(OUT), check: read(CHECK), manifest: read(MANIFEST) }
      p.write(
        OVERRIDES,
        declare(`    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'r' },
    'public.inference_cases.quantity': { insert: { required: true }, reason: 'r' },`)
      )
      const claim = await generate('--check')
      expect(claim.code).toBe(1)
      expect(claim.stderr).toContain(`${OUT} is out of date`)
      expect(claim.stderr).toContain(`${MANIFEST} is out of date`)
      expect(read(OUT)).toBe(before.out)

      // the manifest alone: the reason is in it, and nowhere else
      p.write(OVERRIDES, NOTE(`'a' | 'b'`, 'a different reason'))
      const reason = await generate('--check')
      expect(reason.code).toBe(1)
      expect(reason.stderr).toContain(`${MANIFEST} is out of date`)
      expect(reason.stderr).not.toContain(`${OUT} is out of date`)
      expect(reason.stderr).not.toContain(`${CHECK} is out of date`)
      expect(read(MANIFEST)).toBe(before.manifest)

      // back to the written state, then each file on its own
      p.write(OVERRIDES, NOTE(`'a' | 'b'`))
      expect((await generate('--check')).code).toBe(0)

      writeFileSync(join(p.dir, CHECK), `${before.check}// edited\n`)
      const check = await generate('--check')
      expect(check.code).toBe(1)
      expect(check.stderr).toContain(`${CHECK} is out of date`)
      expect(check.stderr).not.toContain(`${MANIFEST} is out of date`)

      rmSync(join(p.dir, CHECK))
      const missing = await generate('--check')
      expect(missing.code).toBe(1)
      expect(missing.stderr).toContain(`${CHECK} does not exist`)
      expect(existsSync(join(p.dir, CHECK))).toBe(false) // --check never writes

      expect((await generate()).code).toBe(0)
      expect(read(CHECK)).toBe(before.check)
      expect((await generate('--check')).code).toBe(0)
    }, 180_000)

    it('fails when the schema the declarations were checked against changed', async () => {
      const p = await setup(NOTE(`'a' | 'b'`))
      await generate()
      const manifest = JSON.parse(read(MANIFEST))
      // the manifest records the fingerprint of the schema the declarations were validated against
      writeFileSync(
        join(p.dir, MANIFEST),
        `${JSON.stringify({ ...manifest, schemaInputFingerprint: '0'.repeat(64) }, null, 2)}\n`
      )
      const stale = await generate('--check')
      expect(stale.code).toBe(1)
      expect(stale.stderr).toContain(`${MANIFEST} is out of date`)
    }, 120_000)

    it('covers an embed declaration: the claim set is in the types, its reason in the manifest only', async () => {
      const app = `declare const supabase: any
export const q = supabase.from('vo_branches').select('id, project:vo_projects(name)')
`
      const embeds = (reason: string) =>
        `export type Overrides = {
  embeds: [{ origin: 'public.vo_branches', via: 'vo_branches_project_id_fkey', target: 'public.vo_projects', nullable: false, reason: '${reason}' }]
}
`
      // the printed row of the select: its embed is nullable unless the declaration says it is present
      const projectRow = () =>
        read(OUT)
          .split('\n')
          .find((l, i, lines) =>
            lines[i - 1]?.includes("'r|public|vo_branches|id, project:vo_projects(name)'")
          )!
      const p = await setup(embeds('the branch row is deleted with its project'), app)
      expect((await generate()).code).toBe(0)
      expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
      expect(projectRow()).toMatch(/project: PgrstObject<\{ name: [^}]+\}>\s*\}>$/)
      expect(JSON.parse(read(MANIFEST)).claims).toEqual([
        expect.objectContaining({ kind: 'embed', via: 'vo_branches_project_id_fkey' }),
      ])
      const before = { out: read(OUT), manifest: read(MANIFEST) }

      // the reason is in the manifest, and nowhere else
      p.write(OVERRIDES, embeds('another reason'))
      const reason = await generate('--check')
      expect(reason.code).toBe(1)
      expect(reason.stderr).toContain(`${MANIFEST} is out of date`)
      expect(reason.stderr).not.toContain(`${OUT} is out of date`)
      expect(reason.stderr).not.toContain(`${CHECK} is out of date`)

      // taking the declaration out gives the embed its null back: the types and the manifest change
      p.write(OVERRIDES, NOTE(`'a' | 'b'`))
      const removed = await generate('--check')
      expect(removed.code).toBe(1)
      expect(removed.stderr).toContain(`${OUT} is out of date`)
      expect(removed.stderr).toContain(`${MANIFEST} is out of date`)
      expect(read(OUT)).toBe(before.out) // --check never writes
      expect(read(MANIFEST)).toBe(before.manifest)
      expect((await generate()).code).toBe(0)
      expect(projectRow()).toMatch(/project: PgrstObject<\{ name: [^}]+\}> \| null\s*\}>$/)
    }, 180_000)

    it('covers a function declaration: the value is a type of the overrides file, the reason is in the manifest', async () => {
      const app = `declare const supabase: any
export const q = supabase.rpc('fc_settings', { owner_name: 'ada' })
`
      const settings = (value: string, reason = 'r') =>
        declareFunctions(
          `    'public.fc_settings(text)': { returns: { value: ${value} }, reason: '${reason}' },`
        )
      const p = await setup(settings('{ theme: string }'), app)
      expect((await generate()).code).toBe(0)
      expect(await generate('--check')).toMatchObject({ code: 0, stdout: `${OUT} is up to date\n` })
      expect(JSON.parse(read(MANIFEST)).claims).toEqual([
        expect.objectContaining({ kind: 'function', routine: 'public.fc_settings(text)' }),
      ])
      const before = { out: read(OUT), check: read(CHECK), manifest: read(MANIFEST) }

      // the declarations and the check file name the value by type: a new shape is in the fingerprint of the manifest alone
      p.write(OVERRIDES, settings('{ theme: string; size: number }'))
      const shape = await generate('--check')
      expect(shape.code).toBe(1)
      expect(shape.stderr).toContain(`${MANIFEST} is out of date`)
      expect(shape.stderr).not.toContain(`${OUT} is out of date`)
      expect(shape.stderr).not.toContain(`${CHECK} is out of date`)

      // taking the declaration out gives the result its type back: the three files change
      p.write(OVERRIDES, NOTE(`'a' | 'b'`))
      const removed = await generate('--check')
      expect(removed.code).toBe(1)
      expect(removed.stderr).toContain(`${OUT} is out of date`)
      expect(removed.stderr).toContain(`${CHECK} is out of date`)
      expect(removed.stderr).toContain(`${MANIFEST} is out of date`)
      expect({ out: read(OUT), check: read(CHECK), manifest: read(MANIFEST) }).toEqual(before) // --check never writes
    }, 180_000)

    it('prints the diagnostic of a declaration that does not hold and writes nothing', async () => {
      const p = await setup(NOTE(`'a' | 'b'`))
      await generate()
      const out = read(OUT)
      p.write(
        OVERRIDES,
        declare(`    'public.inference_cases.nope': { read: { nullable: false }, reason: 'r' },`)
      )
      const bad = await generate('--check')
      expect(bad.code).toBe(1)
      expect(bad.stderr).toMatch(
        /3004 .*src\/supabase\.overrides\.ts:\d+:\d+ .*has no column 'nope'/
      )
      const written = await generate()
      expect(written.code).toBe(1)
      expect(read(OUT)).toBe(out) // nothing is written while a declaration is rejected
    }, 120_000)
  })
})

/** The files of a consumer project: what `generate` wrote, and the overrides file itself */
const consumer = (): Record<string, string> => ({
  [OUT]: read(OUT),
  [OVERRIDES]: read(OVERRIDES),
  [CHECK]: read(CHECK),
})

describe('the check file, in the program of a consumer', () => {
  async function checked(overrides: string) {
    await setup(overrides)
    expect((await generate()).code).toBe(0)
    const result = typecheckConsumer({ files: consumer() })
    return { errors: result.byFile.get(CHECK) ?? [], all: result.byFile, output: result.output }
  }

  it('accepts a string union for a text column, and a shape for a JSON column', async () => {
    const result = await checked(
      declare(`    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'r' },
    'public.users.data': { read: { value: { theme: 'light' | 'dark'; sizes?: number[] } | { kind: 'none' } }, reason: 'r' },`)
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it('accepts an interface, which has no index signature, for a JSON column', async () => {
    const result = await checked(
      `interface Socials { github?: string; mastodon?: string }
export type Overrides = {
  columns: {
    'public.users.data': { read: { value: Socials }, reason: 'r' },
  }
}
`
    )
    expect(result.output).toBe('')
  }, 180_000)

  // the consumer's own JSON alias: a recursive type the check meets again inside itself, at every depth
  const OWN_JSON = `type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]
type JsonObject = { [key: string]: Json | undefined }`

  it('accepts a recursive JSON alias of the consumer in a read, an insert and an update', async () => {
    const result = await checked(
      `${OWN_JSON}
export type Overrides = {
  columns: {
    'public.users.data': { read: { value: JsonObject }, insert: { value: JsonObject }, update: { value: { rules: Json[] } }, reason: 'r' },
  }
}
`
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it('still finds an any in a recursive type', async () => {
    const result = await checked(
      `type Tree = { label: string; children: Tree[]; extra: { payload: any } }
export type Overrides = {
  columns: {
    'public.users.data': { read: { value: Tree }, reason: 'r' },
  }
}
`
    )
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatch(
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/
    )
  }, 180_000)

  it('holds a declared value to the type the database gives the column, whatever a global in the program says', async () => {
    await setup(
      declare(`    'public.inference_cases.note': { read: { value: number }, reason: 'r' },`)
    )
    expect((await generate()).code).toBe(0)
    const result = typecheckConsumer({
      files: {
        ...consumer(),
        'augmentation.ts': `declare global {
  interface SupabaseColumnTypes {
    'public.inference_cases.note': number
  }
}
export {}
`,
      },
    })
    expect(result.byFile.get(CHECK)).toEqual([
      expect.stringMatching(
        /public\.inference_cases\.note \(read\): the declared value is not assignable to the type the database gives the column/
      ),
    ])
  }, 180_000)

  // `Price` is the shape of a vendor SDK type: named members and an index signature of unknown
  const PRICE = `interface Price { id: string; amount?: number; [key: string]: unknown }`

  it('accepts a nested unknown in a read: every JSON value is one', async () => {
    const result = await checked(
      `${PRICE}
export type Overrides = {
  columns: {
    'public.users.data': {
      read: { value: { prices: Price[]; extra: { [key: string]: unknown }; free: unknown } },
      reason: 'r',
    },
  }
}
`
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it('accepts what the same shapes hold when nothing in them is an any: a tuple with an unknown, an index signature beside members', async () => {
    const result = await checked(
      `export type Overrides = {
  columns: {
    'public.users.data': {
      read: { value: { pair: readonly [unknown, { ok: string }]; rest: readonly [string, ...{ n: number }[]]; named: { [key: string]: string; known: string }; byIndex: { [index: number]: string; known: string }; optional: readonly [{ ok: string }, string?]; templated: { [key: \`extra_\${string}\`]: string; extra_known: string } } },
      insert: { value: { pair: [string, { ok: string }]; named: { [key: string]: string; known: string } } },
      update: { value: { optional: [{ ok: string }, string?]; templated: { [key: \`extra_\${string}\`]: string; extra_known: string } } },
      reason: 'r',
    },
  }
}
`
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it.each(['insert', 'update'])(
    'rejects the same type as the value of an %s, which stores it as JSON',
    async (dimension) => {
      const result = await checked(
        `${PRICE}
export type Overrides = {
  columns: {
    'public.users.data': { ${dimension}: { value: { prices: Price[] } }, reason: 'r' },
  }
}
`
      )
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0]).toMatch(
        new RegExp(
          `public\\.users\\.data \\(${dimension}\\): the declared value is not a JSON document \\(unknown\\)`
        )
      )
      expect([...result.all.keys()]).toEqual([CHECK])
    },
    180_000
  )

  it.each([
    [
      'a number for a text column',
      `'public.inference_cases.note': { read: { value: number }, reason: 'r' }`,
      /public\.inference_cases\.note \(read\): the declared value is not assignable to the type the database gives the column/,
    ],
    [
      'a string for an integer column',
      `'public.inference_cases.quantity': { insert: { value: string }, reason: 'r' }`,
      /public\.inference_cases\.quantity \(insert\): the declared value is not assignable/,
    ],
    [
      'an any nested in a JSON shape',
      `'public.users.data': { read: { value: { a: { b: any } } }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any nested in a JSON shape, in an insert',
      `'public.users.data': { insert: { value: { a: { b: any } } }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any nested in a JSON shape, in an update',
      `'public.users.data': { update: { value: { a: { b: any }[] } }, reason: 'r' }`,
      /public\.users\.data \(update\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an unknown in a JSON shape, in an insert',
      `'public.users.data': { insert: { value: { a: unknown } }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(unknown\)/,
    ],
    [
      'an index signature of unknown in a JSON shape, in an update',
      `'public.users.data': { update: { value: { [key: string]: unknown } }, reason: 'r' }`,
      /public\.users\.data \(update\): the declared value is not a JSON document \(unknown\)/,
    ],
    [
      'an any in a tuple position that follows an unknown one, in a read',
      `'public.users.data': { read: { value: readonly [unknown, { secret: any }] }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in the rest of a tuple that starts with an unknown, in a read',
      `'public.users.data': { read: { value: readonly [unknown, ...{ secret: any }[]] }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in a tuple position, in an insert',
      `'public.users.data': { insert: { value: [string, { secret: any }] }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an unknown in a tuple position, in an update',
      `'public.users.data': { update: { value: [string, unknown] }, reason: 'r' }`,
      /public\.users\.data \(update\): the declared value is not a JSON document \(unknown\)/,
    ],
    [
      'an any declared beside an index signature, in a read',
      `'public.users.data': { read: { value: { [key: string]: string; unsafe: any } }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any declared beside an index signature of unknown, in an insert',
      `'public.users.data': { insert: { value: { [key: string]: string | undefined; unsafe: any } }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any declared beside a number index signature, in a read',
      `'public.users.data': { read: { value: { [index: number]: string; unsafe: any } }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in a required tuple position beside an optional one, in a read',
      `'public.users.data': { read: { value: readonly [{ secret: any }, string?] }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in a required tuple position beside an optional one, in an insert',
      `'public.users.data': { insert: { value: [{ secret: any }, string?] }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in an optional tuple position, in a read',
      `'public.users.data': { read: { value: readonly [string, { secret: any }?] }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any declared beside a template-pattern index signature, in a read',
      `'public.users.data': { read: { value: { [key: \`extra_\${string}\`]: string; extra_secret: any } }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any declared beside a template-pattern index signature, in an insert',
      `'public.users.data': { insert: { value: { [key: \`extra_\${string}\`]: string; extra_secret: any } }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'a class instance in a JSON shape',
      `'public.users.data': { read: { value: { at: Date } }, reason: 'r' }`,
      /not a JSON document \(function\)/,
    ],
    [
      'a function in a JSON shape',
      `'public.users.data': { read: { value: { run: () => void } }, reason: 'r' }`,
      /not a JSON document \(function\)/,
    ],
    [
      'an any for a text column',
      `'public.inference_cases.note': { read: { value: any }, reason: 'r' }`,
      /public\.inference_cases\.note \(read\): the declared value is not a type the check accepts \(any\)/,
    ],
    [
      'an any for a text column, in an insert',
      `'public.inference_cases.note': { insert: { value: any }, reason: 'r' }`,
      /public\.inference_cases\.note \(insert\): the declared value is not a type the check accepts \(any\)/,
    ],
    [
      'an array of any for a text array column',
      `'public.inference_cases.tags': { read: { value: any[] }, reason: 'r' }`,
      /public\.inference_cases\.tags \(read\): the declared value is not a type the check accepts \(any\)/,
    ],
    [
      'an object for a JSON column, in an update',
      `'public.users.data': { update: { value: object }, reason: 'r' }`,
      /public\.users\.data \(update\): the declared value is not a JSON document \(object\)/,
    ],
    [
      'an empty object type for a JSON column, in an insert',
      `'public.users.data': { insert: { value: {} }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(object\)/,
    ],
    [
      'an array of undefined for a JSON column, in an insert',
      `'public.users.data': { insert: { value: undefined[] }, reason: 'r' }`,
      /public\.users\.data \(insert\): the declared value is not a JSON document \(undefined\)/,
    ],
    [
      'an undefined as the value of a JSON read',
      `'public.users.data': { read: { value: { a: string } | undefined }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(undefined\)/,
    ],
    [
      'a Date as the value of a JSON update',
      `'public.users.data': { update: { value: Date }, reason: 'r' }`,
      /public\.users\.data \(update\): the declared value is not a JSON document \(function\)/,
    ],
    [
      'an any below the depth the check inspects, which it cannot vouch for',
      `'public.users.data': { read: { value: ${'{ a: '.repeat(14)}any${' }'.repeat(14)} }, reason: 'r' }`,
      /public\.users\.data \(read\): the declared value is not a JSON document \(nested too deep to inspect\)/,
    ],
  ])(
    'reports %s as an error of the check file',
    async (_name, declaration, message) => {
      const result = await checked(declare(`    ${declaration},`))
      // the error is in the check file, at the assertion of the declaration, and nowhere else
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0]).toMatch(/^src\/supabase\.overrides\.check\.ts:\d+ TS2344: /)
      expect(result.errors[0]).toMatch(message)
      expect([...result.all.keys()]).toEqual([CHECK])
    },
    180_000
  )
})

describe('the check file, for the declarations of a function', () => {
  async function checked(overrides: string, schema = acquired) {
    await setup(overrides, APP, schema)
    expect((await generate()).code).toBe(0)
    const result = typecheckConsumer({ files: consumer() })
    return { errors: result.byFile.get(CHECK) ?? [], all: result.byFile, output: result.output }
  }

  // `users.data` has a JSON Schema CHECK here, and the body of the function passes the column through unchanged: the
  // rows of the function have the type the check gives it, whose own value is what the declaration is asserted against
  it('accepts a value that fits the JSON Schema of a stored column a function passes through, and rejects one that does not', async () => {
    const accepted = await checked(
      declareFunctions(
        `    'public.function_returning_set_of_rows()': { returns: { fields: { data: { value: { theme: 'light' } } } }, reason: 'r' },`
      ),
      withThemeCheck(acquired)
    )
    expect(accepted.output).toBe('')
    project.remove()
    const rejected = await checked(
      declareFunctions(
        `    'public.function_returning_set_of_rows()': { returns: { fields: { data: { value: { theme: number } } } }, reason: 'r' },`
      ),
      withThemeCheck(acquired)
    )
    expect(rejected.errors).toHaveLength(1)
    expect(rejected.errors[0]).toMatch(
      /public\.function_returning_set_of_rows\(\) \(returns\.fields\.data\): the declared value is not assignable/
    )
  }, 180_000)

  it('accepts a shape for a JSON result, a narrower type for an argument and for a column of a result', async () => {
    const result = await checked(
      declareFunctions(`    'public.fc_settings(text)': {
      returns: { value: { theme: 'light' | 'dark' } },
      args: { fields: { owner_name: { value: 'ada' | 'bob' } } },
      reason: 'r',
    },
    'public.get_username_and_status(text)': {
      returns: { fields: { username: { value: 'ada' | 'bob', nullable: false } } },
      reason: 'r',
    },
    'public.result_form_record()': { returns: { value: { a: number; b: string } }, reason: 'r' },
    'public.fc_find_messages(text,text,bigint)': { args: { variants: [['search_username']] }, reason: 'r' },`)
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it('accepts a record result with a member of a recursive JSON alias', async () => {
    const result = await checked(
      `type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]
${declareFunctions(`    'public.result_form_record()': { returns: { value: { a: number; b: string; notes: Json[] } }, reason: 'r' },`)}`
    )
    expect(result.output).toBe('')
    expect(result.all.size).toBe(0)
  }, 180_000)

  it.each([
    [
      'an argument type that is not one the function takes',
      `'public.fc_settings(text)': { args: { fields: { owner_name: { value: number } } }, reason: 'r' }`,
      /public\.fc_settings\(text\) \(args\.fields\.owner_name\): the declared value is not assignable to the type the database gives the column/,
    ],
    [
      'a result that is not a JSON document',
      `'public.fc_settings(text)': { returns: { value: { at: Date } }, reason: 'r' }`,
      /public\.fc_settings\(text\) \(returns\): the declared value is not a JSON document \(function\)/,
    ],
    [
      'a column value that is not the text the column has, for a column the body passes through',
      `'public.get_username_and_status(text)': { returns: { fields: { username: { value: number } } }, reason: 'r' }`,
      /public\.get_username_and_status\(text\) \(returns\.fields\.username\): the declared value is not assignable/,
    ],
    [
      'a column value that is not the text the column has',
      `'public.fc_addresses()': { returns: { fields: { city: { value: number } } }, reason: 'r' }`,
      /public\.fc_addresses\(\) \(returns\.fields\.city\): the declared value is not assignable/,
    ],
    [
      'a record value that is not an object',
      `'public.result_form_record()': { returns: { value: string }, reason: 'r' }`,
      /public\.result_form_record\(\) \(returns\): the declared value is not assignable/,
    ],
    [
      'an any in a function result',
      `'public.fc_settings(text)': { returns: { value: { a: any } }, reason: 'r' }`,
      /public\.fc_settings\(text\) \(returns\): the declared value is not a JSON document \(any\)/,
    ],
    [
      'an any in the column of a function result',
      `'public.fc_addresses()': { returns: { fields: { city: { value: any } } }, reason: 'r' }`,
      /public\.fc_addresses\(\) \(returns\.fields\.city\): the declared value is not a type the check accepts \(any\)/,
    ],
    [
      'an any for the argument of a function',
      `'public.fc_settings(text)': { args: { fields: { owner_name: { value: any } } }, reason: 'r' }`,
      /public\.fc_settings\(text\) \(args\.fields\.owner_name\): the declared value is not a type the check accepts \(any\)/,
    ],
  ])(
    'reports %s as an error of the check file',
    async (_name, declaration, message) => {
      const result = await checked(declareFunctions(`    ${declaration},`))
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0]).toMatch(/^src\/supabase\.overrides\.check\.ts:\d+ TS2344: /)
      expect(result.errors[0]).toMatch(message)
      expect([...result.all.keys()]).toEqual([CHECK])
    },
    180_000
  )

  it('reports a bad argument and a bad result of one declaration, each at its own assertion', async () => {
    const result = await checked(
      declareFunctions(`    'public.fc_settings(text)': {
      returns: { value: { at: Date } },
      args: { fields: { owner_name: { value: number } } },
      reason: 'r',
    },`)
    )
    expect(result.errors).toHaveLength(2)
    expect(result.errors.filter((e) => /\(args\.fields\.owner_name\)/.test(e))).toHaveLength(1)
    expect(result.errors.filter((e) => /\(returns\)/.test(e))).toHaveLength(1)
  }, 180_000)
})

describe('the operand of a filter is the declared read value', () => {
  const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient
`
  // what a select returns for a column is what a filter compares it with, wherever the filter reaches the column:
  // the root of a select (a path into JSON), an embedded resource (a dotted path), a path into an embedded JSON column
  const DECLARED =
    declare(`    'public.users.data': { read: { value: { theme: 'light' | 'dark' } }, reason: 'two themes' },
    'public.channels.slug': { read: { value: 'general' | 'random' }, reason: 'two channels' },
    'public.channels.data': { read: { value: { color: 'red' | 'blue' } }, reason: 'two colors' },`)
  // a declaration of a column no filter below touches: the operands stay those of the database
  const UNRELATED = NOTE(`'a' | 'b'`)

  const ACCEPTED = `${PRELUDE}
export const root = supabase.from('users').select('username, data').eq('data->theme', 'dark')
export const dotted = supabase.from('messages').select('id, channel:channels(id, slug)').eq('channel.slug', 'general')
export const embedded = supabase.from('messages').select('id, channel:channels(id, data)').eq('channel.data->color', 'red')
export const several = supabase.from('messages').select('id, channel:channels(id, slug)').in('channel.slug', ['general', 'random'])
`
  const REJECTED = `${PRELUDE}
// @ts-expect-error not one of the two themes
export const root = supabase.from('users').select('username, data').eq('data->theme', 'sepia')
// @ts-expect-error not one of the two channels
export const dotted = supabase.from('messages').select('id, channel:channels(id, slug)').eq('channel.slug', 'nowhere')
// @ts-expect-error not one of the two colors
export const embedded = supabase.from('messages').select('id, channel:channels(id, data)').eq('channel.data->color', 'green')
// @ts-expect-error one of the values is not allowed
export const several = supabase.from('messages').select('id, channel:channels(id, slug)').in('channel.slug', ['general', 'nowhere'])
`

  /** The tsc errors of the consumer that calls `app` against what `generate` wrote for `overrides` */
  async function errorsOf(overrides: string, app: string): Promise<string[]> {
    await setup(overrides, app)
    expect(await generate()).toMatchObject({ code: 0, stderr: '' })
    const checked = typecheckConsumer({
      files: { ...consumer(), 'src/helpers.ts': TYPE_HELPERS, 'src/app.ts': app },
    })
    return [...checked.byFile.entries()].flatMap(([file, errors]) =>
      errors.map((e) => `${file}: ${e}`)
    )
  }

  it('accepts the values a declaration allows', async () => {
    expect(await errorsOf(DECLARED, ACCEPTED)).toEqual([])
  }, 180_000)

  it('rejects any other value', async () => {
    expect(await errorsOf(DECLARED, REJECTED)).toEqual([])
  }, 180_000)

  it('takes any value of the database type for a column nothing declares', async () => {
    // the same calls: the rejections are unused directives, one per filter
    const errors = await errorsOf(UNRELATED, REJECTED)
    expect(errors).toHaveLength(4)
    expect(errors.every((e) => /TS2578/.test(e))).toBe(true)
  }, 180_000)

  it('names the declared value in the operands and lists where it applied', async () => {
    await errorsOf(DECLARED, ACCEPTED)
    const operands = read(OUT).slice(read(OUT).indexOf('interface SupabaseOperands'))
    for (const column of ['users.data', 'channels.slug', 'channels.data']) {
      expect(operands).toContain(
        `import('../src/supabase.overrides.js').Overrides['columns']['public.${column}']['read']['value']`
      )
    }
    const applied = (JSON.parse(read(MANIFEST)).claims as { column: string; applied: string[] }[])
      .flatMap((c) => c.applied)
      .filter((site) => site.startsWith('operand '))
    expect(applied.length).toBeGreaterThanOrEqual(3)
  }, 180_000)
})

describe('the operand of a filter on a function the file declares', () => {
  const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient
`
  // a function read as a field of a table, a column of the rows of a computed relationship the body passes through, and
  // a JSON document of a field: a filter compares against what a select of the same field returns
  const DECLARED = `export type Overrides = {
  columns: {
    'public.messages.message': { read: { nullable: false, value: 'a' | 'b' }, reason: 'message is one of two words' },
  }
  functions: {
    'public.fc_org_label(public.fc_orgs)': { returns: { value: 'A' | 'B', nullable: false }, reason: 'a label is A or B' },
    'public.fc_org_profile(public.fc_orgs)': { returns: { value: { plan: 'free' | 'pro' } }, reason: 'two plans' },
  }
}
`
  const ACCEPTED = `${PRELUDE}
export const label = supabase.from('fc_orgs').select('id, fc_org_label').eq('fc_org_label', 'A')
export const plan = supabase.from('fc_orgs').select('id, fc_org_profile').eq('fc_org_profile->>plan', 'pro')
export const rows = supabase.from('users').select('username, get_messages(id, message)').eq('get_messages.message', 'b')
`
  const REJECTED = `${PRELUDE}
// @ts-expect-error not one of the two labels
export const label = supabase.from('fc_orgs').select('id, fc_org_label').eq('fc_org_label', 'C')
// @ts-expect-error not one of the two plans
export const plan = supabase.from('fc_orgs').select('id, fc_org_profile').eq('fc_org_profile->>plan', 'gold')
// @ts-expect-error not one of the two words
export const rows = supabase.from('users').select('username, get_messages(id, message)').eq('get_messages.message', 'c')
`

  async function errorsOf(overrides: string, app: string): Promise<string[]> {
    await setup(overrides, app)
    expect(await generate()).toMatchObject({ code: 0, stderr: '' })
    const checked = typecheckConsumer({
      files: { ...consumer(), 'src/helpers.ts': TYPE_HELPERS, 'src/app.ts': app },
    })
    return [...checked.byFile.entries()].flatMap(([file, errors]) =>
      errors.map((e) => `${file}: ${e}`)
    )
  }

  it('accepts the values the declarations allow', async () => {
    expect(await errorsOf(DECLARED, ACCEPTED)).toEqual([])
  }, 180_000)

  it('rejects any other value', async () => {
    expect(await errorsOf(DECLARED, REJECTED)).toEqual([])
  }, 180_000)

  it('takes any value of the database type where nothing is declared', async () => {
    // the same calls: the rejections are unused directives, one per filter
    const errors = await errorsOf(declare(''), REJECTED)
    expect(errors).toHaveLength(3)
    expect(errors.every((e) => /TS2578/.test(e))).toBe(true)
  }, 180_000)
})

describe('the Returns of a function is the row a call of it answers with', () => {
  const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`
  // the body of `fc_find_messages` selects the stored rows unchanged: the declaration of the column is the one of its
  // rows, in the metadata a loose call falls back to and in the rows a planned call answers with
  const DECLARED = `export type Overrides = {
  columns: {
    'public.messages.message': { read: { nullable: false, value: 'a' | 'b' }, reason: 'message is one of two words' },
  }
}
`
  const APP = `${PRELUDE}
const call = supabase.rpc('fc_find_messages', { search_username: 'x' })
type Called = NonNullable<Awaited<typeof call>['data']>[number]
type Declared = SupabaseDatabase['public']['Functions']['fc_find_messages']['Returns'][number]
export type Planned = Expect<Equal<Called['message'], 'a' | 'b'>>
export type Metadata = Expect<Equal<Declared['message'], 'a' | 'b'>>
export type Others = Expect<Equal<Declared['data'], Called['data']>>
`

  async function errorsOf(overrides: string, app: string, schema = acquired): Promise<string[]> {
    await setup(overrides, app, schema)
    expect(await generate()).toMatchObject({ code: 0, stderr: '' })
    const checked = typecheckConsumer({
      files: { ...consumer(), 'src/helpers.ts': TYPE_HELPERS, 'src/app.ts': app },
    })
    return [...checked.byFile.entries()].flatMap(([file, errors]) =>
      errors.map((e) => `${file}: ${e}`)
    )
  }

  it('says the declared value of a column the body passes through, as the planned rows do', async () => {
    expect(await errorsOf(DECLARED, APP)).toEqual([])
  }, 180_000)

  it('says the database type where nothing is declared', async () => {
    // the same program: the declared value is not there, in either place
    const errors = await errorsOf(declare(''), APP)
    expect(errors).toHaveLength(2)
    expect(errors.every((e) => /TS2344/.test(e))).toBe(true)
  }, 180_000)

  it('types a JSON column the body passes through by the JSON Schema CHECK of its table, as the planned rows do', async () => {
    const schema: AcquiredSchema = {
      ...acquired,
      supplementary: {
        ...acquired.supplementary,
        jsonSchemaChecks: [
          {
            schema: 'public',
            table: 'messages',
            constraint: 'messages_data_is_string',
            definition: `CHECK (((data IS NULL) OR extensions.jsonb_matches_schema('{"type":"string"}'::json, data)))`,
            columns: ['data'],
            validated: true,
          },
        ],
      },
    }
    const app = `${PRELUDE}
const call = supabase.rpc('fc_find_messages', { search_username: 'x' })
type Called = NonNullable<Awaited<typeof call>['data']>[number]
type Declared = SupabaseDatabase['public']['Functions']['fc_find_messages']['Returns'][number]
export type Planned = Expect<Equal<Called['data'], string | null>>
export type Metadata = Expect<Equal<Declared['data'], string | null>>
`
    expect(await errorsOf(declare(''), app, schema)).toEqual([])
  }, 180_000)
})
