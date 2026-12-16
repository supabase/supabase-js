import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// A function with a required parameter and ten defaults (migration 00000000000009_ten_default_args.sql) is checked
// by its signature: any subset of the defaults is a call, whatever their number. Runs against the test stack; the
// calls are typed by the declarations generated from the project's own calls.
const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')
// the function answers id + d0 + d3 + d6 + d9, each default taken when the key is not sent
const DEFAULTS = 0 + 3 + 6 + 9

describe('the subsets of the defaults of a function', () => {
  test('are calls, each typed as the function', async () => {
    const none = await postgrest.rpc('ten_default_args', { id: 1 })
    expect(none.error).toBeNull()
    expect(none.data).toBe(1 + DEFAULTS)
    expectType<TypeEqual<typeof none.data, number | null>>(true)

    const one = await postgrest.rpc('ten_default_args', { id: 1, d0: 10 })
    expect(one.data).toBe(11 + DEFAULTS - 0)

    const some = await postgrest.rpc('ten_default_args', { id: 1, d9: 1, d3: 1, d6: 1, d0: 1 })
    expect(some.data).toBe(5)

    const mixed = await postgrest.rpc('ten_default_args', { id: 1, d1: 'q', d5: false, d8: true })
    expect(mixed.data).toBe(1 + DEFAULTS)

    const all = await postgrest.rpc('ten_default_args', {
      id: 1,
      d0: 0,
      d1: 'q',
      d2: true,
      d3: 0,
      d4: 'q',
      d5: false,
      d6: 0,
      d7: 'q',
      d8: true,
      d9: 0,
    })
    expect(all.data).toBe(1)
  })

  test('are calls over GET, which sends them in the query string', async () => {
    const res = await postgrest.rpc('ten_default_args', { id: 2, d3: 0 }, { get: true })
    expect(res.error).toBeNull()
    expect(res.data).toBe(2 + 0 + 0 + 6 + 9)
    expectType<TypeEqual<typeof res.data, number | null>>(true)
  })

  test('take undefined as the key left out, and null as the value null', async () => {
    const omitted = await postgrest.rpc('ten_default_args', { id: 1, d0: undefined })
    expect(omitted.data).toBe(1 + DEFAULTS)
    const omittedGet = await postgrest.rpc(
      'ten_default_args',
      { id: 1, d0: undefined },
      { get: true }
    )
    expect(omittedGet.data).toBe(1 + DEFAULTS)

    // the parameter is an integer: the signature does not take null, and the database answers null for it
    const sent = await postgrest.rpc(
      'ten_default_args',
      // @ts-expect-error PGRST202: null is no integer
      { id: 1, d0: null }
    )
    expect(sent.data).toBeNull()
  })
})

describe('a call the signature does not take', () => {
  // never sent: the function is not called, only its type is checked
  const refused = () => {
    // @ts-expect-error a key no parameter has
    postgrest.rpc('ten_default_args', { id: 1, d10: 1 })
    // @ts-expect-error a required key left out
    postgrest.rpc('ten_default_args', { d0: 1 })
    // @ts-expect-error a value of the wrong type
    postgrest.rpc('ten_default_args', { id: 1, d1: 1 })
    // @ts-expect-error a value of the wrong type, among others that are right
    postgrest.rpc('ten_default_args', { id: 1, d0: 1, d2: 'x', d9: 1 })
  }
  test('is refused by the type, whatever the number of defaults', () => {
    expect(refused).toBeInstanceOf(Function)
  })
})

describe('the generated declarations of the function', () => {
  // one call per method the project sends, not one per subset of the ten defaults (1024 of them)
  test('have one call per method, however many defaults there are', () => {
    const text = readFileSync(join(__dirname, 'postgrest.generated.d.ts'), 'utf8')
    const start = text.indexOf("'f|public|ten_default_args|*'")
    expect(start).toBeGreaterThan(-1)
    const entry = text.slice(start, text.indexOf('\n    }', start))
    // the signature's GET and POST calls; the rest are the refused calls of this file
    expect(entry.match(/required: 'id'/g)).toHaveLength(2)
    expect(entry.match(/form: /g)).toHaveLength(2)
    expect(entry.length).toBeLessThan(1500)
  })
})
