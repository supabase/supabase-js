import { expectType, TypeEqual } from '../types'
import { withCaseRow } from './client'
import { typed } from './typed-payload'

// supabase/supabase-js#2929: a cast after ->> is ignored when the JSON key has a known type.
test('#2929: ->> on a string key followed by ::int4 is typed as a number', async () => {
  await withCaseRow(
    { price: 1, required_payload: { a: '12', b: 7, d: 'x', e: true, f: [] } },
    async (id) => {
      const res = await typed
        .from('inference_cases')
        .select('n:required_payload->>a::int4')
        .eq('id', id)
        .single()
      if (res.error) throw res.error
      expect(res.data).toEqual({ n: 12 })
      expectType<TypeEqual<typeof res.data, { n: number }>>(true)
    }
  )
})
