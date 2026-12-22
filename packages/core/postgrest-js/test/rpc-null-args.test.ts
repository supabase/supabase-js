import { PostgrestClient, type JsonIn } from '../src/index'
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
    expect(triple.error).toBeNull()
    expect(triple.status).toBe(200)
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
    expect(sent.error).toBeNull()
    expect(sent.status).toBe(200)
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

describe('an argument whose type holds NULL itself (migration 00000000000033_rpc_null_args_top_level.sql)', () => {
  test('a declared result never NULL takes no top-level NULL, a JSON document keeps its nested ones', async () => {
    expectType<TypeEqual<Fns['s33_strict_ip']['Args'], { p: NonNullable<unknown> }>>(true)
    expectType<TypeEqual<Fns['s33_strict_json']['Args'], { j: NonNullable<JsonIn> }>>(true)
    const ip = await postgrest.rpc('s33_strict_ip', { p: '10.0.0.1' })
    expect(ip.error).toBeNull()
    expect(ip.data).toBe('10.0.0.1/32')
    const json = await postgrest.rpc('s33_strict_json', { j: { a: null, b: [null, 1] } })
    expect(json.error).toBeNull()
    expect(json.data).toBe('{"a": null, "b": [null, 1]}')
    // what the types rule out is what the database answers NULL
    const sent = await postgrest.rpc('s33_strict_ip', { p: null as unknown as string })
    expect(sent.error).toBeNull()
    expect(sent.data).toBeNull()
  })

  test('a NOT NULL domain over them takes none, the database refuses it', async () => {
    expectType<TypeEqual<Fns['s33_domain_ip']['Args'], { p: NonNullable<unknown> }>>(true)
    expectType<TypeEqual<Fns['s33_domain_json']['Args'], { j: NonNullable<JsonIn> }>>(true)
    const ip = await postgrest.rpc('s33_domain_ip', { p: '10.0.0.1' })
    expect(ip.error).toBeNull()
    expect(ip.data).toBe('10.0.0.1/32')
    const refused = await postgrest.rpc('s33_domain_json', { j: null as unknown as string })
    expect(refused.error?.message).toMatch(/does not allow null values/)
    // control: the same arguments over the base type take it
    expectType<TypeEqual<Fns['s33_plain_ip']['Args'], { p: unknown }>>(true)
    expectType<TypeEqual<Fns['s33_plain_json']['Args'], { j: JsonIn }>>(true)
    const none = await postgrest.rpc('s33_plain_json', { j: null })
    expect(none.error).toBeNull()
    expect(none.data).toBe('none')
  })
})

describe('an argument that defaults to NULL (migration 00000000000034_rpc_null_defaults.sql)', () => {
  test('a STRICT function declared never NULL takes the argument: leaving it out answers NULL', async () => {
    expectType<TypeEqual<Fns['s34_strict_null_default']['Args'], { n: number }>>(true)
    const sent = await postgrest.rpc('s34_strict_null_default', { n: 2 })
    if (sent.error) throw sent.error
    expectType<TypeEqual<typeof sent.data, number>>(true)
    expect(sent.data).toBe(4)
    // what the type rules out is what the database answers NULL
    const omitted = await postgrest.rpc('s34_strict_null_default', {} as { n: number })
    expect(omitted.error).toBeNull()
    expect(omitted.status).toBe(200)
    expect(omitted.data).toBeNull()
  })

  test('the NULL of a user type is one too, a default that is a value stays optional', async () => {
    expectType<
      TypeEqual<
        Fns['s34_strict_mixed']['Args'],
        { a: number; b: number; c?: number; d: SupabaseDatabase['public']['Enums']['s34_color'] }
      >
    >(true)
    const sent = await postgrest.rpc('s34_strict_mixed', { a: 1, b: 2, d: 'green' })
    expect(sent.data).toBe(6)
    const omitted = await postgrest.rpc('s34_strict_mixed', {
      a: 1,
      d: 'red',
    } as Fns['s34_strict_mixed']['Args'])
    expect(omitted.error).toBeNull()
    expect(omitted.status).toBe(200)
    expect(omitted.data).toBeNull()
  })

  test('a default that is a value, or a function that is not STRICT, leaves the argument optional', async () => {
    expectType<TypeEqual<Fns['s34_strict_value_default']['Args'], { n?: number }>>(true)
    const value = await postgrest.rpc('s34_strict_value_default')
    if (value.error) throw value.error
    expectType<TypeEqual<typeof value.data, number>>(true)
    expect(value.data).toBe(10)
    expectType<TypeEqual<Fns['s34_plain_null_default']['Args'], { n?: number | null }>>(true)
    const plain = await postgrest.rpc('s34_plain_null_default')
    expect(plain.error).toBeNull()
    expect(plain.data).toBe(-1)
    // without the declaration the argument is optional and the result may be NULL: it is, when it is left out
    expectType<TypeEqual<Fns['s34_strict_open_default']['Args'], { n?: number | null }>>(true)
    const open = await postgrest.rpc('s34_strict_open_default')
    expect(open.error).toBeNull()
    expect(open.status).toBe(200)
    expectType<TypeEqual<typeof open.data, number | null>>(true)
    expect(open.data).toBeNull()
  })
})

describe('a call that leaves out an argument that defaults to NULL (migration 00000000000036_strict_null_default_bypasses.sql)', () => {
  test('a `{}` an unnamed jsonb overload admits is the named overload, which answers NULL', async () => {
    // the named overload takes the request that names none of its arguments (n has a default): PostgREST picks it
    // over the one that takes the body, so the declared result does not hold of it
    const omitted = await postgrest.rpc('s36_strict_body', {})
    if (omitted.error) throw omitted.error
    expect(omitted.status).toBe(200)
    expectType<TypeEqual<typeof omitted.data, number | null>>(true)
    expect(omitted.data).toBeNull()
    // controls: the named overload given its argument, and the body overload given a body no named one takes
    const sent = await postgrest.rpc('s36_strict_body', { n: 2 })
    if (sent.error) throw sent.error
    expect(sent.status).toBe(200)
    expectType<TypeEqual<typeof sent.data, number>>(true)
    expect(sent.data).toBe(4)
    const body = await postgrest.rpc('s36_strict_body', { a: 1 })
    if (body.error) throw body.error
    expect(body.status).toBe(200)
    expectType<TypeEqual<typeof body.data, number>>(true)
    expect(body.data).toBe(42)
  })

  test('a computed field leaves the argument out, so a STRICT function answers NULL', async () => {
    const ID = 9601
    const created = await postgrest.from('s15_orgs').upsert({ id: ID, name: 'acme' })
    expect(created.error).toBeNull()
    try {
      const { data, error } = await postgrest
        .from('s15_orgs')
        .select('id, s36_org_tag, s36_org_value, s36_org_plain')
        .eq('id', ID)
        .single()
      if (error) throw error
      // declared never NULL, and it is: for the function that is not STRICT or whose default is a value
      expectType<
        TypeEqual<
          typeof data,
          { id: number; s36_org_tag: string | null; s36_org_value: string; s36_org_plain: string }
        >
      >(true)
      expect(data).toEqual({
        id: ID,
        s36_org_tag: null,
        s36_org_value: 'org acme',
        s36_org_plain: 'acme',
      })
    } finally {
      const removed = await postgrest.from('s15_orgs').delete().eq('id', ID)
      expect(removed.error).toBeNull()
    }
  })

  test('a computed field whose arguments have no names leaves the second out by position', async () => {
    const ID = 9611
    const created = await postgrest.from('s15_orgs').upsert({ id: ID, name: 'acme' })
    expect(created.error).toBeNull()
    try {
      const { data, error } = await postgrest
        .from('s15_orgs')
        .select('id, s41_org_tag, s41_org_value')
        .eq('id', ID)
        .single()
      if (error) throw error
      // the default that is NULL is sent, whatever the declaration says; the one that is a value never answers NULL
      expectType<
        TypeEqual<typeof data, { id: number; s41_org_tag: string | null; s41_org_value: string }>
      >(true)
      expect(data).toEqual({ id: ID, s41_org_tag: null, s41_org_value: 'org ' })
    } finally {
      const removed = await postgrest.from('s15_orgs').delete().eq('id', ID)
      expect(removed.error).toBeNull()
    }
  })
})
