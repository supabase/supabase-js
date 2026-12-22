import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const SOURCE = `
supabase.from('inference_cases').select('id, note')
supabase.from('users').select('username, data')
supabase.rpc('get_status', { name_param: 'x' })
supabase.rpc('get_username_and_status', { name_param: 'x' })
supabase.rpc('fc_settings', { owner_name: 'ada' })
supabase.rpc('proof_count_messages', { search_username: 'x' })
`

async function run(overrides: string): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: overrides })
  try {
    return await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}

const columns = (body: string): string =>
  `export type Overrides = {\n  columns: {\n${body}\n  }\n}\n`
const functions = (body: string): string =>
  `export type Overrides = {\n  functions: {\n${body}\n  }\n}\n`

const embeds = (body: string): string =>
  `export type Overrides = {\n  embeds: [\n    ${body},\n  ]\n}\n`

const manifestOf = (r: GenerateDeclarationsResult) => JSON.parse(r.overrides!.manifest.text)

/** What a malformed declaration is told: the errors by code, and the warnings, nothing else. */
const CASES: [name: string, overrides: string, codes: number[], warnings: RegExp[]][] = [
  [
    'a column that declares only a reason',
    columns(`    'public.inference_cases.note': { reason: 'r' },`),
    [],
    [/'public\.inference_cases\.note' declares nothing/],
  ],
  [
    'a dimension without a field',
    columns(`    'public.inference_cases.note': { read: {}, reason: 'r' },`),
    [],
    [/'public\.inference_cases\.note' \(read\) declares nothing/],
  ],
  [
    'a reason that is not a literal',
    columns(`    'public.users.data': { read: { nullable: false }, reason: string },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a nullable that is not a literal',
    columns(`    'public.users.data': { read: { nullable: boolean }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'two columns sections',
    `export type Overrides = {
  columns: {
    'public.users.data': { read: { nullable: false }, reason: 'r' },
  }
  columns: {
    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'r' },
  }
}
`,
    [DiagnosticCode.OverridesConflict],
    [],
  ],
  [
    'a value that is the type the database gives the column',
    columns(`    'public.inference_cases.note': { read: { value: string }, reason: 'r' },`),
    [],
    [/'public\.inference_cases\.note' \(read\): value: string says what the database already says/],
  ],
  [
    'a result that is not null, on a call the generator cannot prove it of',
    functions(`    'public.get_status(text)': { returns: { nullable: true }, reason: 'r' },`),
    [],
    [
      /'public\.get_status\(text\)' \(returns\): nullable: true acknowledges that a call can return NULL/,
    ],
  ],
  [
    'a result that can be null, on a call the generator proves it is not',
    functions(
      `    'public.proof_count_messages(text)': { returns: { nullable: true }, reason: 'r' },`
    ),
    [DiagnosticCode.OverridesConflict],
    [],
  ],
  [
    'a column that can be null, on the rows of a function',
    functions(
      `    'public.get_username_and_status(text)': { returns: { fields: { status: { nullable: true } } }, reason: 'r' },`
    ),
    [],
    [
      /'public\.get_username_and_status\(text\)' \(returns\): nullable: true for 'status' acknowledges/,
    ],
  ],
  [
    'a scalar result declared as an empty object',
    functions(`    'public.get_status(text)': { returns: {}, reason: 'r' },`),
    [],
    [/'public\.get_status\(text\)' \(returns\): declares nothing/],
  ],
  [
    'a table result with no column',
    functions(
      `    'public.get_username_and_status(text)': { returns: { fields: {} }, reason: 'r' },`
    ),
    [],
    [/'public\.get_username_and_status\(text\)' \(returns\): declares nothing/],
  ],
  [
    'arguments with no field',
    functions(`    'public.fc_settings(text)': { args: { fields: {} }, reason: 'r' },`),
    [],
    [/'public\.fc_settings\(text\)' \(args\): declares nothing/],
  ],
  [
    'a column of the rows of a function whose nullable is not a literal',
    functions(
      `    'public.get_username_and_status(text)': { returns: { fields: { status: { nullable: boolean } } }, reason: 'r' },`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'variants that are not a tuple',
    functions(`    'public.fc_settings(text)': { args: { variants: string }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an embed whose origin is not a literal',
    embeds(
      `{ origin: string, via: 'messages_username_fkey', target: 'public.users', nullable: false, reason: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a requires entry whose via is not a literal',
    embeds(
      `{ origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [{ via: string, target: 'public.channel_details' }], reason: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an embed without a via, which is not malformed but absent',
    embeds(`{ origin: 'public.messages', target: 'public.users', nullable: false, reason: 'r' }`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a variant that is not a tuple',
    functions(`    'public.fc_settings(text)': { args: { variants: [string] }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a variant that holds a key that is not a literal',
    functions(
      `    'public.fc_settings(text)': { args: { variants: [['owner_name', string]] }, reason: 'r' },`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a requires entry that is not an object, which is rejected whole and not also missing its members',
    embeds(
      `{ origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [string], reason: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an embed declaration that is not an object',
    embeds(`string`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a variant that names no argument, beside an empty one: the empty one alone is not every combination',
    functions(
      `    'public.fc_settings(text)': { args: { variants: [[], ['misspelled']] }, reason: 'r' },`
    ),
    [DiagnosticCode.OverridesInvalidVariant],
    [],
  ],
  [
    'a variant listed twice, whose remaining sets are not assessed for redundancy',
    functions(`    'public.fc_settings(text)': { args: { variants: [[], []] }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalidVariant],
    [],
  ],
  [
    'an optional variant, beside an empty one: the empty one alone is not every combination',
    functions(
      `    'public.fc_settings(text)': { args: { variants: [[], ['owner_name']?] }, reason: 'r' },`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a variant that is not a tuple, beside an empty one',
    functions(`    'public.fc_settings(text)': { args: { variants: [[], string] }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional via of a requires entry, which is not also missing',
    embeds(
      `{ origin: 'public.messages', via: 'messages_channel_id_fkey', target: 'public.channels', nullable: false, requires: [{ via?: 'fk', target: 'public.channels' }], reason: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional via of an embed, which is not also missing',
    embeds(
      `{ origin: 'public.messages', via?: 'messages_username_fkey', target: 'public.users', nullable: false, reason: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional reason of an embed, which is not also missing',
    embeds(
      `{ origin: 'public.messages', via: 'messages_username_fkey', target: 'public.users', nullable: false, reason?: 'r' }`
    ),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional reason of a column, which is not also missing',
    columns(`    'public.users.data': { read: { nullable: false }, reason?: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional reason of a function, which is not also missing',
    functions(`    'public.get_status(text)': { returns: { nullable: false }, reason?: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'an optional returns of a function, which is not also said to declare nothing',
    functions(`    'public.get_status(text)': { returns?: { nullable: false }, reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a member a function does not have, which is not also said to declare nothing',
    functions(`    'public.get_status(text)': { note: 'x', reason: 'r' },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
  [
    'a function reason that is not a literal',
    functions(`    'public.get_status(text)': { returns: { nullable: false }, reason: string },`),
    [DiagnosticCode.OverridesInvalid],
    [],
  ],
]

describe('a malformed declaration is told once, and a harmless one says so', () => {
  it.each(CASES)(
    '%s',
    async (_name, overrides, codes, warnings) => {
      const r = await run(overrides)
      expect(r.diagnostics.map((d) => d.code)).toEqual(codes)
      expect(r.warnings).toHaveLength(warnings.length)
      warnings.forEach((w, i) => expect(r.warnings[i]).toMatch(w))
      if (codes.length === 0) {
        expect(manifestOf(r).claims.every((c: { redundant: boolean }) => c.redundant)).toBe(true)
      }
    },
    180_000
  )
})

describe('a declaration with an error is applied nowhere', () => {
  it('prints the types as if the overrides file declared nothing, and writes no sidecar', async () => {
    const r = await run(columns(`    'public.users.data': { read: { nullable: false } },`))
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesMissingReason])
    expect(r.overrides).toBeUndefined()
    expect(r.text).toBe((await run(columns(''))).text)
  }, 180_000)
})
