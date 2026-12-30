import { applyPreferences } from '../src/prefer'

const prefer = (value?: string) => new Headers(value === undefined ? {} : { Prefer: value })

describe('applyPreferences', () => {
  test('leaves the header untouched when there is nothing to apply', () => {
    const headers = prefer('timezone=Asia/Tashkent, count=planned')
    applyPreferences(headers, [])
    expect(headers.get('Prefer')).toBe('timezone=Asia/Tashkent, count=planned')
  })

  test('sets the header when the client set none', () => {
    const headers = prefer()
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('count=exact')
  })

  test('replaces a conflicting key and keeps the rest', () => {
    const headers = prefer('tx=rollback, count=planned, timezone=UTC')
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('tx=rollback, timezone=UTC, count=exact')
  })

  test('applies several preferences at once', () => {
    const headers = prefer('timezone=UTC, return=representation')
    applyPreferences(headers, ['count=exact', 'return=minimal'])
    expect(headers.get('Prefer')).toBe('timezone=UTC, count=exact, return=minimal')
  })

  test('tolerates missing spaces and a trailing comma', () => {
    const headers = prefer('tx=rollback,count=planned,')
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('tx=rollback, count=exact')
  })

  test('compares keys exactly, because PostgREST does', () => {
    // `Count=planned` is invalid to the server rather than a conflicting
    // preference, so it is not ours to remove.
    const headers = prefer('Count=planned')
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('Count=planned, count=exact')
  })

  test('keeps a token that carries no value', () => {
    const headers = prefer('anything, count=planned')
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('anything, count=exact')
  })

  test('a valueless preference replaces another valueless one', () => {
    const headers = prefer('anything, count=planned')
    applyPreferences(headers, ['something'])
    expect(headers.get('Prefer')).toBe('count=planned, something')
  })

  test('reads preferences spread across repeated header lines', () => {
    const headers = new Headers()
    headers.append('Prefer', 'tx=rollback')
    headers.append('Prefer', 'count=planned')
    applyPreferences(headers, ['count=exact'])
    expect(headers.get('Prefer')).toBe('tx=rollback, count=exact')
  })
})
