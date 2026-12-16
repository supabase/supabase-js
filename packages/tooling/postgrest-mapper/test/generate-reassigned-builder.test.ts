import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateText } from './support/declarations'

/**
 * A select the scanner cannot connect to a chain (a builder reassigned under a condition) is paired with every relation
 * of its file, and each pairing is planned. When the select names a column the paired relation lacks, the planner
 * reports the item unresolved and the printer writes an error entry. For the relation the chain really targets that
 * entry is the diagnostic of the typo (the consumer rejects the builder with it): nothing else would carry it, because
 * the scanner does not follow the reassigned builder.
 */
const source = `
declare const supabase: any
declare const cond: boolean

export async function updateUser() {
  let update = supabase.from('users').update({ status: 'ONLINE' }).eq('username', 'a')
  if (cond) update = update.neq('username', 'b')
  return update.select('username, usernmae').maybeSingle()
}
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

describe('a select on a reassigned builder', () => {
  it('keeps the error entry of a select that names no column of the relation', async () => {
    const text = await generateText(acquired, source)
    const start = text.indexOf(`'w|public|users|username, usernmae': {`)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(text.slice(start, text.indexOf('\n    }', start))).toContain(
      'error: "unresolved select item'
    )
  }, 180_000)
})
