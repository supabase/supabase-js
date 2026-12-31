import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:54321/rest/v1'

// PostgREST reads a bare `select`, `columns` or `on_conflict` key, and a key
// whose last `.` segment is `order`, `limit`, `offset`, `and` or `or`, as a
// request option, so a filter on a column with one of those names must quote it.
describe('filter key for a column named like a request option', () => {
  const unused: typeof fetch = () => Promise.reject(new Error('not called'))
  const postgrest = new PostgrestClient(REST_URL, { fetch: unused })
  const query = () => postgrest.from('plans').select()
  const params = (builder: unknown) => [...(builder as { url: URL }).url.searchParams]

  const reserved = ['select', 'columns', 'on_conflict', 'order', 'limit', 'offset', 'and', 'or']

  test.each(reserved)('eq quotes %s', (column) => {
    expect(params(query().eq(column, 1))).toContainEqual([`"${column}"`, 'eq.1'])
  })

  test.each([
    ['neq', (q: any) => q.neq('limit', 1), 'neq.1'],
    ['gt', (q: any) => q.gt('limit', 1), 'gt.1'],
    ['gte', (q: any) => q.gte('limit', 1), 'gte.1'],
    ['lt', (q: any) => q.lt('limit', 1), 'lt.1'],
    ['lte', (q: any) => q.lte('limit', 1), 'lte.1'],
    ['like', (q: any) => q.like('limit', 'a%'), 'like.a%'],
    ['likeAllOf', (q: any) => q.likeAllOf('limit', ['a%', 'b%']), 'like(all).{"a%","b%"}'],
    ['likeAnyOf', (q: any) => q.likeAnyOf('limit', ['a%', 'b%']), 'like(any).{"a%","b%"}'],
    ['ilike', (q: any) => q.ilike('limit', 'a%'), 'ilike.a%'],
    ['ilikeAllOf', (q: any) => q.ilikeAllOf('limit', ['a%', 'b%']), 'ilike(all).{"a%","b%"}'],
    ['ilikeAnyOf', (q: any) => q.ilikeAnyOf('limit', ['a%', 'b%']), 'ilike(any).{"a%","b%"}'],
    ['regexMatch', (q: any) => q.regexMatch('limit', '^a'), 'match.^a'],
    ['regexIMatch', (q: any) => q.regexIMatch('limit', '^a'), 'imatch.^a'],
    ['is', (q: any) => q.is('limit', null), 'is.null'],
    ['isDistinct', (q: any) => q.isDistinct('limit', 1), 'isdistinct.1'],
    ['in', (q: any) => q.in('limit', [1, 2]), 'in.(1,2)'],
    ['notIn', (q: any) => q.notIn('limit', [1, 2]), 'not.in.(1,2)'],
    ['contains', (q: any) => q.contains('limit', [1]), 'cs.{1}'],
    ['containedBy', (q: any) => q.containedBy('limit', [1]), 'cd.{1}'],
    ['rangeGt', (q: any) => q.rangeGt('limit', '[1,2]'), 'sr.[1,2]'],
    ['rangeGte', (q: any) => q.rangeGte('limit', '[1,2]'), 'nxl.[1,2]'],
    ['rangeLt', (q: any) => q.rangeLt('limit', '[1,2]'), 'sl.[1,2]'],
    ['rangeLte', (q: any) => q.rangeLte('limit', '[1,2]'), 'nxr.[1,2]'],
    ['rangeAdjacent', (q: any) => q.rangeAdjacent('limit', '[1,2]'), 'adj.[1,2]'],
    ['overlaps', (q: any) => q.overlaps('limit', [1]), 'ov.{1}'],
    ['textSearch', (q: any) => q.textSearch('limit', 'cat'), 'fts.cat'],
    ['match', (q: any) => q.match({ limit: 1 }), 'eq.1'],
    ['not', (q: any) => q.not('limit', 'eq', 1), 'not.eq.1'],
    ['filter', (q: any) => q.filter('limit', 'eq', 1), 'eq.1'],
  ])('%s quotes the column', (_, apply, value) => {
    expect(params(apply(query()))).toContainEqual(['"limit"', value])
  })

  test.each(['order', 'limit', 'offset', 'and', 'or'])(
    'quotes %s as the last segment after an embed path',
    (column) => {
      expect(params(query().eq(`plans.${column}`, 1))).toContainEqual([`plans."${column}"`, 'eq.1'])
      expect(params(query().eq(`a.b.${column}`, 1))).toContainEqual([`a.b."${column}"`, 'eq.1'])
    }
  )

  test.each(['select', 'columns', 'on_conflict'])(
    'leaves %s bare after an embed path, where PostgREST reads it as a column',
    (column) => {
      expect(params(query().eq(`plans.${column}`, 1))).toContainEqual([`plans.${column}`, 'eq.1'])
    }
  )

  test('sends a column the caller already quoted unchanged', () => {
    expect(params(query().eq('"limit"', 1))).toContainEqual(['"limit"', 'eq.1'])
    expect(params(query().eq('plans."order"', 1))).toContainEqual(['plans."order"', 'eq.1'])
  })

  test('leaves other columns bare', () => {
    expect(params(query().eq('limits', 1).eq('plans.name', 2).eq('data->limit', 3))).toEqual(
      expect.arrayContaining([
        ['limits', 'eq.1'],
        ['plans.name', 'eq.2'],
        ['data->limit', 'eq.3'],
      ])
    )
  })

  test('or keeps its bare key and the columns inside its group', () => {
    expect(params(query().or('limit.eq.1,order.eq.2'))).toContainEqual([
      'or',
      '(limit.eq.1,order.eq.2)',
    ])
    expect(params(query().or('limit.eq.1', { referencedTable: 'plans' }))).toContainEqual([
      'plans.or',
      '(limit.eq.1)',
    ])
  })

  test('transform options keep their bare keys', () => {
    const builder = query().eq('limit', 1).order('id').limit(5).range(0, 4)
    const keys = params(builder).map(([key]) => key)
    expect(keys).toEqual(expect.arrayContaining(['select', '"limit"', 'order', 'limit', 'offset']))
  })
})

describe('filter on a column named like a request option, against PostgREST', () => {
  const postgrest = new PostgrestClient(REST_URL)

  beforeEach(async () => {
    await postgrest.from('reserved_column_items').delete().gte('id', 0)
    await postgrest.from('reserved_column_plans').delete().gte('id', 0)
    const plans = await postgrest.from('reserved_column_plans').insert([
      { id: 1, limit: 100, order: 1, offset: 10 },
      { id: 2, limit: 200, order: 2, offset: 20 },
      { id: 3, limit: 300, order: 3, offset: 30 },
    ])
    expect(plans.error).toBeNull()
    const items = await postgrest.from('reserved_column_items').insert([
      { id: 1, plan_id: 1, order: 1 },
      { id: 2, plan_id: 2, order: 2 },
    ])
    expect(items.error).toBeNull()
  })

  test('a delete filtered on limit removes only the matching row', async () => {
    await postgrest.from('reserved_column_items').delete().gte('id', 0)

    // The `gte` filter matches every row. Without the quotes PostgREST drops the
    // `limit` filter, and the delete removes all three rows.
    const res = await postgrest
      .from('reserved_column_plans')
      .delete()
      .gte('id', 0)
      .eq('limit', 100)
      .select('id')
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ id: 1 }])

    const left = await postgrest.from('reserved_column_plans').select('id').order('id')
    expect(left.data).toEqual([{ id: 2 }, { id: 3 }])
  })

  test('an update filtered on offset changes only the matching row', async () => {
    const res = await postgrest
      .from('reserved_column_plans')
      .update({ limit: 999 })
      .gte('id', 0)
      .eq('offset', 20)
      .select('id')
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ id: 2 }])
  })

  test('a select filtered on order returns only the matching row', async () => {
    const res = await postgrest.from('reserved_column_plans').select('id').gt('order', 2)
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ id: 3 }])
  })

  test('a filter on an embedded order column filters the embed', async () => {
    const res = await postgrest
      .from('reserved_column_plans')
      .select('id, reserved_column_items!inner(id)')
      .eq('reserved_column_items.order', 2)
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ id: 2, reserved_column_items: [{ id: 2 }] }])
  })
})
