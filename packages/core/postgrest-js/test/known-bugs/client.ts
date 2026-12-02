import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'

export const REST_URL = 'http://localhost:54321/rest/v1'
export const postgrest = new PostgrestClient<Database>(REST_URL)

type CaseInsert = Database['public']['Tables']['inference_cases']['Insert']

// inference_cases has no seed rows; each test inserts what it reads and removes it after.
export async function withCaseRow<T>(row: CaseInsert, run: (id: number) => Promise<T>) {
  const { data, error } = await postgrest.from('inference_cases').insert(row).select('id').single()
  if (error) throw error
  try {
    return await run(data.id)
  } finally {
    await postgrest.from('inference_cases').delete().eq('id', data.id)
  }
}
