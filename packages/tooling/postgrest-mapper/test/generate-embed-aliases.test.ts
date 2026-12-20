import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { typecheckConsumer } from './support/consumer'
import { generateText } from './support/declarations'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const declarationsOf = (source: string): Promise<string> => generateText(acquired, source)

/** The only entry of `SupabaseSelects`, from its key to its closing brace. */
function onlyEntry(text: string): string {
  const start = text.indexOf('interface SupabaseSelects {')
  expect(start).toBeGreaterThanOrEqual(0)
  const end = text.indexOf('\n  }', start)
  return text.slice(start, end)
}

describe('embeds that share an alias', () => {
  it('prints one entry per alias, the one whose value the row holds', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('id, x:users(username), x:channels(id)')`
    )
    const entry = onlyEntry(text)
    // the later embed holds the key of the row, as it does in a JSON object
    expect(entry).toMatch(/\bx: PgrstObject<\{ id: number \}>/)
    expect(entry.match(/^\s+x: \{ path:/gm)).toHaveLength(1)
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('prints the embeds nested in the replaced one as candidates that output nothing', async () => {
    const text = await declarationsOf(
      `supabase.from('users').select('x:messages(id, channels(id)), x:messages(id, users(username))')`
    )
    const entry = onlyEntry(text)
    expect(entry).toContain("path: ['x', 'users']")
    // the request holds both nodes: a legacy name may resolve through the replaced one, so its child is a candidate
    expect(entry).toMatch(/'x\.channels': \{[^}]*outputs: \[\]/s)
    expect(entry).not.toContain("outputs: [['x', 'channels']]")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('keeps the entry of an embed that shares its alias with a plain field', async () => {
    const text = await declarationsOf(`supabase.from('messages').select('x:id, x:users(username)')`)
    const entry = onlyEntry(text)
    expect(entry).toMatch(/\bx: PgrstObject<\{ username: /)
    expect(entry.match(/^\s+x: \{ path:/gm)).toHaveLength(1)
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)
})

describe('embeds that share a key without an alias', () => {
  it('prints one entry for the same relation spread twice, listing the outputs of both', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('...channels(id), ...channels(slug)')`
    )
    const entry = onlyEntry(text)
    expect(entry.match(/^\s+channels: \{ path:/gm)).toHaveLength(1)
    expect(entry).toContain("outputs: [['id'], ['slug']]")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('prints one entry for a spread and an embed of the same relation', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('...channels(id), channels(slug)')`
    )
    const entry = onlyEntry(text)
    expect(entry.match(/^\s+channels: \{ path:/gm)).toHaveLength(1)
    expect(entry).toContain("outputs: [['id'], ['channels']]")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('lists as outputs of a spread only the members the row holds', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('...users(username, data), ...channels(data)')`
    )
    const entry = onlyEntry(text)
    // the key `data` is the value of either spread: a referenced operation can move the earlier one to the back
    expect(entry).toContain("path: ['users']; outputs: [['username'], ['data']]")
    expect(entry).toContain("path: ['channels']; outputs: [['data']]")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)
})

describe('the relation each segment of an embed path embeds', () => {
  it('is printed where an alias hides it, and left out where the key is the relation', async () => {
    const text = await declarationsOf(
      `supabase.from('users').select('msgs:messages(id, channels(id), c:channels(id))')`
    )
    const entry = onlyEntry(text)
    expect(entry).toContain("path: ['msgs']; rels: ['messages']; outputs:")
    expect(entry).toContain("path: ['msgs', 'channels']; rels: ['messages', 'channels']; outputs:")
    expect(entry).toContain("path: ['msgs', 'c']; rels: ['messages', 'channels']; outputs:")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('is left out where every key is the relation', async () => {
    const text = await declarationsOf(`supabase.from('users').select('messages(id, channels(id))')`)
    expect(onlyEntry(text)).not.toContain('rels:')
  }, 180_000)

  it('names the relation of a spread and of the embeds below it', async () => {
    const text = await declarationsOf(
      `supabase.from('users').select('...messages(id, c:channels(id))')`
    )
    const entry = onlyEntry(text)
    expect(entry).toContain("path: ['messages', 'c']; rels: ['messages', 'channels']; outputs:")
  }, 180_000)

  it('lists every relation an entry that merges embeds of one key holds at a segment', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('x:users(username), x:channels(id)')`
    )
    // one entry per alias: the later embed holds the key, so it is the only relation left
    expect(onlyEntry(text)).toContain("path: ['x']; rels: ['channels']; outputs:")
  }, 180_000)
})

describe('embeds whose paths split the same key differently', () => {
  // `"messages.channels"` is one path segment and `messages` + `channels` are two, yet both print the key
  // `messages.channels`: the entry cannot tell them apart, so it is refused, and the rest of the project still generates
  const select = `'username, "messages.channels":messages(id), messages(channels(id))'`

  it('refuses the entry and does not abort the generation of the others', async () => {
    const text = await declarationsOf(
      `supabase.from('users').select(${select})\nsupabase.from('users').select('username')`
    )
    expect(text).toContain(`error: "unresolved select item \`messages.channels\``)
    expect(text).toMatch(/'r\|public\|users\|username': \{\s+row: PgrstObject<\{ username: /)
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)
})
