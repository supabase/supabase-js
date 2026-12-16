import * as postgrest from '@supabase/postgrest-js'
import * as supabase from '../../src/index'
import type * as SupabaseTypes from '../../src/index'
import type { FilterCondition, FilterTree } from '../../src/index'

describe('postgrest-js re-exports', () => {
  test('encodeFilterValue is the one of postgrest-js', () => {
    expect(supabase.encodeFilterValue).toBe(postgrest.encodeFilterValue)
    expect(supabase.encodeFilterValue('a,b')).toBe('"a,b"')
  })

  test('the types of a structured or() tree are exported', () => {
    const condition: FilterCondition = { column: 'a', operator: 'in', value: [1, 2] }
    const tree: FilterTree = {
      not: { or: [condition, { column: 'b', operator: 'is', value: null }] },
    }
    expect(tree).toBeDefined()
  })

  test('the internals of the planner stay out of the public surface', () => {
    expect('normalizeSelect' in postgrest).toBe(false)
    expect('normalizeSelect' in supabase).toBe(false)
    // @ts-expect-error not exported: a type of the planner that the builders' signatures use
    type _PgrstFeature = SupabaseTypes.PgrstFeature<'maxAffected'>
  })
})
