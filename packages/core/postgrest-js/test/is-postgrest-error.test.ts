import { PostgrestClient, PostgrestError, isPostgrestError } from '../src/index'
import type { PostgrestErrorCode } from '../src/index'

const REST_URL = 'http://localhost:3000'

const errorFetch = (status: number, body: object) =>
  jest.fn().mockResolvedValue({
    ok: false,
    status,
    statusText: 'Error',
    headers: new Headers(),
    text: async () => JSON.stringify(body),
  })

describe('isPostgrestError', () => {
  const pgrst116 = {
    code: 'PGRST116',
    details: 'The result contains 0 rows',
    hint: null,
    message: 'Cannot coerce the result to a single JSON object',
  }

  test('matches a PostgrestError instance', () => {
    expect(
      isPostgrestError(
        new PostgrestError({ message: 'm', details: '', hint: '', code: 'PGRST116' })
      )
    ).toBe(true)
  })

  test('matches the error a query resolves with', async () => {
    const client = new PostgrestClient(REST_URL, { fetch: errorFetch(406, pgrst116) as any })

    const { error } = await client.from('users').select().single()

    expect(error).not.toBeInstanceOf(PostgrestError)
    expect(isPostgrestError(error)).toBe(true)
    expect(error?.code).toBe('PGRST116')
  })

  test('matches the error thrown by throwOnError()', async () => {
    const client = new PostgrestClient(REST_URL, { fetch: errorFetch(406, pgrst116) as any })

    const thrown = await client
      .from('users')
      .select()
      .single()
      .throwOnError()
      .then(
        () => null,
        (error: unknown) => error
      )

    expect(isPostgrestError(thrown)).toBe(true)
  })

  test('matches an error after a JSON round trip', () => {
    const error = new PostgrestError({ message: 'm', details: 'd', hint: 'h', code: '42501' })

    expect(isPostgrestError(JSON.parse(JSON.stringify(error)))).toBe(true)
  })

  test('matches the error of a failed fetch', async () => {
    const client = new PostgrestClient(REST_URL, {
      fetch: jest.fn().mockRejectedValue(new TypeError('fetch failed')) as any,
    })

    const { error } = await client.from('users').select()

    expect(isPostgrestError(error)).toBe(true)
    expect(error?.code).toBe('')
  })

  test.each([
    null,
    undefined,
    'PGRST116',
    new Error('plain'),
    { message: 'm', code: 'PGRST116' },
    { message: 'm', code: 404, details: '', hint: '' },
    { message: 'm', code: 'PGRST116', details: [], hint: null },
    { message: 'm', code: 'PGRST116', details: null, hint: 42 },
    { message: 'm', code: 'PGRST116', details: undefined, hint: undefined },
  ])('does not match %p', (value) => {
    expect(isPostgrestError(value)).toBe(false)
  })

  test('PostgrestErrorCode accepts the known codes and any other string', () => {
    const codes: PostgrestErrorCode[] = ['PGRST116', 'PGRST205', '42501', '']
    const error = new PostgrestError({ message: 'm', details: '', hint: '', code: codes[0] })
    const code: string = error.code

    expect(code).toBe('PGRST116')
  })
})
