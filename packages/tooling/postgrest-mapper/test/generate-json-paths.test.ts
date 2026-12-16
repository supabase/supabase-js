import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateText, withThemeCheck } from './support/declarations'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** The entry printed for `key`, from `'key': {` to its closing brace. */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The operand entry for `key`: one line */
function operandOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n', start))
}

const SELECT = `username, a:data->theme, t:data->>theme, k:data->theme->0->>x, n:data->"0"->>x, i:data->0->>x`
const KEY = `r|public|users|${SELECT}`
const CHAIN = `supabase.from('users').select('${SELECT}')`

// the planner knows the operator and whether each step is a key or an index; the declarations keep them
describe('JSON paths in the generated declarations', () => {
  it('prints every step with its operator, a key apart from an index', async () => {
    const text = await generateText(withThemeCheck(acquired), CHAIN)
    const row = entryOf(text, KEY)
    expect(row).toContain("[{ op: '->'; key: 'theme' }]>")
    expect(row).toContain(
      "PgrstJsonText<SupabaseColumnType<'public.users.data', { theme: 'light' | 'dark' }> | null, [{ op: '->>'; key: 'theme' }]>"
    )
    expect(row).toContain(
      "[{ op: '->'; key: 'theme' }, { op: '->'; index: 0 }, { op: '->>'; key: 'x' }]>"
    )
    expect(row).toContain("[{ op: '->'; key: '0' }, { op: '->>'; key: 'x' }]>")
    expect(row).toContain("[{ op: '->'; index: 0 }, { op: '->>'; key: 'x' }]>")
    // each path is the expression it reads, one apart from another
    const sources = /sources: \{ (.*) \}/.exec(row)?.[1] ?? ''
    for (const expr of [
      String.raw`\u0000data->\'theme\'`,
      String.raw`\u0000data->>\'theme\'`,
      String.raw`\u0000data->\'theme\'->0->>\'x\'`,
      String.raw`\u0000data->\'0\'->>\'x\'`,
      String.raw`\u0000data->0->>\'x\'`,
    ]) {
      expect(sources).toContain(`'${expr}'`)
    }
  }, 120_000)

  it('types the paths against the shape of the column, and a filter on one narrows only that expression', async () => {
    const text = await generateText(
      withThemeCheck(acquired),
      `
      supabase.from('users').select('${SELECT}').not('data->>theme', 'is', null)
      supabase.from('users').select('${SELECT}').not('data->theme', 'is', null)
    `
    )
    const filter = operandOf(text, `r|public|users|${SELECT}|data->>theme`)
    expect(filter).toContain('expr:')
    expect(filter).not.toContain('jnull')
    // a `->` path says whether a JSON null can be its value: an IS NOT NULL keeps that one
    expect(operandOf(text, `r|public|users|${SELECT}|data->theme`)).toContain('jnull: import(')

    const checked = typecheckConsumer({
      files: {
        'db.d.ts': text,
        'helpers.ts': `${TYPE_HELPERS}type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never\nexport type Data<P> = Ok<P> extends { data: infer D } ? D : never\n`,
        'app.ts': `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
const plain = supabase.from('users').select('${SELECT}')
const text = supabase.from('users').select('${SELECT}').not('data->>theme', 'is', null)
const arrow = supabase.from('users').select('${SELECT}').not('data->theme', 'is', null)
type Row = Data<typeof plain>[number]
type TextRow = Data<typeof text>[number]
type ArrowRow = Data<typeof arrow>[number]
// the column is nullable: a path reads SQL NULL as null
export type Plain = Expect<Equal<Row['t'], 'light' | 'dark' | null>>
// a numeric key and an index are not each other's value, and neither is a member of the shape
export type Key = Expect<Equal<Row['n'], null>>
export type Index = Expect<Equal<Row['i'], null>>
// IS NOT NULL on the text expression removes its null, and no other expression's
export type TextOnly = Expect<Equal<TextRow['t'], 'light' | 'dark'>>
export type TextKeepsOthers = Expect<Equal<TextRow['a'], Row['a']>>
// the same test on the \`->\` path: the theme is never a JSON null, so only SQL NULL is left to remove
export type ArrowOnly = Expect<Equal<ArrowRow['a'], 'light' | 'dark'>>
export type ArrowKeepsText = Expect<Equal<ArrowRow['t'], Row['t']>>
`,
      },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 120_000)
})
