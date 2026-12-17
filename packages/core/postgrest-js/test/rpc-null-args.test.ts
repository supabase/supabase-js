import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// An argument takes NULL (migration 00000000000024_rpc_null_args.sql): a call that sends one sends the argument, where
// leaving it out selects the default. A domain declared NOT NULL excludes it, a STRICT function answers it with NULL.
// Runs against the test stack.
const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')
type Fns = SupabaseDatabase['public']['Functions']

describe('an argument that takes NULL', () => {
  test('an explicit NULL is the argument, leaving it out selects the default', async () => {
    expectType<TypeEqual<Fns['s24_default_arg']['Args'], { a: number | null; b?: number | null }>>(
      true
    )
    // b defaults to 10: coalesce(b, -1) + a
    const omitted = await postgrest.rpc('s24_default_arg', { a: 1 })
    expect(omitted.data).toBe(11)
    const explicit = await postgrest.rpc('s24_default_arg', { a: 1, b: null })
    expect(explicit.data).toBe(0)
    // a NULL `a` makes the sum NULL
    const required = await postgrest.rpc('s24_default_arg', { a: null })
    expect(required.error).toBeNull()
    expect(required.data).toBeNull()
  })

  test('a call that sends NULL for an argument of a proven result still answers with the proof', async () => {
    const { data, error } = await postgrest.rpc('proof_coalesce_default', { n: null })
    if (error) throw error
    expectType<TypeEqual<typeof data, number>>(true)
    expect(data).toBe(0)
  })
})

describe('a domain that excludes NULL', () => {
  test('takes none: the argument is the domain, the database refuses a NULL for it', async () => {
    expectType<TypeEqual<Fns['s24_domain_arg']['Args'], { d: string }>>(true)
    expectType<TypeEqual<Fns['s24_domain_chain_arg']['Args'], { d: string }>>(true)
    const ok = await postgrest.rpc('s24_domain_arg', { d: 'x' })
    expect(ok.data).toBe('x')
    const refused = await postgrest.rpc('s24_domain_arg', { d: null as unknown as string })
    expect(refused.error?.message).toMatch(/does not allow null values/)
    const chain = await postgrest.rpc('s24_domain_chain_arg', { d: null as unknown as string })
    expect(chain.error?.message).toMatch(/does not allow null values/)
    // control: the same function over the base type takes it
    expectType<TypeEqual<Fns['s24_base_arg']['Args'], { t: string | null }>>(true)
    const base = await postgrest.rpc('s24_base_arg', { t: null })
    expect(base.error).toBeNull()
    expect(base.data).toBeNull()
  })
})

describe('a STRICT function', () => {
  test('answers a NULL argument with NULL, so the result that takes one may be NULL', async () => {
    const triple = await postgrest.rpc('s24_strict_triple', { n: null })
    expectType<TypeEqual<typeof triple.data, number | null>>(true)
    expect(triple.data).toBeNull()
    const ok = await postgrest.rpc('s24_strict_triple', { n: 2 })
    expect(ok.data).toBe(6)
  })

  test('a result declared never NULL takes no NULL argument', async () => {
    expectType<TypeEqual<Fns['s24_strict_double']['Args'], { n: number }>>(true)
    expectType<TypeEqual<Fns['s24_strict_double']['Returns'], number>>(true)
    const { data, error } = await postgrest.rpc('s24_strict_double', { n: 2 })
    if (error) throw error
    expectType<TypeEqual<typeof data, number>>(true)
    expect(data).toBe(4)
    // what the declaration rules out is what the database answers NULL
    const sent = await postgrest.rpc('s24_strict_double', { n: null as unknown as number })
    expect(sent.data).toBeNull()
  })

  test('a set it returns is empty for a NULL argument', async () => {
    const rows = await postgrest.rpc('s24_strict_rows', { n: null })
    expect(rows.error).toBeNull()
    expect(rows.data).toEqual([])
    const some = await postgrest.rpc('s24_strict_rows', { n: 3 })
    expect(some.data).toEqual([1, 2, 3])
  })
})
