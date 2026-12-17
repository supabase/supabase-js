import { join } from 'node:path'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

/** An overrides file with `body` as its `functions` (and `columns` when there are any) */
const declare = (body: string, columns = ''): string =>
  `export type Overrides = {\n${columns ? `  columns: {\n${columns}\n  }\n` : ''}  functions: {\n${body}\n  }\n}\n`

type Run = GenerateDeclarationsResult & { dir: string }

/** What the generator makes of `source` and an overrides file with `overrides` as its text */
async function run(overrides: string, source: string, schema = acquired): Promise<Run> {
  const p = await createTempProject(schema, { 'src/app.ts': source, [OVERRIDES]: overrides })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    return { ...result, dir: p.dir }
  } finally {
    p.remove()
  }
}

/** The overrides module a claim is referenced from, shortened to `OV`, and the helper types without their import */
const shortened = (text: string): string =>
  text
    .replaceAll(/import\('[^']*supabase\.overrides\.js'\)/g, 'OV')
    .replaceAll("import('@supabase/postgrest-js').", '')

/** `OV.Overrides['functions'][key]` and the path into it */
const claimOf = (key: string, ...path: string[]): string =>
  `OV.Overrides['functions']['${key}']${path.map((p) => `['${p}']`).join('')}`

/** The entry of the planned select or call `key`, from `'key': {` to its closing brace */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return shortened(text.slice(start, text.indexOf('\n    }', start)))
}

/** The operand entry `key` (`select key|operand`) of a relation in `SupabaseOperands`: one line */
function operandOf(text: string, key: string): string {
  const start = text.indexOf(`\n    '${key}': `)
  expect(start).toBeGreaterThanOrEqual(0)
  return shortened(text.slice(start + 1, text.indexOf('\n', start + 1)).trim())
}

/** The entry of `name` in `SupabaseDatabase['public']['Functions']`, as printed */
function functionEntry(text: string, name: string): string {
  const schema = text.indexOf('\n    public: {\n      Tables: {')
  const functions = text.indexOf('\n      Functions: {', schema)
  const start = text.indexOf(`\n        ${name}: `, functions)
  expect(start).toBeGreaterThan(functions)
  const end = text.slice(start + 1).search(/\n {8}\S/)
  return shortened(`${text.slice(start, start + 1 + end)}\n`)
}

const warningsOf = (r: GenerateDeclarationsResult, text: RegExp): string[] =>
  r.warnings.filter((w) => text.test(w))
const manifestOf = (r: GenerateDeclarationsResult) => JSON.parse(r.overrides!.manifest.text)

describe('function overrides: what a declaration emits', () => {
  const DECLARED =
    declare(`    'public.get_status(text)': { returns: { nullable: false }, reason: 'every user has a status' },
    'public.fc_settings(text)': {
      returns: { value: { theme: 'light' | 'dark' } },
      args: { fields: { owner_name: { value: 'ada' | 'bob' } } },
      reason: 'the settings document of a user is one of two shapes',
    },
    'public.get_username_and_status(text)': {
      returns: { fields: { username: { value: 'ada' | 'bob', nullable: false } } },
      reason: 'the users of the fixture are two',
    },
    'public.fc_addresses()': {
      returns: { fields: { street: { nullable: false }, city: { value: 'Lisbon' | 'Porto' } } },
      reason: 'every address has a street, the city is one of two',
    },
    'public.fc_find_messages(text,text,bigint)': {
      args: { variants: [['search', 'in_channel'], []] },
      reason: 'a channel is only searched through a word',
    },
    'public.result_form_record()': {
      returns: { value: { a: number; b: string } },
      reason: 'the record the body builds',
    },
    'public.proof_count_messages(text)': { returns: { nullable: false }, reason: 'a count is a number' },
    'public.get_messages(public.users)': {
      returns: { fields: { message: { value: 'hello' | 'bye', nullable: false } } },
      reason: 'the greetings of a user',
    },`)

  const SOURCE = `
supabase.rpc('get_status', { name_param: 'x' })
supabase.rpc('fc_settings', { owner_name: 'ada' })
supabase.rpc('get_username_and_status', { name_param: 'x' })
supabase.rpc('get_username_and_status', { name_param: 'x' }).select('username')
supabase.rpc('fc_addresses')
supabase.rpc('fc_find_messages', { search_username: 'x' })
supabase.rpc('result_form_record')
supabase.rpc('proof_count_messages', { search_username: 'x' })
supabase.from('users').select('username, get_messages(id, message)')
`

  let generated: Run
  beforeAll(async () => {
    generated = await run(DECLARED, SOURCE)
  }, 180_000)

  it('accepts the declarations: no diagnostic, and a warning only for the two the generator already proves', () => {
    expect(generated.diagnostics).toEqual([])
    expect(generated.warnings).toHaveLength(2)
    // a scalar the trace proves, and a field of the rows of a set the trace proves (`username` is a primary key)
    expect(generated.warnings[0]).toMatch(
      /'public\.get_username_and_status\(text\)' \(returns\): nullable: false for 'username' says what the generator already proves/
    )
    expect(generated.warnings[1]).toMatch(
      /'public\.proof_count_messages\(text\)' \(returns\): nullable: false says what the generator already proves/
    )
  })

  it('removes the null of a scalar, in Functions and in the planned call', () => {
    expect(functionEntry(generated.text, 'get_status')).toContain(
      "Returns: SupabaseDatabase['public']['Enums']['user_status']\n"
    )
    expect(entryOf(generated.text, 'f|public|get_status|*')).toContain(
      "row: SupabaseDatabase['public']['Enums']['user_status']\n"
    )
  })

  it('references the declared shape of a scalar by type, and keeps its null', () => {
    const value = claimOf('public.fc_settings(text)', 'returns', 'value')
    expect(functionEntry(generated.text, 'fc_settings')).toContain(`Returns: ${value} | null`)
    expect(entryOf(generated.text, 'f|public|fc_settings|*')).toContain(`row: ${value} | null`)
  })

  it('declares the columns of RETURNS TABLE: the value, and the null of a column the body makes', () => {
    const username = claimOf(
      'public.get_username_and_status(text)',
      'returns',
      'fields',
      'username',
      'value'
    )
    const returns = functionEntry(generated.text, 'get_username_and_status')
    // `username` is a stored column the body passes through, `status` is left as it was
    expect(returns).toContain(`username: ${username}\n`)
    expect(returns).toContain("status: SupabaseDatabase['public']['Enums']['user_status']")
    expect(entryOf(generated.text, 'f|public|get_username_and_status|*')).toContain(
      `username: ${username}`
    )
  })

  it('applies a declared column to an rpc `.select()` projection too', () => {
    const username = claimOf(
      'public.get_username_and_status(text)',
      'returns',
      'fields',
      'username',
      'value'
    )
    expect(entryOf(generated.text, 'f|public|get_username_and_status|username')).toContain(
      `row: PgrstObject<{ username: ${username} }>`
    )
  })

  it('declares the columns of a SETOF composite: a set, so a column can be declared not null', () => {
    const city = claimOf('public.fc_addresses()', 'returns', 'fields', 'city', 'value')
    const returns = functionEntry(generated.text, 'fc_addresses')
    // the street loses its null, the city is the declared value and keeps the null the composite type allows
    expect(returns).toContain('street: string\n')
    expect(returns).toContain(`city: ${city} | null\n`)
    expect(entryOf(generated.text, 'f|public|fc_addresses|*')).toContain(
      `PgrstObject<{ street: string; city: ${city} | null }>`
    )
  })

  it('narrows an argument to the declared type', () => {
    expect(functionEntry(generated.text, 'fc_settings')).toContain(
      `owner_name: ${claimOf('public.fc_settings(text)', 'args', 'fields', 'owner_name', 'value')} | null\n`
    )
  })

  it('prints a function with variants as one Args per variant: the keys a variant leaves out are `never`', () => {
    const entry = functionEntry(generated.text, 'fc_find_messages')
    expect(entry.match(/\bArgs: \{/g)).toHaveLength(2)
    expect(entry).toContain(
      'Args: {\n              search_username: string | null\n              search: string | null\n              in_channel: number | null\n            }'
    )
    expect(entry).toContain(
      'Args: {\n              search_username: string | null\n              search?: never\n              in_channel?: never\n            }'
    )
  })

  it('gives an anonymous record the declared shape', () => {
    const value = claimOf('public.result_form_record()', 'returns', 'value')
    expect(functionEntry(generated.text, 'result_form_record')).toContain(
      `Returns: ${value} | null`
    )
    expect(entryOf(generated.text, 'f|public|result_form_record|*')).toContain(
      `row: ${value} | null`
    )
  })

  it('leaves a function the generator proves non-null as it was, and lists the claim as redundant', () => {
    expect(functionEntry(generated.text, 'proof_count_messages')).toContain('Returns: number\n')
    const claim = manifestOf(generated).claims.find(
      (c: { routine?: string }) => c.routine === 'public.proof_count_messages(text)'
    )
    expect(claim).toEqual({
      kind: 'function',
      routine: 'public.proof_count_messages(text)',
      dimension: 'returns',
      declares: ['nullable'],
      reason: 'a count is a number',
      redundant: true,
      applied: [],
    })
  })

  it('reaches the rows of a computed relationship embedded in a select', () => {
    const message = claimOf(
      'public.get_messages(public.users)',
      'returns',
      'fields',
      'message',
      'value'
    )
    const entry = entryOf(generated.text, 'r|public|users|username, get_messages(id, message)')
    // the declared value, and no null: the claim removes the one `messages.message` is not declared with
    expect(entry).toContain(`get_messages: PgrstObject<{ id: number; message: ${message} }>[]`)
  })

  it('lists each dimension of a declaration as a claim, with where it applied', () => {
    const claims = manifestOf(generated).claims.filter(
      (c: { kind: string }) => c.kind === 'function'
    )
    expect(
      claims.map((c: { routine: string; dimension: string }) => `${c.routine} ${c.dimension}`)
    ).toEqual([
      'public.fc_addresses() returns',
      'public.fc_find_messages(text,text,bigint) args',
      'public.fc_settings(text) args',
      'public.fc_settings(text) returns',
      'public.get_messages(public.users) returns',
      'public.get_status(text) returns',
      'public.get_username_and_status(text) returns',
      'public.proof_count_messages(text) returns',
      'public.result_form_record() returns',
    ])
    const find = claims.find((c: { routine: string }) => c.routine.startsWith('public.fc_find'))
    expect(find).toMatchObject({
      declares: ['variants'],
      redundant: false,
      applied: ['database public.fc_find_messages(text,text,bigint) Args'],
    })
    const status = claims.find((c: { routine: string }) => c.routine === 'public.get_status(text)')
    expect(status.applied).toEqual([
      'database public.get_status(text) Returns',
      "select f|public|get_status|* @ calls[allowed: 'name_param'; method: 'POST']",
    ])
    const coverage = manifestOf(generated).coverage
    expect(coverage.claims).toBe(9)
    expect(coverage.redundant).toBe(1)
  })
})

describe('function overrides: a column claim reaches the rows of a function through the view it returns', () => {
  // `fc_orgs.fc_billing_subscriptions` is a SETOF the view of the same name, which reads a table the API does not serve:
  // the column of that table cannot be declared (3004), the column of the view can
  const SOURCE = `
supabase.from('fc_orgs').select('id, fc_billing_subscriptions(id, price_intervals), fc_computed_subscriptions(id, price_intervals)')
`
  const claim = (read: string): string =>
    `export type Overrides = {
  columns: {
    'public.fc_billing_subscriptions.price_intervals': { read: { ${read} }, reason: 'the billing view always has intervals' },
  }
}
`
  const ROW =
    'r|public|fc_orgs|id, fc_billing_subscriptions(id, price_intervals), fc_computed_subscriptions(id, price_intervals)'
  const PRIVATE = 'Json'
  const CLAIMED =
    "OV.Overrides['columns']['public.fc_billing_subscriptions.price_intervals']['read']['value']"

  /** The rows of the computed relationship `name` of the select */
  function embedRows(r: Run, name: string): string {
    const rows = new RegExp(`${name}: PgrstObject<\\{(.*?)\\}>\\[\\]`).exec(
      entryOf(r.text, ROW)
    )?.[1]
    expect(rows).toBeDefined()
    return rows!
  }

  it('applies the value and the non-null when the function returns the view column unchanged', async () => {
    const r = await run(claim('value: { interval: string }[], nullable: false'), SOURCE)
    expect(r.diagnostics).toEqual([])
    expect(embedRows(r, 'fc_billing_subscriptions')).toContain(`price_intervals: ${CLAIMED}`)
    expect(embedRows(r, 'fc_billing_subscriptions')).not.toMatch(/price_intervals: [^;]*\| null/)
  }, 180_000)

  it('does not apply it to a function that computes the column: the view column is not what it returns', async () => {
    const r = await run(claim('value: { interval: string }[], nullable: false'), SOURCE)
    expect(embedRows(r, 'fc_computed_subscriptions')).toContain(
      `price_intervals: ${PRIVATE} | null`
    )
  }, 180_000)

  it('applies the value alone and keeps the null of the stored column', async () => {
    const r = await run(claim('value: { interval: string }[]'), SOURCE)
    expect(r.diagnostics).toEqual([])
    expect(embedRows(r, 'fc_billing_subscriptions')).toContain(`price_intervals: ${CLAIMED} | null`)
  }, 180_000)
})

describe('function overrides: a declaration that does not hold', () => {
  const SOURCE = "supabase.rpc('get_status', { name_param: 'x' })\n"
  const fn = (key: string, body: string): string => declare(`    '${key}': { ${body} },`)

  const CASES: [name: string, overrides: string, code: number, message: RegExp][] = [
    [
      'a routine the API does not serve',
      fn('public.nope()', "returns: { nullable: false }, reason: 'r'"),
      DiagnosticCode.OverridesUnknownRoutine,
      /'public\.nope\(\)': the API serves no function 'public\.nope'/,
    ],
    [
      'an overload that does not exist, naming the served ones',
      fn('public.get_status(integer)', "returns: { nullable: false }, reason: 'r'"),
      DiagnosticCode.OverridesUnknownRoutine,
      /names no overload the API serves of 'public\.get_status': 'public\.get_status\(text\)'/,
    ],
    [
      'a value for a result that is a database enum',
      fn('public.get_status(text)', "returns: { value: 'ONLINE' }, reason: 'r'"),
      DiagnosticCode.OverridesNarrowsEnum,
      /'public\.get_status\(text\)': 'returns\.value': 'public\.user_status' is a database enum/,
    ],
    [
      'a value for a column that is a database enum',
      fn(
        'public.get_username_and_status(text)',
        "returns: { fields: { status: { value: 'ONLINE' } } }, reason: 'r'"
      ),
      DiagnosticCode.OverridesNarrowsEnum,
      /'public\.get_username_and_status\(text\)': 'returns\.fields\.status': 'status' is a database enum/,
    ],
    [
      'an argument the function does not take',
      fn('public.fc_settings(text)', "args: { fields: { nope: { value: string } } }, reason: 'r'"),
      DiagnosticCode.OverridesUnknownMember,
      /has no argument 'nope' \('owner_name'\)/,
    ],
    [
      'an output column the function does not have',
      fn(
        'public.get_username_and_status(text)',
        "returns: { fields: { nope: { nullable: false } } }, reason: 'r'"
      ),
      DiagnosticCode.OverridesUnknownMember,
      /has no output column 'nope' \('username', 'status'\)/,
    ],
    [
      'columns declared for a function that returns one value',
      fn(
        'public.get_status(text)',
        "returns: { fields: { status: { nullable: false } } }, reason: 'r'"
      ),
      DiagnosticCode.OverridesResultForm,
      /'fields' declares the columns of rows, and 'public\.get_status\(text\)' returns one value/,
    ],
    [
      'a value declared for the rows of a table',
      fn('public.get_username_and_status(text)', "returns: { value: string }, reason: 'r'"),
      DiagnosticCode.OverridesResultForm,
      /'value' declares the whole result, which is the rows of a table/,
    ],
    [
      'a result declared for a function that returns void',
      fn('public.void_func()', "returns: { nullable: false }, reason: 'r'"),
      DiagnosticCode.OverridesVoidResult,
      /'public\.void_func\(\)' returns void: there is no result to declare/,
    ],
    [
      'a variant of a key the function does not take',
      fn(
        'public.fc_find_messages(text,text,bigint)',
        "args: { variants: [['search_username', 'nope']] }, reason: 'r'"
      ),
      DiagnosticCode.OverridesInvalidVariant,
      /a variant names 'nope', which is not an argument of/,
    ],
    [
      'a variant that leaves out a required argument another variant lists',
      fn(
        'public.fc_find_messages(text,text,bigint)',
        "args: { variants: [['search_username', 'search'], ['search']] }, reason: 'r'"
      ),
      DiagnosticCode.OverridesInvalidVariant,
      /'search_username' is a required argument that another variant lists/,
    ],
    [
      'the same key set twice',
      fn(
        'public.fc_find_messages(text,text,bigint)',
        "args: { variants: [['search_username'], ['search_username']] }, reason: 'r'"
      ),
      DiagnosticCode.OverridesInvalidVariant,
      /the key set \['search_username'\] is listed twice/,
    ],
    [
      'a value for the unnamed argument that takes the request body',
      fn(
        'public.polymorphic_function_with_unnamed_jsonb(jsonb)',
        "args: { fields: { '': { value: { a: number } } } }, reason: 'r'"
      ),
      DiagnosticCode.OverridesUnknownMember,
      /takes the request body as its one unnamed argument: '' is that body, not an argument a declaration can name/,
    ],
    [
      'a variant that names the request body',
      fn(
        'public.polymorphic_function_with_unnamed_jsonb(jsonb)',
        "args: { variants: [['']] }, reason: 'r'"
      ),
      DiagnosticCode.OverridesInvalidVariant,
      /takes the request body as its one unnamed argument: '' is that body/,
    ],
    [
      'a list of variants that is empty',
      fn('public.fc_find_messages(text,text,bigint)', "args: { variants: [] }, reason: 'r'"),
      DiagnosticCode.OverridesInvalidVariant,
      /'variants' lists no key set, which no call fits/,
    ],
    [
      'no reason',
      fn('public.get_status(text)', 'returns: { nullable: false }'),
      DiagnosticCode.OverridesMissingReason,
      /'public\.get_status\(text\)' needs a reason/,
    ],
    [
      'a field that is not one of returns',
      fn('public.get_status(text)', "returns: { nope: 1 }, reason: 'r'"),
      DiagnosticCode.OverridesInvalid,
      /'nope' is not a field of 'returns'/,
    ],
    [
      'a nullability for an argument',
      fn(
        'public.fc_settings(text)',
        "args: { fields: { owner_name: { nullable: false } } }, reason: 'r'"
      ),
      DiagnosticCode.OverridesInvalid,
      /'nullable' is not a field of an argument \(value\)/,
    ],
    [
      'a function declared twice',
      declare(`    'public.get_status(text)': { returns: { nullable: false }, reason: 'r' },
    'public.get_status(text)': { returns: { nullable: false }, reason: 'r' },`),
      DiagnosticCode.OverridesConflict,
      /'public\.get_status\(text\)' is declared twice/,
    ],
  ]

  it.each(CASES)(
    'rejects %s, and applies nothing of it',
    async (_name, overrides, code, message) => {
      const r = await run(overrides, SOURCE)
      expect(r.diagnostics.map((d) => d.code)).toContain(code)
      expect(r.diagnostics.map((d) => String(d.messageText)).join('\n')).toMatch(message)
      expect(r.text).not.toContain("Overrides['functions']")
    },
    180_000
  )

  it.each([
    [
      'an argument',
      fn(
        'public.fc_settings(text)',
        "args: { fields: { owner_name: { nullable: false } } }, reason: 'r'"
      ),
    ],
    [
      'an output column',
      fn(
        'public.get_username_and_status(text)',
        "returns: { fields: { status: { nope: 1 } } }, reason: 'r'"
      ),
    ],
  ])(
    'says once that a field of %s is not one, without also saying it declares nothing',
    async (_name, overrides) => {
      const r = await run(overrides, SOURCE)
      expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesInvalid])
      expect(r.warnings).toEqual([])
    },
    180_000
  )

  it.each([
    ['a value', "args: { fields: { '': { value: { a: number } } } }, reason: 'r'"],
    ['a variant', "args: { variants: [['']] }, reason: 'r'"],
  ])(
    'refuses %s for the request body with one diagnostic, and the call stays what the database says',
    async (_name, body) => {
      const r = await run(fn('public.polymorphic_function_with_unnamed_jsonb(jsonb)', body), SOURCE)
      expect(r.diagnostics).toHaveLength(1)
      expect(r.warnings).toEqual([])
      expect(r.text).not.toContain("Overrides['functions']")
    },
    180_000
  )

  it('points at the declaration in the overrides file', async () => {
    const r = await run(fn('public.nope()', "returns: { nullable: false }, reason: 'r'"), SOURCE)
    expect(r.diagnostics[0]).toMatchObject({ code: DiagnosticCode.OverridesUnknownRoutine })
    expect(String(r.diagnostics[0]!.messageText)).toMatch(/^src\/supabase\.overrides\.ts:3:5 /)
  }, 180_000)

  describe('warns, and goes on, when a declaration changes nothing', () => {
    const WARNED: [name: string, overrides: string, message: RegExp][] = [
      [
        'what a bounded proof of the generator already gives',
        fn('public.proof_count_messages(text)', "returns: { nullable: false }, reason: 'r'"),
        /nullable: false says what the generator already proves \(count\(\) never returns NULL/,
      ],
      [
        'a column that is not null in a function that returns one composite: any column of it can be',
        fn(
          'public.function_returning_row()',
          "returns: { fields: { status: { nullable: false } } }, reason: 'r'"
        ),
        /nullable: false for 'status' is not kept: a function that returns one composite can return a row of nulls/,
      ],
      [
        'every combination of the arguments the variants name, which restricts nothing',
        fn(
          'public.fc_find_messages(text,text,bigint)',
          "args: { variants: [['search'], ['in_channel'], ['search', 'in_channel'], []] }, reason: 'r'"
        ),
        /variants lists every combination of the arguments it names, which restricts nothing/,
      ],
      [
        'nothing at all',
        fn('public.get_status(text)', "reason: 'r'"),
        /'public\.get_status\(text\)' declares nothing/,
      ],
    ]

    it.each(WARNED)(
      'says so for %s',
      async (_name, overrides, message) => {
        const r = await run(overrides, SOURCE)
        expect(r.diagnostics).toEqual([])
        expect(warningsOf(r, message)).toHaveLength(1)
        expect(manifestOf(r).claims.every((c: { redundant: boolean }) => c.redundant)).toBe(true)
      },
      180_000
    )
  })
})

describe('function overrides: variants over some of the arguments', () => {
  const SOURCE = "supabase.rpc('fc_find_messages', { search_username: 'x' })\n"
  const find = (variants: string): string =>
    declare(
      `    'public.fc_find_messages(text,text,bigint)': { args: { variants: ${variants} }, reason: 'r' },`
    )

  it('leaves the arguments no variant lists as the catalog has them', async () => {
    const r = await run(find("[['search']]"), SOURCE)
    expect(r.diagnostics).toEqual([])
    // `search` is always sent, the name stays required and `in_channel` stays optional
    const entry = functionEntry(r.text, 'fc_find_messages')
    expect(entry).toContain('search_username: string | null\n')
    expect(entry).toContain('search: string | null\n')
    expect(entry).toContain('in_channel?: number | null\n')
    expect(entry).not.toContain('never')
  }, 180_000)

  it('reports one error for a misspelt key, not another for the argument it was meant to be', async () => {
    const r = await run(find("[['search_username', 'search'], ['search_usrname']]"), SOURCE)
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesInvalidVariant])
    expect(String(r.diagnostics[0]!.messageText)).toMatch(/a variant names 'search_usrname'/)
  }, 180_000)
})

describe('function overrides: variants of a STRICT function declared never NULL', () => {
  // `s34_strict_mixed(a, b DEFAULT NULL, c DEFAULT 3, d DEFAULT NULL)`: a result declared never NULL makes `b` and `d`
  // required (a call that leaves one out sends NULL, which a STRICT function answers with NULL), so a variant cannot
  // leave them out where another lists them
  const SOURCE = "supabase.rpc('s34_strict_mixed', { a: 1, b: 2, d: 'green' })\n"
  const mixed = (declaration: string): string =>
    declare(
      `    'public.s34_strict_mixed(integer,integer,integer,public.s34_color)': { ${declaration}, reason: 'r' },`
    )
  const NEVER_NULL = 'returns: { nullable: false }'

  it('refuses a variant that leaves out an argument that defaults to NULL', async () => {
    const r = await run(mixed(`${NEVER_NULL}, args: { variants: [['b', 'd'], []] }`), SOURCE)
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesInvalidVariant])
    expect(String(r.diagnostics[0]!.messageText)).toMatch(
      /'b', 'd' are required arguments that another variant lists/
    )
  }, 180_000)

  it('reports a misspelt key alone: the variant after it is not missing an argument the misspelt one lists', async () => {
    const r = await run(
      mixed(`${NEVER_NULL}, args: { variants: [['b', 'misspelled'], []] }`),
      SOURCE
    )
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesInvalidVariant])
    expect(String(r.diagnostics[0]!.messageText)).toMatch(/a variant names 'misspelled'/)
    // the same variants with the key spelt right: `b` is listed by a variant, so the empty one leaves it out
    const spelt = await run(mixed(`${NEVER_NULL}, args: { variants: [['b', 'd'], []] }`), SOURCE)
    expect(spelt.diagnostics.map((d) => String(d.messageText))).toEqual([
      expect.stringMatching(/'b', 'd' are required arguments that another variant lists/),
    ])
  }, 180_000)

  it('accepts the same variants where the result is not declared never NULL, or the argument has a value default', async () => {
    const open = await run(mixed("args: { variants: [['b', 'd'], []] }"), SOURCE)
    expect(open.diagnostics).toEqual([])
    const value = await run(mixed(`${NEVER_NULL}, args: { variants: [['c'], []] }`), SOURCE)
    expect(value.diagnostics).toEqual([])
    const listed = await run(
      mixed(`${NEVER_NULL}, args: { variants: [['b', 'd'], ['b', 'c', 'd']] }`),
      SOURCE
    )
    expect(listed.diagnostics).toEqual([])
    // every variant lists `b` and `d`: the call that carries them is the only one, `c` is the one that varies
    const entry = functionEntry(listed.text, 's34_strict_mixed')
    expect(entry).toContain('b: number\n')
    expect(entry).not.toContain('b?:')
  }, 180_000)
})

describe('function overrides: a function read as a field of a table', () => {
  // `fc_org_label(fc_orgs)` is a text and `fc_org_profile(fc_orgs)` a jsonb document: both are read as fields
  // (`select('id, fc_org_label')`), and the planner says they can be null
  const LABEL = 'public.fc_org_label(public.fc_orgs)'
  const PROFILE = 'public.fc_org_profile(public.fc_orgs)'
  const SOURCE = `
supabase.from('fc_orgs').select('id, fc_org_label')
supabase.from('fc_projects').select('id, fc_orgs(id, fc_org_label)')
supabase.from('fc_orgs').select('fc_org_label.max()')
supabase.from('fc_orgs').select('plan:fc_org_profile->>plan')
supabase.from('fc_orgs').select('fc_org_profile->seats')
supabase.from('fc_orgs').select('id, fc_org_label').eq('fc_org_label', 'A')
supabase.from('fc_orgs').select('plan:fc_org_profile->>plan').eq('fc_org_profile->>plan', 'free')
`
  const OPERAND = 'r|public|fc_orgs|id, fc_org_label|fc_org_label'
  const claims = (label: string, profile: string): string =>
    declare(
      `    '${LABEL}': { returns: { ${label} }, reason: 'a label is there' },\n    '${PROFILE}': { returns: { ${profile} }, reason: 'the profile has a plan' },`
    )
  const PLAN = "{ plan: 'free' | 'pro'; seats: number }"

  let generated: Run
  beforeAll(async () => {
    generated = await run(claims("value: 'A' | 'B', nullable: false", `value: ${PLAN}`), SOURCE)
  }, 180_000)

  it('gives the field the declared value and removes its null', () => {
    expect(generated.diagnostics).toEqual([])
    const value = claimOf(LABEL, 'returns', 'value')
    expect(entryOf(generated.text, 'r|public|fc_orgs|id, fc_org_label')).toContain(
      `fc_org_label: ${value} }>`
    )
    // the same field of an embedded relation
    expect(entryOf(generated.text, 'r|public|fc_projects|id, fc_orgs(id, fc_org_label)')).toContain(
      `fc_org_label: ${value} }>`
    )
  })

  it('keeps the null the planner says when the declaration is a value alone', async () => {
    const r = await run(claims("value: 'A' | 'B'", `value: ${PLAN}`), SOURCE)
    expect(entryOf(r.text, 'r|public|fc_orgs|id, fc_org_label')).toContain(
      `fc_org_label: ${claimOf(LABEL, 'returns', 'value')} | null }>`
    )
    // a filter compares against the value: its null is not a value to compare with
    expect(operandOf(r.text, OPERAND)).toBe(
      `'${OPERAND}': { type: ${claimOf(LABEL, 'returns', 'value')} }`
    )
  }, 180_000)

  it('removes the null from a field that has no declared value', async () => {
    const r = await run(claims('nullable: false', `value: ${PLAN}`), SOURCE)
    expect(entryOf(r.text, 'r|public|fc_orgs|id, fc_org_label')).toContain(
      'fc_org_label: string }>'
    )
    expect(operandOf(r.text, OPERAND)).toBe(`'${OPERAND}': { type: string }`)
  }, 180_000)

  it('gives a filter on the field the value a select of it returns', () => {
    expect(operandOf(generated.text, OPERAND)).toBe(
      `'${OPERAND}': { type: ${claimOf(LABEL, 'returns', 'value')} }`
    )
  })

  it('walks the declared value in a filter on a JSON path over the field', () => {
    const key = 'r|public|fc_orgs|plan:fc_org_profile->>plan|fc_org_profile->>plan'
    expect(operandOf(generated.text, key)).toBe(
      `'${key}': { type: PgrstJsonText<${claimOf(PROFILE, 'returns', 'value')} | null, [{ op: '->>'; key: 'plan' }]> }`
    )
  })

  it('records the declaration as applied where a filter read it', () => {
    const claim = manifestOf(generated).claims.find(
      (c: { routine?: string }) => c.routine === LABEL
    )
    expect(claim.applied).toContain(`operand ${OPERAND}`)
  })

  it('walks the declared value in a JSON path over the field', () => {
    const profile = claimOf(PROFILE, 'returns', 'value')
    expect(entryOf(generated.text, 'r|public|fc_orgs|plan:fc_org_profile->>plan')).toContain(
      `plan: PgrstJsonText<${profile} | null, [{ op: '->>'; key: 'plan' }]>`
    )
    expect(entryOf(generated.text, 'r|public|fc_orgs|fc_org_profile->seats')).toContain(
      `PgrstJson<${profile} | null, [{ op: '->'; key: 'seats' }]>`
    )
  })

  it('leaves a path over a field the file declares nothing of as the planner types it', async () => {
    const r = await run(
      declare(`    '${LABEL}': { returns: { nullable: false }, reason: 'a label is there' },`),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    expect(entryOf(r.text, 'r|public|fc_orgs|fc_org_profile->seats')).toContain(
      'seats: Json | null'
    )
  }, 180_000)

  it('applies the declared value to an aggregate of the field, and leaves its null to the planner', () => {
    expect(entryOf(generated.text, 'r|public|fc_orgs|fc_org_label.max()')).toContain(
      `max: ${claimOf(LABEL, 'returns', 'value')} | null`
    )
  })

  it('records the declaration as applied where a field read it', () => {
    const claim = manifestOf(generated).claims.find(
      (c: { routine?: string }) => c.routine === LABEL
    )
    expect(claim.applied).toEqual(
      expect.arrayContaining([
        'select r|public|fc_orgs|id, fc_org_label @ fc_org_label',
        'select r|public|fc_orgs|fc_org_label.max() @ max',
      ])
    )
  })
})

describe('function overrides: a JSON path or an aggregate over a column of the rows of a function', () => {
  // `users_payload_and_name()` returns `RETURNS TABLE(payload jsonb, name text)`, the stored `users.data` and `users.username`
  const ROUTINE = 'public.users_payload_and_name()'
  const SOURCE = `supabase.rpc('users_payload_and_name').select('kind:payload->>kind, name.max()')
supabase.rpc('users_payload_and_name').select('payload, name').eq('payload->>kind', 'a')\n`
  const KEY = 'f|public|users_payload_and_name|kind:payload->>kind, name.max()'
  const OPERAND = 'f|public|users_payload_and_name|payload, name|payload->>kind'
  const fields = (body: string): string =>
    declare(`    '${ROUTINE}': { returns: { fields: { ${body} } }, reason: 'r' },`)
  let untraced: AcquiredSchema
  beforeAll(() => {
    untraced = {
      ...acquired,
      supplementary: {
        ...acquired.supplementary,
        functions: acquired.supplementary.functions.map((f) =>
          f.name === 'users_payload_and_name' ? { ...f, language: 'plpgsql', source: null } : f
        ),
      },
    }
  })

  it('walks the value the file declares of the column, and applies it to the aggregate', async () => {
    const r = await run(
      fields("payload: { value: { kind: 'a' | 'b' } }, name: { value: 'ada' | 'bob' }"),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    const entry = entryOf(r.text, KEY)
    expect(entry).toContain(
      `kind: PgrstJsonText<${claimOf(ROUTINE, 'returns', 'fields', 'payload', 'value')} | null, [{ op: '->>'; key: 'kind' }]>`
    )
    expect(entry).toContain(`max: ${claimOf(ROUTINE, 'returns', 'fields', 'name', 'value')} | null`)
    // a filter on the path compares against the same walked value
    expect(entryOf(r.text, OPERAND)).toContain(
      `type: PgrstJsonText<${claimOf(ROUTINE, 'returns', 'fields', 'payload', 'value')} | null, [{ op: '->>'; key: 'kind' }]>`
    )
  }, 180_000)

  it('walks the value of the column of the stored table when the function declares nothing of it', async () => {
    const r = await run(
      declare(
        `    '${ROUTINE}': { returns: { fields: { name: { nullable: false } } }, reason: 'r' },`,
        "    'public.users.data': { read: { value: { kind: 'a' | 'b' } }, reason: 'r' },\n    'public.users.username': { read: { value: 'ada' | 'bob' }, reason: 'r' },"
      ),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    const entry = entryOf(r.text, KEY)
    expect(entry).toContain(
      `PgrstJsonText<${"OV.Overrides['columns']['public.users.data']['read']['value']"} | null, [{ op: '->>'; key: 'kind' }]>`
    )
    expect(entryOf(r.text, OPERAND)).toContain(
      "PgrstJsonText<OV.Overrides['columns']['public.users.data']['read']['value'] | null,"
    )
    expect(entry).toContain(
      "max: OV.Overrides['columns']['public.users.username']['read']['value'] | null"
    )
  }, 180_000)

  it('walks a declared value for a column the body of the function does not trace', async () => {
    const r = await run(fields("payload: { value: { kind: 'a' | 'b' } }"), SOURCE, untraced)
    expect(r.diagnostics).toEqual([])
    expect(entryOf(r.text, KEY)).toContain(
      `PgrstJsonText<${claimOf(ROUTINE, 'returns', 'fields', 'payload', 'value')} | null, [{ op: '->>'; key: 'kind' }]>`
    )
  }, 180_000)

  it('leaves a path over an untraced column as the planner types it when the file declares no value of it', async () => {
    const r = await run(fields('name: { value: string }'), SOURCE, untraced)
    const entry = entryOf(r.text, KEY)
    expect(entry).toContain('kind: string | null')
    expect(entry).not.toContain('unknown')
    // a filter on a path nothing is known of is not typed as a value: it compares with anything
    expect(entryOf(r.text, OPERAND)).toContain('type: unknown')
  }, 180_000)
})

describe('function overrides: the routine claim and the column claim of the same field', () => {
  it('takes the value of the routine and the null the column claim removes', async () => {
    const r = await run(
      declare(
        `    'public.get_messages(public.users)': { returns: { fields: { message: { value: 'b' } } }, reason: 'the routine says b' },`,
        `    'public.messages.message': { read: { value: 'a', nullable: false }, reason: 'the column says a' },`
      ),
      "supabase.from('users').select('username, get_messages(id, message)')\n"
    )
    expect(r.diagnostics).toEqual([])
    const entry = entryOf(r.text, 'r|public|users|username, get_messages(id, message)')
    expect(entry).toContain(
      `message: ${claimOf('public.get_messages(public.users)', 'returns', 'fields', 'message', 'value')} }>[]`
    )
    // the null the column claim removes stays removed: the routine claim says nothing about it
    expect(entry).not.toMatch(/message: [^;}]*\| null/)
  }, 180_000)
})

describe('function overrides: the run the cache and the watchers key on', () => {
  const SOURCE = "supabase.rpc('fc_settings', { owner_name: 'ada' })\n"
  const claim = (value: string, reason = 'r'): string =>
    declare(
      `    'public.fc_settings(text)': { returns: { value: ${value} }, reason: '${reason}' },`
    )

  it('changes the identity of a run when a function declaration changes, even one the declarations do not print', async () => {
    const p = await createTempProject(acquired, {
      'src/app.ts': SOURCE,
      [OVERRIDES]: claim('{ theme: string }'),
    })
    try {
      const generate = () =>
        generateDeclarations({
          configFileName: p.configFileName,
          options: {
            ...p.options,
            defaultSchema: 'public',
            unplanned: 'error',
            overrides: OVERRIDES,
          },
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
      const a = await generate()
      expect((await generate()).identity).toBe(a.identity)
      // the declarations refer to the value by type: a new shape changes the file, and the check file's assertion only
      p.write(OVERRIDES, claim('{ theme: string; size: number }'))
      const b = await generate()
      expect(b.text).toBe(a.text)
      expect(b.overrides!.manifest.text).not.toBe(a.overrides!.manifest.text)
      expect(b.identity).not.toBe(a.identity)
      expect(b.watchedFiles).toContain(join(p.dir, OVERRIDES))
      // a new reason is in the manifest alone
      p.write(OVERRIDES, claim('{ theme: string; size: number }', 'another reason'))
      const c = await generate()
      expect(c.text).toBe(b.text)
      expect(c.overrides!.checkFile.text).toBe(b.overrides!.checkFile.text)
      expect(c.overrides!.manifest.text).not.toBe(b.overrides!.manifest.text)
      expect(c.identity).not.toBe(b.identity)
    } finally {
      p.remove()
    }
  }, 180_000)
})

describe('function overrides: a computed field or relationship whose argument has no name', () => {
  // `s15_orgs_subscriptions(s15_orgs)` and `s15_orgs_label(s15_orgs)` take their row by position: PostgREST offers no
  // call of them, and reads them as the relationship and the field of `s15_orgs`
  const SOURCE = `
supabase.from('s15_orgs').select('id, s15_orgs_label, s15_orgs_subscriptions(id, plan)')
`
  const RELATIONSHIP = 'public.s15_orgs_subscriptions(public.s15_orgs)'
  const FIELD = 'public.s15_orgs_label(public.s15_orgs)'

  it('applies the columns it declares to the rows of the relationship, and a value to the field', async () => {
    const r = await run(
      declare(`    '${RELATIONSHIP}': {
      returns: { fields: { plan: { value: 'free' | 'pro' } } },
      reason: 'a subscription is on one of two plans',
    },
    '${FIELD}': {
      returns: { value: 'ACME' | 'GLOBEX', nullable: false },
      reason: 'the two orgs there are',
    },`),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    const select = entryOf(
      r.text,
      'r|public|s15_orgs|id, s15_orgs_label, s15_orgs_subscriptions(id, plan)'
    )
    expect(select).toContain(`plan: ${claimOf(RELATIONSHIP, 'returns', 'fields', 'plan', 'value')}`)
    expect(select).toContain(`s15_orgs_label: ${claimOf(FIELD, 'returns', 'value')}`)
    expect(manifestOf(r).claims.every((c: { redundant: boolean }) => !c.redundant)).toBe(true)
  }, 180_000)

  it.each([RELATIONSHIP, FIELD])(
    'rejects an args declaration of %s: it is not a call',
    async (key) => {
      const r = await run(
        declare(`    '${key}': { args: { variants: [[]] }, reason: 'r' },`),
        SOURCE
      )
      expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesUnknownMember])
      expect(String(r.diagnostics[0]!.messageText)).toMatch(
        /is served as a computed field or relationship, not as a call, so it has no arguments to declare/
      )
    },
    180_000
  )

  it('still names no function the API serves for one that is neither', async () => {
    const r = await run(
      declare(
        `    'public.s15_orgs_nope(public.s15_orgs)': { returns: { nullable: false }, reason: 'r' },`
      ),
      SOURCE
    )
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesUnknownRoutine])
  }, 180_000)
})

describe('function overrides: a computed field that is only ordered by', () => {
  // an order column is accepted or not: its type is not printed, so a declaration about the field changes nothing
  // of what is, and is not recorded as having
  const FIELD = 'public.s15_orgs_label(public.s15_orgs)'
  const OVERRIDES_TEXT = declare(`    '${FIELD}': {
      returns: { value: 'ACME' | 'GLOBEX', nullable: false },
      reason: 'the two orgs there are',
    },`)

  it('says the declaration changes nothing, and records no application of it', async () => {
    const r = await run(
      OVERRIDES_TEXT,
      `supabase.from('s15_orgs').select('id').order('s15_orgs_label')\n`
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([
      expect.stringMatching(
        /\(returns\) changes nothing: no generated type or call is affected by it/
      ),
    ])
    expect(manifestOf(r).claims.map((c: { applied: string[] }) => c.applied)).toEqual([[]])
  }, 180_000)

  it('still applies it where the field is selected', async () => {
    const r = await run(
      OVERRIDES_TEXT,
      `supabase.from('s15_orgs').select('id, s15_orgs_label').order('s15_orgs_label')\n`
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([])
    const [claim] = manifestOf(r).claims as { applied: string[] }[]
    expect(claim!.applied).toHaveLength(1)
  }, 180_000)
})

describe('function overrides: a function whose name is quoted', () => {
  const SOURCE = `
supabase.from('s15_orgs').select('id, s15_OrgPlans(id, plan)')
`
  const QUOTED = 'public."s15_OrgPlans"(public.s15_orgs)'

  it('is named by the signature the catalog writes', async () => {
    const r = await run(
      declare(
        `    '${QUOTED}': { returns: { fields: { plan: { value: 'free' | 'pro' } } }, reason: 'two plans' },`
      ),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
  }, 180_000)

  it('offers the overloads of a quoted name when the arguments are not any of them', async () => {
    const r = await run(
      declare(`    'public."s15_OrgPlans"(text)': { returns: { nullable: false }, reason: 'r' },`),
      SOURCE
    )
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesUnknownRoutine])
    expect(String(r.diagnostics[0]!.messageText)).toContain(`'${QUOTED}'`)
  }, 180_000)
})

describe('function overrides: a computed field whose function has defaulted arguments besides the row', () => {
  // `s16_orgs_tag(org s15_orgs, prefix text DEFAULT '')`: PostgREST reads it as the field `s16_orgs_tag` of `s15_orgs`,
  // and its signature has both arguments
  const SOURCE = `
supabase.from('s15_orgs').select('id, s16_orgs_tag')
`
  const FIELD = 'public.s16_orgs_tag(public.s15_orgs,text)'

  it('applies the value it declares to the field', async () => {
    const r = await run(
      declare(`    '${FIELD}': {
      returns: { value: 'ACME' | 'GLOBEX', nullable: false },
      reason: 'the two orgs there are',
    },`),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    const select = entryOf(r.text, 'r|public|s15_orgs|id, s16_orgs_tag')
    expect(select).toContain(`s16_orgs_tag: ${claimOf(FIELD, 'returns', 'value')}`)
    expect(manifestOf(r).claims.every((c: { redundant: boolean }) => !c.redundant)).toBe(true)
  }, 180_000)

  it('does not take the row alone for the signature', async () => {
    const r = await run(
      declare(
        `    'public.s16_orgs_tag(public.s15_orgs)': { returns: { nullable: false }, reason: 'r' },`
      ),
      SOURCE
    )
    expect(r.diagnostics.map((d) => d.code)).toEqual([DiagnosticCode.OverridesUnknownRoutine])
    expect(String(r.diagnostics[0]!.messageText)).toContain(`'${FIELD}'`)
  }, 180_000)
})

describe('function overrides: a computed field that is only filtered by', () => {
  // a filter compares against the value of the field, whose NULL it does not see: a declaration that only removes the
  // NULL changes nothing of what is printed, and is not recorded as having. One that declares a value does change the
  // operand
  const FIELD = 'public.s15_orgs_label(public.s15_orgs)'
  const FILTERED = `supabase.from('s15_orgs').select('id').eq('s15_orgs_label', 'ACME')\n`
  const nullability = declare(`    '${FIELD}': {
      returns: { nullable: false },
      reason: 'every org has a name',
    },`)

  it('says a declaration of the NULL alone changes nothing, and records no application of it', async () => {
    const r = await run(nullability, FILTERED)
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([
      expect.stringMatching(
        /\(returns\) changes nothing: no generated type or call is affected by it/
      ),
    ])
    expect(manifestOf(r).claims.map((c: { applied: string[] }) => c.applied)).toEqual([[]])
  }, 180_000)

  it('still records it where the field is selected', async () => {
    const r = await run(
      nullability,
      `supabase.from('s15_orgs').select('id, s15_orgs_label').eq('s15_orgs_label', 'ACME')\n`
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([])
    const [claim] = manifestOf(r).claims as { applied: string[] }[]
    expect(claim!.applied).toHaveLength(1)
  }, 180_000)

  it('still records a declared value, which is the type the filter compares against', async () => {
    const r = await run(
      declare(`    '${FIELD}': {
      returns: { value: 'ACME' | 'GLOBEX', nullable: false },
      reason: 'the two orgs there are',
    },`),
      FILTERED
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))).toEqual([])
    const [claim] = manifestOf(r).claims as { applied: string[] }[]
    expect(claim!.applied).toHaveLength(1)
  }, 180_000)
})
