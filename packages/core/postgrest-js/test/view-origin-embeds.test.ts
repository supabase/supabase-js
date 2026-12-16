import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// A view extends the foreign keys of its base table (here a table outside the exposed schemas). The planner cannot
// tell that a view's column is NOT NULL, so the mapper proves the key from the trace of the view and from the key of the
// base table: only a pass-through of a NOT NULL, validated key gives a non-null embed.
describe('a to-one embed of a view', () => {
  test('is non-null when it passes through a NOT NULL, validated key of its base table', async () => {
    const res = await postgrest.from('vo_projects').select('id, org:vo_orgs(slug)').order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; org: { slug: string } }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, org: { slug: 'acme' } },
      { id: 2, org: { slug: 'globex' } },
    ])
  })

  test('stays non-null in an embed of the view below a table', async () => {
    const res = await postgrest
      .from('vo_orgs')
      .select('id, projects:vo_projects!inner(id, org:vo_orgs(slug))')
      .eq('id', 1)
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; projects: { id: number; org: { slug: string } }[] }[]>
    >(true)
    expect(res.data).toEqual([{ id: 1, projects: [{ id: 1, org: { slug: 'acme' } }] }])
  })

  test('is nullable when the key column comes from the nullable side of a LEFT JOIN', async () => {
    const res = await postgrest.from('vo_members').select('id, org:vo_orgs(slug)').order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; org: { slug: string } | null }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, org: { slug: 'acme' } },
      { id: 2, org: null },
    ])
  })

  test('is nullable when the key is a composite one with a nullable column', async () => {
    const res = await postgrest
      .from('vo_pair_projects')
      .select('id, pair:vo_pairs(label)')
      .order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; pair: { label: string } | null }[]>>(true)
    expect(res.data).toEqual([
      { id: 1, pair: { label: 'one' } },
      { id: 2, pair: null },
    ])
  })

  test('is nullable when the columns of a composite key come from different rows of the base table', async () => {
    const res = await postgrest.from('vo_pair_transitions').select('a, b, pair:vo_pairs(label)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { a: number; b: number; pair: { label: string } | null }[]>>(true)
    // (a, b) = (1, 2): each column is a stored NOT NULL one, but no row of vo_pairs holds the pair
    expect(res.data).toEqual([{ a: 1, b: 2, pair: null }])
  })

  test('is nullable when the key of the base table is not validated', async () => {
    const res = await postgrest.from('vo_checked_projects').select('id, org:vo_orgs(slug)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; org: { slug: string } | null }[]>>(true)
  })

  test('is nullable from a materialized view, whose stored rows can predate a constraint', async () => {
    const res = await postgrest.from('vo_projects_mat').select('id, org:vo_orgs(slug)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    // the columns of a materialized view are not traced either: `id` is nullable too
    expectType<TypeEqual<Result, { id: number | null; org: { slug: string } | null }[]>>(true)
  })

  test('is nullable when it targets a view', async () => {
    const res = await postgrest.from('vo_projects').select('id, org:vo_orgs_view(slug)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; org: { slug: string } | null }[]>>(true)
  })
})

describe('a to-one embed below the embed of a view', () => {
  test('is non-null in a read of a table whose key references the base table of the view', async () => {
    const res = await postgrest
      .from('vo_branches')
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } } }[]>>(
      true
    )
    expect(res.data).toEqual([
      { id: 1, parent: { id: 1, org: { slug: 'acme' } } },
      { id: 2, parent: { id: 2, org: { slug: 'globex' } } },
    ])
  })

  test('is non-null in the response of a write to the table', async () => {
    const res = await postgrest
      .from('vo_branches')
      .update({ note: 'a' })
      .eq('id', 1)
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } } }[]>>(
      true
    )
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: { slug: 'acme' } } }])
  })
})

// A filter written under `referencedTable` names the embed it filters through that table AND the dotted prefix of its
// column: `parent.org.slug` is a filter of `org`, which is left joined below the `!inner` parent. The parent stays, the
// organization turns null.
describe('a filter on an embed below the embed of a view', () => {
  test('makes the embed nullable in the response of a write: referencedTable and a dotted column', async () => {
    const res = await postgrest
      .from('vo_branches')
      .update({ note: 'a' })
      .eq('id', 1)
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .filter('org.slug', 'eq', 'globex', { referencedTable: 'parent' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } | null } }[]>
    >(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('makes the embed nullable in a read: the planner sees the filter', async () => {
    const res = await postgrest
      .from('vo_branches')
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .filter('org.slug', 'eq', 'globex', { referencedTable: 'parent' })
      .order('id')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } | null } }[]>
    >(true)
    expect(res.data).toEqual([
      { id: 1, parent: { id: 1, org: null } },
      { id: 2, parent: { id: 2, org: { slug: 'globex' } } },
    ])
  })

  test('makes the embed nullable in the response of a write: a dotted column and no referencedTable', async () => {
    const res = await postgrest
      .from('vo_branches')
      .update({ note: 'a' })
      .eq('id', 1)
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .filter('parent.org.slug', 'eq', 'globex')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } | null } }[]>
    >(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('makes the embed nullable in a read: an or() group written under the referencedTable of the embed itself', async () => {
    const res = await postgrest
      .from('vo_branches')
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .or('slug.eq.globex', { referencedTable: 'parent.org' })
      .eq('id', 1)
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; parent: { id: number; org: { slug: string } | null } }[]>
    >(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })
})

// The embed a `referencedTable` names is found by PostgREST from the text after the quotes and the padding of each
// segment are removed, and by the relation it embeds as well as by its alias. A name the planner cannot read that way
// (a template literal, a quote, a padded segment) can name any embed, so the embed below the `!inner` parent widens.
describe('a referencedTable that cannot be read as an embed path', () => {
  const read = () =>
    postgrest
      .from('vo_branches')
      .select('id, parent:vo_projects!project_id!inner(id, org:vo_orgs(slug))')
      .eq('id', 1)
  type Widened = { id: number; parent: { id: number; org: { slug: string } | null } }[]

  test('widens the embed when it is a template literal that names the relation of an aliased embed', async () => {
    // `child` is a plain string: the type of the name is `vo_projects.${string}`, not a literal
    const target = (child: string) => `vo_projects.${child}` as const
    const res = await read().or('slug.eq.globex', { referencedTable: target('vo_orgs') })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, Widened>>(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('widens the embed when it is quoted: the embed path below a quoted name', async () => {
    const res = await read().filter('slug', 'eq', 'globex', { referencedTable: '"parent".org' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, Widened>>(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('widens the embed when it is quoted: the column names the embed below it', async () => {
    const res = await read().filter('org.slug', 'eq', 'globex', { referencedTable: '"parent"' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, Widened>>(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('widens the embed when the column is padded: the embed path below the name', async () => {
    const res = await read().filter(' org.slug', 'eq', 'globex', { referencedTable: 'parent' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, Widened>>(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })

  test('widens the embed when a segment is padded', async () => {
    const res = await read().filter('org.slug', 'eq', 'globex', { referencedTable: ' parent ' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, Widened>>(true)
    expect(res.data).toEqual([{ id: 1, parent: { id: 1, org: null } }])
  })
})
