import 'jest'

import { FunctionsClient } from '../../src/index'

/**
 * Unit tests (no relay) for URLSearchParams request bodies. fetch form-encodes
 * them itself, so the client must pass them through instead of JSON-encoding.
 */
describe('URLSearchParams body', () => {
  const send = async (headers?: Record<string, string>) => {
    const customFetch = jest.fn(async () => new Response('ok')) as any
    const client = new FunctionsClient('http://localhost', { customFetch })
    const body = new URLSearchParams({ name: 'Ann', note: 'a&b' })
    const { error } = await client.invoke('fn', { body, headers })
    expect(error).toBeNull()
    const init = customFetch.mock.calls[0][1]
    return { request: new Request('http://localhost', init), init }
  }

  test('is sent form-encoded', async () => {
    const { request } = await send()
    expect(request.headers.get('Content-Type')).toMatch(/^application\/x-www-form-urlencoded/)
    expect(await request.text()).toBe('name=Ann&note=a%26b')
  })

  test('is sent form-encoded when the caller sets Content-Type', async () => {
    const { request } = await send({ 'content-type': 'application/x-www-form-urlencoded' })
    expect(request.headers.get('Content-Type')).toBe('application/x-www-form-urlencoded')
    expect(await request.text()).toBe('name=Ann&note=a%26b')
  })
})
