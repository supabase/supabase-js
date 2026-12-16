import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// Scalar SQL functions (migration 00000000000010_routine_proofs.sql) whose result the generator proves is never NULL
// are typed without null, in the data of a call and in `Functions[fn]['Returns']`; the others keep `| null`. Runs
// against the test stack: each proven value is checked at run time too, and the shapes that stay nullable are shown
// to answer NULL. Past the error branch, `data` is the value of the successful call.
const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')
type Fns = SupabaseDatabase['public']['Functions']

describe('a function whose result is proven never NULL', () => {
  test('an ungrouped count(*) is a number', async () => {
    const { data, error } = await postgrest.rpc('proof_count_messages', {
      search_username: 'supabot',
    })
    if (error) throw error
    expectType<TypeEqual<typeof data, number>>(true)
    expectType<TypeEqual<Fns['proof_count_messages']['Returns'], number>>(true)
    expect(typeof data).toBe('number')

    // nothing matches: the count is 0, not NULL
    const none = await postgrest.rpc('proof_count_messages', { search_username: 'nobody' })
    expect(none.data).toBe(0)
  })

  test('an unconditional EXISTS is a boolean', async () => {
    const { data, error } = await postgrest.rpc('proof_has_messages')
    if (error) throw error
    expectType<TypeEqual<typeof data, boolean>>(true)
    expectType<TypeEqual<Fns['proof_has_messages']['Returns'], boolean>>(true)
    expect(typeof data).toBe('boolean')
  })

  test('a COALESCE with a non-null fallback is a number, even for a NULL argument', async () => {
    const { data, error } = await postgrest.rpc('proof_coalesce_default', { n: 7 })
    if (error) throw error
    expectType<TypeEqual<typeof data, number>>(true)
    expectType<TypeEqual<Fns['proof_coalesce_default']['Returns'], number>>(true)
    expect(data).toBe(7)

    // the type takes no null: the database reads the JSON null as NULL
    const sent = await postgrest.rpc('proof_coalesce_default', { n: null as unknown as number })
    expect(sent.data).toBe(0)
  })

  test('a CASE whose every branch is non-null is a string', async () => {
    const { data, error } = await postgrest.rpc('proof_size_label', { n: 500 })
    if (error) throw error
    expectType<TypeEqual<typeof data, string>>(true)
    expectType<TypeEqual<Fns['proof_size_label']['Returns'], string>>(true)
    expect(data).toBe('large')

    const sent = await postgrest.rpc('proof_size_label', { n: null as unknown as number })
    expect(sent.data).toBe('small')
  })

  test('IS DISTINCT FROM is a boolean, even for a NULL argument', async () => {
    const { data, error } = await postgrest.rpc('proof_is_not_three', { n: 4 })
    if (error) throw error
    expectType<TypeEqual<typeof data, boolean>>(true)
    expectType<TypeEqual<Fns['proof_is_not_three']['Returns'], boolean>>(true)
    expect(data).toBe(true)

    const sent = await postgrest.rpc('proof_is_not_three', { n: null as unknown as number })
    expect(sent.data).toBe(true)
  })

  test('a set of scalars has a non-null element each', async () => {
    const { data, error } = await postgrest.rpc('proof_message_ids')
    if (error) throw error
    expectType<TypeEqual<typeof data, number[]>>(true)
    expectType<TypeEqual<Fns['proof_message_ids']['Returns'], number[]>>(true)
    expect(data.length).toBeGreaterThan(0)
    for (const id of data) expect(typeof id).toBe('number')
  })
})

describe('a function whose result is not proven stays nullable', () => {
  test('a STRICT function with an argument answers NULL for a NULL argument', async () => {
    const { data, error } = await postgrest.rpc('proof_strict_count', { n: 1 })
    if (error) throw error
    expectType<TypeEqual<typeof data, number | null>>(true)
    expectType<TypeEqual<Fns['proof_strict_count']['Returns'], number | null>>(true)
    expect(typeof data).toBe('number')

    const sent = await postgrest.rpc('proof_strict_count', { n: null as unknown as number })
    expect(sent.data).toBeNull()
  })

  test('a plpgsql function is not traced', async () => {
    const { data, error } = await postgrest.rpc('proof_plpgsql_count')
    if (error) throw error
    expectType<TypeEqual<typeof data, number | null>>(true)
    expectType<TypeEqual<Fns['proof_plpgsql_count']['Returns'], number | null>>(true)
  })

  test('a GROUP BY, a HAVING and a LIMIT are not proven to return a row', async () => {
    const grouped = await postgrest.rpc('proof_grouped_count')
    if (grouped.error) throw grouped.error
    expectType<TypeEqual<typeof grouped.data, number | null>>(true)
    expectType<TypeEqual<Fns['proof_grouped_count']['Returns'], number | null>>(true)

    // the only row is suppressed: the function answers NULL
    const having = await postgrest.rpc('proof_having_count')
    if (having.error) throw having.error
    expectType<TypeEqual<typeof having.data, number | null>>(true)
    expectType<TypeEqual<Fns['proof_having_count']['Returns'], number | null>>(true)
    expect(having.data).toBeNull()

    const limited = await postgrest.rpc('proof_limited_count')
    if (limited.error) throw limited.error
    expectType<TypeEqual<typeof limited.data, number | null>>(true)
    expectType<TypeEqual<Fns['proof_limited_count']['Returns'], number | null>>(true)
  })

  test('an EXISTS and a flag that can be NULL is NULL for a NULL flag', async () => {
    const { data, error } = await postgrest.rpc('proof_exists_and_flag', { flag: true })
    if (error) throw error
    expectType<TypeEqual<typeof data, boolean | null>>(true)
    expectType<TypeEqual<Fns['proof_exists_and_flag']['Returns'], boolean | null>>(true)
    expect(data).toBe(true)

    const sent = await postgrest.rpc('proof_exists_and_flag', { flag: null as unknown as boolean })
    expect(sent.data).toBeNull()
  })

  test('a set of nullable values has a nullable element each', async () => {
    const { data, error } = await postgrest.rpc('proof_message_texts')
    if (error) throw error
    expectType<TypeEqual<typeof data, (string | null)[]>>(true)
    expectType<TypeEqual<Fns['proof_message_texts']['Returns'], (string | null)[]>>(true)
    expect(data.length).toBeGreaterThan(0)
  })
})
