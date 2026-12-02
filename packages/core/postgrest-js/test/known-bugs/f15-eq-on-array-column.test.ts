import { postgrest } from './client'

// The only accepted value today is string[], which serializes as `a,b` and is not an array
// literal; PostgREST then fails with `malformed array literal`.
test('F15: eq() on an array column accepts a Postgres array literal', async () => {
  const res = await postgrest.from('inference_cases').select('id').eq('tags', '{a}')
  expect(res.error).toBeNull()
  expect(res.status).toBe(200)
})
