import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { typecheckConsumer } from './support/consumer'
import { generateText } from './support/declarations'

/**
 * A select the scanner cannot connect to a chain (a builder reassigned under a condition) is paired with every relation
 * of its file, and each pairing is planned. The planner accepts a select naming a column the relation lacks and reports
 * it unresolved, which the printer cannot type: the real relation's entry is wanted, the guessed ones are not.
 */
const source = `
declare const supabase: any
declare const cond: boolean

export async function updateUser() {
  let update = supabase.from('users').update({ status: 'ONLINE' }).eq('username', 'a')
  if (cond) update = update.neq('username', 'b')
  return update.select('username, data').maybeSingle()
}

export async function listChannels() {
  return supabase.from('channels').select('id')
}
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const keysOf = (text: string): string[] =>
  [...text.matchAll(/^ {4}'([rwfc]\|[^']*)': \{$/gm)].map((m) => m[1]!)

describe('the pairings of a select the scanner could not connect', () => {
  let text: string
  beforeAll(async () => {
    text = await generateText(acquired, source)
  }, 180_000)

  it('leaves out the pairing the printer cannot type', () => {
    const keys = keysOf(text)
    // `username` is no column of `channels`: no error entry is printed for the guess
    expect(keys.filter((k) => k.includes('|channels|'))).toEqual(['r|public|channels|id'])
    expect(text).not.toContain('unresolved select item')
  })

  it('keeps the pairings it can type', () => {
    expect(keysOf(text).filter((k) => k.includes('|users|'))).toEqual([
      'r|public|users|username, data',
      'w|public|users|username, data',
    ])
  })

  it('types the declarations', () => {
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  })
})
