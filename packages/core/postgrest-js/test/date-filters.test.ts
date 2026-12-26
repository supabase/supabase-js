import { runInNewContext } from 'vm'

import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:54321/rest/v1'

// `Date.prototype.toString()` gives `Mon Jun 01 2026 15:00:00 GMT+0500 (...)`,
// which Postgres rejects, so filters send a `Date` as ISO 8601 like a JSON body.
describe('Date operands in filters', () => {
  const unused: typeof fetch = () => Promise.reject(new Error('not called'))
  const postgrest = new PostgrestClient(REST_URL, { fetch: unused })
  const param = (builder: unknown) => (builder as { url: URL }).url.searchParams.get('created_at')

  const iso = '2026-06-01T10:00:00.123Z'
  const date = new Date(iso)

  test.each([
    ['eq', (q: any) => q.eq('created_at', date), `eq.${iso}`],
    ['neq', (q: any) => q.neq('created_at', date), `neq.${iso}`],
    ['gt', (q: any) => q.gt('created_at', date), `gt.${iso}`],
    ['gte', (q: any) => q.gte('created_at', date), `gte.${iso}`],
    ['lt', (q: any) => q.lt('created_at', date), `lt.${iso}`],
    ['lte', (q: any) => q.lte('created_at', date), `lte.${iso}`],
    ['isDistinct', (q: any) => q.isDistinct('created_at', date), `isdistinct.${iso}`],
    ['in', (q: any) => q.in('created_at', [date, 'now']), `in.(${iso},now)`],
    ['notIn', (q: any) => q.notIn('created_at', [date, 'now']), `not.in.(${iso},now)`],
    ['match', (q: any) => q.match({ created_at: date }), `eq.${iso}`],
    ['not', (q: any) => q.not('created_at', 'gte', date), `not.gte.${iso}`],
    ['filter', (q: any) => q.filter('created_at', 'gte', date), `gte.${iso}`],
  ])('%s sends a Date as ISO 8601', (_, apply, value) => {
    expect(param(apply(postgrest.from('events').select()))).toBe(value)
  })

  test('a Date from another realm is sent as ISO 8601', () => {
    const foreign = runInNewContext('new Date(iso)', { iso })
    expect(foreign instanceof Date).toBe(false)
    expect(param(postgrest.from('events').select().gte('created_at', foreign))).toBe(`gte.${iso}`)
  })

  test('an invalid Date does not throw and is left for the service to reject', () => {
    const query = postgrest.from('events').select().gte('created_at', new Date(NaN))
    expect(param(query)).toBe('gte.Invalid Date')
  })
})

describe('Date operands in filters, against PostgREST', () => {
  const postgrest = new PostgrestClient(REST_URL)
  const events = () => postgrest.from('events').select('event_type')

  test('gte returns the rows from that instant on', async () => {
    const res = await events().gte('created_at', new Date('2025-01-01T00:00:00Z'))
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ event_type: 'logout' }])
  })

  test('in returns the rows at one of the instants', async () => {
    const res = await events().in('created_at', [
      new Date('2024-06-15T00:00:00Z'),
      new Date('2020-01-01T00:00:00Z'),
    ])
    expect(res.error).toBeNull()
    expect(res.data).toEqual([{ event_type: 'login' }])
  })
})
