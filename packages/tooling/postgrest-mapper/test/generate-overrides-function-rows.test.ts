import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const DECLARED = `export type Overrides = {
  columns: {
    'public.messages.message': { read: { nullable: false, value: 'a' | 'b' }, reason: 'message is always one of two words' },
    'public.users.status': { read: { nullable: false }, reason: 'every user has a status' },
    'public.users.catchphrase': { read: { nullable: false, value: 'z' }, reason: 'every user has a catchphrase' },
  }
}
`

const SOURCE = `
supabase.from('users').select('username, get_messages(id, message, data)')
supabase.from('users').select('username, claim_untraced_messages(id, message, data)')
supabase.from('users').select('username, claim_joined_messages(id, message, data)')
supabase.from('users').select('username, get_messages(id, message)').eq('get_messages.message', 'a')
supabase.from('users').select('username, claim_untraced_messages(id, message)').eq('claim_untraced_messages.message', 'a')
supabase.from('users').select('username, claim_joined_messages(id, message)').eq('claim_joined_messages.message', 'a')
supabase.rpc('get_username_and_status', { name_param: 'x' })
supabase.rpc('function_returning_row')
`

let generated: GenerateDeclarationsResult
beforeAll(async () => {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: DECLARED })
  try {
    generated = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}, 180_000)

/** The entry printed for `key`, from `'key': {` to its closing brace */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The overrides module a claim is referenced from, shortened to `OV` */
const shortened = (text: string): string =>
  text.replaceAll(/import\('[^']*supabase\.overrides\.js'\)/g, 'OV')

const CLAIMED = "OV.Overrides['columns']['public.messages.message']['read']['value']"

/** The rows of the computed relationship `name`, embedded in `users` with `id, message, data` */
function embedRows(name: string): string {
  const entry = shortened(
    entryOf(generated.text, `r|public|users|username, ${name}(id, message, data)`)
  )
  const rows = new RegExp(`${name}: PgrstObject<\\{(.*?)\\}>\\[\\]`).exec(entry)?.[1]
  expect(rows).toBeDefined()
  return rows!
}

/** The `row:` of the call of `name` that selects every column */
function callRow(name: string): string {
  const row = /row: (.*)\n/.exec(entryOf(generated.text, `f|public|${name}|*`))?.[1]
  expect(row).toBeDefined()
  return shortened(row!)
}

/** The operand `name` of the computed relationship `relationship`, embedded in `users` with `id, message` */
function operandOf(relationship: string): string {
  const key = `r|public|users|username, ${relationship}(id, message)|${relationship}.message`
  const start = generated.text.indexOf(`\n    '${key}': `)
  expect(start).toBeGreaterThanOrEqual(0)
  return shortened(generated.text.slice(start + 1, generated.text.indexOf('\n', start + 1))).trim()
}

describe('a column claim reaches the rows of a function when the body proves the identity', () => {
  it('applies the value and the non-null of a column a SETOF composite body passes through', () => {
    expect(generated.diagnostics).toEqual([])
    const rows = embedRows('get_messages')
    // `SELECT * FROM messages`: the claim removes the null the column has in the table, and gives its value
    expect(rows).toContain(`message: ${CLAIMED}; data:`)
    // a column nobody claimed keeps what the table says
    expect(rows).toContain('data: Json | null')
  })

  it('applies the claim to the columns of RETURNS TABLE the body selects from a stored column', () => {
    expect(callRow('get_username_and_status')).toContain(
      "status: SupabaseDatabase['public']['Enums']['user_status'] }"
    )
  })

  it('leaves a body the tracer does not read as it was, nullable and the catalog type', () => {
    expect(embedRows('claim_untraced_messages')).toContain('message: string | null; data:')
  })

  it('applies the value but keeps the null a LEFT JOIN adds, whatever the claim says', () => {
    expect(embedRows('claim_joined_messages')).toContain(`message: ${CLAIMED} | null; data:`)
  })

  it('applies the value but keeps every field of a single composite nullable: it can be a null composite', () => {
    const row = callRow('function_returning_row')
    expect(row).toContain("status: SupabaseDatabase['public']['Enums']['user_status'] | null")
    expect(row).toContain(
      "catchphrase: OV.Overrides['columns']['public.users.catchphrase']['read']['value'] | null"
    )
  })
})

describe('a filter on a column of the rows of a function compares against what a select of it returns', () => {
  it('gives the claimed value to a column the body passes through', () => {
    expect(operandOf('get_messages')).toBe(
      `'r|public|users|username, get_messages(id, message)|get_messages.message': { type: ${CLAIMED}; embed: ['get_messages'] }`
    )
  })

  it('gives the claimed value to a column the body reads through a join, whose null a select keeps', () => {
    expect(operandOf('claim_joined_messages')).toContain(`type: ${CLAIMED};`)
  })

  it('leaves a column of a body the tracer does not read as the catalog type', () => {
    expect(operandOf('claim_untraced_messages')).toContain('type: string;')
  })
})

/** The `Returns` of the function `name` in `SupabaseDatabase`, its members on one line each */
function returnsOf(name: string): string {
  const start = generated.text.indexOf(`\n        ${name}: {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = shortened(
    generated.text.slice(start, generated.text.indexOf('\n        }', start + 1))
  )
  const returns = /Returns: ([\s\S]*?)(?:\n {10}SetofOptions|$)/.exec(entry)?.[1]
  expect(returns).toBeDefined()
  return returns!
}

describe('the Returns of a function carries what a select of its rows does', () => {
  it('applies the value and the non-null of a column a SETOF composite body passes through', () => {
    const returns = returnsOf('fc_find_messages')
    expect(returns).toContain(`message: ${CLAIMED}\n`)
    // a column nobody claimed keeps what the table says
    expect(returns).toContain('data: Json | null')
  })

  it('applies the claim to the columns of RETURNS TABLE the body selects from a stored column', () => {
    expect(returnsOf('get_username_and_status')).toContain(
      "status: SupabaseDatabase['public']['Enums']['user_status']\n"
    )
  })

  it('leaves a body the tracer does not read as it was, nullable and the catalog type', () => {
    expect(returnsOf('claim_untraced_messages')).toContain('message: string | null')
  })

  it('applies the value but keeps the null a LEFT JOIN adds, whatever the claim says', () => {
    expect(returnsOf('claim_joined_messages')).toContain(`message: ${CLAIMED} | null`)
  })

  it('applies the value but keeps every field of a single composite nullable: it can be a null composite', () => {
    const returns = returnsOf('function_returning_row')
    expect(returns).toContain("status: SupabaseDatabase['public']['Enums']['user_status'] | null")
    expect(returns).toContain(
      "catchphrase: OV.Overrides['columns']['public.users.catchphrase']['read']['value'] | null"
    )
  })
})
