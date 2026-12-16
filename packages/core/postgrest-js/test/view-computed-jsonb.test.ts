import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'
import type { Json } from './postgrest.generated'

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient(REST_URL)

// A computed field defined over a VIEW's row type, returning jsonb with a single unnamed argument, is selectable with an
// alias and typed from the planner declarations (the old typegen resolved it to an error type).
describe('computed jsonb field over a view', () => {
  test('select with an alias is typed and resolved at runtime', async () => {
    const res = await postgrest
      .from('orb_invoices')
      .select('id, line_items:line_items_with_quantity,metadata')
      .eq('id', 1)
      .single()
    expect(res.error).toBeNull()
    expect(res.data).toEqual({
      id: 1,
      line_items: [{ sku: 'b', quantity: 2 }],
      metadata: { k: 1 },
    })
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; line_items: Json | null; metadata: Json | null }>>(
      true
    )
  })
})
