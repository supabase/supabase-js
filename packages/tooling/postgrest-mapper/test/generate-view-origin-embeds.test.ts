import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { typecheckConsumer } from './support/consumer'
import { generateText } from './support/declarations'

/**
 * The to-one embeds of a view whose key columns come from a base table outside the exposed schemas (the `vo_*`
 * relations of the stack's `00000000000005_view_origin_embeds.sql`). The planner cannot prove such a key (the catalog
 * has no NOT NULL for a view's columns); the printer proves it from the trace of the view and the base table's key.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** The row of the entry of `select` on `relation`: from `'key': {` to its closing brace, the first `row:` line */
function rowOf(text: string, relation: string, select: string): string {
  const key = `r|public|${relation}|${select}`
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n    }', start))
  const row = /row: (.*)\n/.exec(entry)?.[1]
  expect(row).toBeDefined()
  return row!
}

/** Whether the embed written `name: PgrstObject<...>` in a row is nullable, whatever its fields are */
function embedIsNullable(row: string, name: string): boolean {
  const start = row.indexOf(`${name}: PgrstObject<{`)
  expect(start).toBeGreaterThanOrEqual(0)
  // the embed's own object has no nested braces in these selects: its `}>` closes it
  const end = row.indexOf('}>', start)
  return row.slice(end, end + 10).startsWith('}> | null')
}

const entries: [relation: string, select: string, nullable: boolean, why: string][] = [
  [
    'vo_projects',
    'id, org:vo_orgs(slug)',
    false,
    'a pass-through view of a NOT NULL validated key',
  ],
  [
    'vo_members',
    'id, org:vo_orgs(slug)',
    true,
    'the key column comes from the nullable side of a LEFT JOIN',
  ],
  [
    'vo_projects_mat',
    'id, org:vo_orgs(slug)',
    true,
    'a materialized view proves nothing about its rows',
  ],
  ['vo_checked_projects', 'id, org:vo_orgs(slug)', true, 'the base table key is NOT VALID'],
  ['vo_projects', 'id, org:vo_orgs_view(slug)', true, 'the embed targets a view'],
  ['vo_pair_projects', 'id, pair:vo_pairs(label)', true, 'a composite key with a nullable column'],
  [
    'vo_pair_transitions',
    'a, b, pair:vo_pairs(label)',
    true,
    'the columns of a composite key come from different rows of the base table',
  ],
]

describe('the to-one embed of a view origin', () => {
  let text: string
  beforeAll(async () => {
    text = await generateText(
      acquired,
      entries
        .map(([relation, select]) => `supabase.from('${relation}').select('${select}')`)
        .join('\n')
    )
  }, 180_000)

  it.each(entries)('%s select(%s): nullable is %s because %s', (relation, select, nullable) => {
    const row = rowOf(text, relation, select)
    expect(embedIsNullable(row, select.includes('org:') ? 'org' : 'pair')).toBe(nullable)
  })

  it('keeps the columns of the embed typed from its own table', () => {
    expect(rowOf(text, 'vo_projects', 'id, org:vo_orgs(slug)')).toContain(
      "org: PgrstObject<{ slug: SupabaseColumnType<'public.vo_orgs.slug', string> }>"
    )
  })

  it('types the declarations', () => {
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  })
})

describe('the embeds under the embed of a view', () => {
  it('stay non-null below a !inner view embed, and a filter or a !inner child keeps the embed nullable', async () => {
    const nested = 'id, projects:vo_projects!inner(id, org:vo_orgs(slug))'
    const filtered = 'id, org:vo_orgs(slug, vo_projects!inner(id))'
    const text = await generateText(
      acquired,
      `
      supabase.from('vo_orgs').select('${nested}')
      supabase.from('vo_projects').select('${filtered}')
      `
    )
    const row = (relation: string, select: string) => {
      const start = text.indexOf(`'r|public|${relation}|${select}': {`)
      expect(start).toBeGreaterThanOrEqual(0)
      return /row: (.*)\n/.exec(text.slice(start, text.indexOf('\n    }', start)))![1]!
    }
    // `org` hangs from the view `vo_projects`, itself under a table: the view's own key proves it
    expect(row('vo_orgs', nested)).toMatch(/org: PgrstObject<\{[^}]*\}>(?! \| null)/)
    // a `!inner` child can drop the embed's row
    expect(row('vo_projects', filtered)).toMatch(/org: PgrstObject<\{.*\}> \| null/)
  }, 180_000)
})
