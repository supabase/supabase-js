import { PostgrestClient } from '../src/index'
import PostgrestError from '../src/PostgrestError'
import { Database } from './types.override'

const REST_URL = 'https://example.com'

const okJson = (payload: unknown) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  text: () => Promise.resolve(JSON.stringify(payload)),
  headers: new Headers(),
})

describe('maybeSingle cardinality handling', () => {
  test('preserves the JSON plan array when explaining a previous maybeSingle query', async () => {
    const plan = [{ Plan: { 'Node Type': 'Seq Scan' } }]
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(okJson([{ username: 'supabot' }]))
      .mockResolvedValueOnce(okJson(plan))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock })
    const query = postgrest.from('users').select('username')

    expect((await query.maybeSingle()).data).toEqual({ username: 'supabot' })

    const result = await query.explain({ format: 'json' })
    expect(result.error).toBeNull()
    expect(result.data).toEqual(plan)
  })

  test('preserves row cardinality while the builder is reused for a plan', async () => {
    const rows = [{ username: 'a' }, { username: 'b' }]
    const fetchMock = jest.fn().mockResolvedValue(okJson(rows))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock })
    const query = postgrest.from('users').select('username')
    const pendingRows = query.maybeSingle().then((result) => result)

    query.explain({ format: 'json' })

    expect((await pendingRows).error?.code).toBe('PGRST116')
    query.setHeader('Accept', 'application/json')
    expect((await query).error?.code).toBe('PGRST116')
  })

  test('decodes a pending plan using the headers sent with that request', async () => {
    const plan = [{ Plan: { 'Node Type': 'Seq Scan' } }]
    const fetchMock = jest.fn().mockResolvedValue(okJson(plan))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock })
    const query = postgrest.from('users').select('username')
    query.maybeSingle()
    const pendingPlan = query.explain({ format: 'json' }).then((result) => result)

    query.setHeader('Accept', 'application/json')
    expect((await pendingPlan).data).toEqual(plan)
  })

  test('unwraps a single row', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson([{ username: 'supabot' }]))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock as any })

    const res = await postgrest.from('users').select('username').maybeSingle()

    expect(res.error).toBeNull()
    expect(res.data).toEqual({ username: 'supabot' })
    expect(res.status).toBe(200)
  })

  test('returns null data when no rows match', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson([]))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock as any })

    const res = await postgrest.from('users').select('username').maybeSingle()

    expect(res.error).toBeNull()
    expect(res.data).toBeNull()
  })

  test('returns a PGRST116 error when multiple rows are returned', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(okJson([{ username: 'supabot' }, { username: 'kiwicopple' }]))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock as any })

    const res = await postgrest.from('users').select('username').maybeSingle()

    expect(res.data).toBeNull()
    expect(res.status).toBe(406)
    expect(res.statusText).toBe('Not Acceptable')
    expect(res.error?.code).toBe('PGRST116')
  })

  test('honours throwOnError() when multiple rows are returned', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(okJson([{ username: 'supabot' }, { username: 'kiwicopple' }]))
    const postgrest = new PostgrestClient<Database>(REST_URL, { fetch: fetchMock as any })

    await expect(
      postgrest.from('users').select('username').maybeSingle().throwOnError()
    ).rejects.toThrow(PostgrestError)
  })
})
