/**
 * Helpers for the `Prefer` request header.
 *
 * PostgREST reads the **first** value it finds for a repeated preference. Its
 * `parsePrefs` takes the head of the matches, and its own doctest spells it out:
 * `Prefer: tx=commit, tx=rollback` resolves to `Commit`. See
 * `src/library/PostgREST/ApiRequest/Preferences.hs` in supabase/postgrest.
 *
 * So a per-call preference that is merely appended behind a conflicting
 * client-level one is ignored by the server. To make the per-call value win, the
 * client value for that same key has to go.
 */

/**
 * The key of a single preference, or `null` when the token carries no `=`.
 *
 * Keys are compared exactly, without case folding, because PostgREST compares
 * them that way: it matches tokens byte for byte against its own lower-case
 * forms, and reads `timezone=` and `max-affected=` with a case-sensitive prefix
 * check. A token that differs in case is invalid to the server rather than
 * conflicting with anything, so it is left where the caller put it, and
 * `handling=strict` reports it.
 */
function preferenceKey(preference: string): string | null {
  const separator = preference.indexOf('=')
  return separator === -1 ? null : preference.slice(0, separator)
}

/** Split a `Prefer` header value into its individual preferences. */
function splitPreferences(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((preference) => preference.trim())
    .filter((preference) => preference !== '')
}

/**
 * The `missing` preference for a bulk insert or upsert's `defaultToNull` option.
 *
 * An unset option sends nothing, so a client-level `Prefer: missing=...` still
 * applies, and without one the server's own default (`null`) does. An explicit
 * `true` sends `missing=null`, so it also replaces a client-level
 * `missing=default`.
 *
 * @param defaultToNull - The caller's `defaultToNull` option
 */
export function missingPreference(defaultToNull: boolean | undefined): string | null {
  if (defaultToNull === undefined) return null
  return defaultToNull ? 'missing=null' : 'missing=default'
}

/**
 * Set `preferences` on `headers`, keeping every preference already there whose
 * key is not among them.
 *
 * Tokens that carry no value share the single `null` key, so one replaces
 * another and an ordinary `key=value` preference never displaces one.
 *
 * The preferences being applied go last, but order does not decide the outcome:
 * the conflicting keys have already been removed, so each key appears once.
 * PostgREST strips surrounding whitespace when it splits the header, so the
 * `, ` separator is only for readability.
 *
 * @param headers - The headers to modify in place
 * @param preferences - The preferences to apply, such as `count=exact`
 */
export function applyPreferences(headers: Headers, preferences: string[]): void {
  if (preferences.length === 0) return

  const keys = new Set(preferences.map(preferenceKey))
  const kept = splitPreferences(headers.get('Prefer')).filter(
    (preference) => !keys.has(preferenceKey(preference))
  )

  headers.set('Prefer', [...kept, ...preferences].join(', '))
}
