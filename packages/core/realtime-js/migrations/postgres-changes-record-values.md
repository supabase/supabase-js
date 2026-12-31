# Postgres changes record values are passed through unchanged

**Since:** v2.121.1
**Applies to:** anyone reading `payload.new` or `payload.old` in a `postgres_changes` callback

The Realtime server encodes every column value with `to_jsonb(value::column_type)`, so values already arrive typed. realtime-js used to convert each value again based on its column type. It now hands `record` and `old_record` to the callback exactly as the server sent them.

## What changed

For almost every column type the result is identical. Two cases differ:

| Column type                     | Value in the database  | Before     | Now          |
| ------------------------------- | ---------------------- | ---------- | ------------ |
| `json` / `jsonb`                | `"12"` (a JSON string) | `12`       | `"12"`       |
| `json` / `jsonb`                | `"true"`               | `true`     | `"true"`     |
| `float4` / `float8` / `numeric` | `Infinity`             | `Infinity` | `"Infinity"` |

The `json`/`jsonb` case was a bug: a JSON string was parsed a second time and turned into a different type. Infinite floats and numerics are encoded as strings by Postgres `to_jsonb`, the same way `NaN` already reached the callback as `"NaN"`.

## What to do

- If you stored JSON strings in `json`/`jsonb` columns and relied on them being parsed, parse them yourself. The old conversion kept a string unchanged when it was not valid JSON, so do the same to avoid throwing on values like `"hello"`:

  ```ts
  const parse = (value: unknown) => {
    if (typeof value !== 'string') return value
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }
  ```

- If you compare infinite float or numeric values as numbers, convert them with `Number(value)`.
