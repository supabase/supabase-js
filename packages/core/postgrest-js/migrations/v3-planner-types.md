# v3: planner-typed builders

**Since:** v3.0.0
**Applies to:** anyone using `@supabase/postgrest-js` (or `@supabase/supabase-js`) with TypeScript

## Your code keeps working

In the common case, v2 code compiles on v3 unchanged.

A chain that the generated declarations don't cover types its rows from the `Database` you pass, for example `createClient<Database>()` with a `supabase gen types` Database:

- A query reads the relation's `Row`, according to its select:
  - `select()` or `select('*')` gives the `Row`, minus the relation's computed fields (PostgREST leaves them out of `*`). A Database generated before relations declared `ComputedFields` has them inferred from the functions that take the row, as in v2.
  - A select of plain columns only gives exactly those columns.
  - A mixed select (an alias, an embed, a cast, a JSON path) gives the plain columns it names plus an open record for everything else, because the select may alias or embed.
  - A select that is not a string literal gives `unknown` rows.
- An rpc result comes from the function's `Returns`. Regenerate your Database types so each function that returns a set, an array or one scalar value carries `SetofOptions` with `isScalar`: it tells a set of values (an array with a value per element) from a function that returns one array, and a scalar result from a row. Without it, an array `Returns` is read as a set, as in v2. A function that returns `void` has `null` data. `rpc('fn')` and `rpc('fn', {})` are a type error when every overload of the function requires arguments.
- A Database without named columns, or no Database at all, gives `Record<string, unknown>` rows.

```ts
// notes: { id: number; body: string | null; owner: string }
const { data } = await supabase.from('notes').select('id, body, mine:owner')
// data: ({ id: number; body: string | null } & { [k: string]: any })[]
// data[0].id is number, data[0].body is string | null, data[0].mine is any
```

This fallback applies to a client whose Database is not the generated one. Once declarations are generated, the generated module brands the global `SupabaseDatabase`, and planned types apply only to a client typed with it. A client typed with another Database, such as a hand-written one or older generated types, uses types derived from that Database, and strict mode (Step 2) does not apply to it.

## What's new

The real PostgREST planner (upstream PostgREST compiled to wasm) now types your queries. Results, filter operands, order columns, rpc arguments and results, and insert and update payloads all come from declarations that the `@supabase/postgrest-mapper` generator writes. A query PostgREST would reject becomes a type error in strict mode.

See [How supabase-js v3 types database queries](../../../../docs/PLANNER_TYPES.md) for the details.

The planned types assume the caller can see the rows an embed, a spread or a traced rpc refers to. A row hidden by row-level security makes a to-one embed `null` at runtime even when the foreign key is `NOT NULL`, `!inner` changes which parents are returned, and `.cast<T>()` asserts a type without checking it. This is the same as v2.

`.or()` also takes a list of conditions instead of a string. Each column is checked like the column of `.eq()`, each value like the value of the matching filter method, and the values are encoded for you, so user input can't change the filter. `in` requires an array and `is` requires `true`, `false` or `null`, checked by type and by a runtime `TypeError`:

```ts
.or([
  { column: 'name', operator: 'eq', value: input },
  { and: [{ column: 'age', operator: 'gte', value: 18 }, { column: 'status', operator: 'in', value: ['active', 'invited'] }] },
  { not: { column: 'deleted_at', operator: 'is', value: null } },
])
```

The string form is unchanged.

`.select()` also takes a list of columns. Each name is a column of the table or view, with the type the select string gives it (the declared read type when there is one), and the list needs no entry in the generated declarations, so it also type-checks under `unplanned: 'error'`:

```ts
const { data } = await client.from('users').select(['username', 'status'] as const)
// data: { username: string; status: Status | null }[]
```

A tuple selects exactly its columns, except that a column a condition picks (`[flag ? 'username' : 'status']`) is optional, as the list may not hold it. A union of tuples gives a union of rows. An array that is not a tuple (`readonly ('username' | 'status')[]`) may leave columns out, so its row is `Partial<Pick<Row, C>>`. An empty list, an unknown column and a list on an rpc are type errors. The same list works after `.insert()`, `.update()`, `.upsert()` and `.delete()`.

The list is not a select string: `*`, aliases (`x:name`), JSON paths (`data->theme`), casts, embeds and computed fields are not columns and stay with the string form. Every name is sent quoted when it needs it (`"column whitespace"`, `"a,b"`, `"q\"r"`), so a column whose name contains a comma, a parenthesis, a colon, `->`, `::`, a quote or a backslash is read as that one column, where the same name in a string would be parsed as something else. A filter after a list is checked against the columns of the table. A filter on a JSON path after a literal list (an array literal, or a `const` bound to one, which the scanner sees) is planned like one after `*`. A list the scanner cannot see (a parameter, a computed array) plans nothing, so under `unplanned: 'error'` a JSON-path filter after it is a type error: use a literal list or the select string. Whitespace in a name is part of the name: a list is not whitespace-normalised as a string is.

A function that takes the columns from its caller names the row it returns with two helpers:

```ts
import type { ColumnOf, ColumnsRow } from '@supabase/postgrest-js'

type Col = ColumnOf<Database, 'users'>
async function getUser<const Cols extends readonly [Col, ...Col[]]>(
  username: string,
  columns: Cols
): Promise<ColumnsRow<Database, 'users', Cols> | null> {
  const { data } = await client.from('users').select(columns).eq('username', username).maybeSingle()
  return data
}

const user = await getUser('ada', ['username', 'status']) // { username: string; status: Status | null } | null
```

The return type can also be left out: the row is inferred, and the caller's literal tuple still resolves to the exact `Pick`. Neither form needs a cast, whatever follows `.select(columns)` (`.eq()`, `.order()`, `.limit()`, `.single()`, `.maybeSingle()`).

`ColumnOf<Database, Relation, Schema?>` is the union of the column names, `ColumnsRow<Database, Relation, Cols, Schema?>` is the row `.select(columns)` returns for a list of type `Cols`. A parameter typed `readonly C[]` returns `Partial` rows, and TypeScript says so where the function claims the whole `Pick`.

A filter on an embed name takes only a test for null: `.is('author', null)`, `.not('author', 'is', null)`, or an `or()` condition with `is` and `null`. Any other filter on the embed itself is a type error. Filters on the embed's columns (`author.name`) are unchanged.

## Step 1: set up generation

Install the mapper, then run its `init` command in your project:

```sh
pnpm add -D @supabase/postgrest-mapper
pnpm exec postgrest-mapper init
```

It configures the project and writes the schema snapshot `supabase/postgrest-schema.json` from your running local stack. It then picks one producer of the declarations from the TypeScript your project resolves. On TypeScript 7.1 or later the content mapper supplies them, so no declaration file is generated or included, and it adds only the `postgrest:snapshot` package script; a declaration file that already exists is reported for you to delete. On older TypeScript (or Deno) it generates the declarations once and adds the `postgrest:watch`, `postgrest:check` and `postgrest:snapshot` scripts. When the project depends on `@supabase/supabase-js`, `init` also sets the `importFrom` option of the `contentMappers` entry to `@supabase/supabase-js`, the module the generated declarations import their types from. A step that cannot run (for example, the stack is down) is reported as skipped. `--skip-snapshot`, `--skip-generate` and `--skip-scripts` turn a step off.

Then:

- Commit the snapshot, and re-run `postgrest:snapshot` after each migration.
- On older TypeScript, in CI, run `postgrest:check`. It reads the committed snapshot and needs no database.
- On older TypeScript, during development, run `postgrest:watch`. It polls the live schema and regenerates on change. On TypeScript 7.1, `tsc --runExternalCode` and the language server read the schema themselves, so neither script exists.

The `@supabase/postgrest-mapper` package must be a dependency of the project, because the scripts call its binary.

`init` has no switch between the two producers: it follows the TypeScript version. On TypeScript 7.1 the generated file stays available as an alternative, for CI or an editor that can't enable external code. TypeScript 7.1 refuses a tsconfig with a `contentMappers` entry unless external code is enabled (TS18068), so move the entry to a tsconfig that only the mapper reads (for example `tsconfig.pgrst.json`, extending `tsconfig.json`). Delete the `src/supabase.pgrst-index` stub and its `include` (or `files`) entry, run `postgrest-mapper generate --project tsconfig.pgrst.json --out src/supabase.types.d.ts`, and include that file. Only one of the two may be in the project: both declare the same globals, which TypeScript reports as TS2717. From then on every mapper command (`generate`, with `--watch` or `--check`, and `refresh`) and every package script that runs one takes `--project tsconfig.pgrst.json`, because `tsconfig.json` no longer holds the `contentMappers` entry, and the strictness option of Step 2 goes in the entry of `tsconfig.pgrst.json`.

The mapper prints warnings as `warning: …` (the content mapper logs them on stderr). One to act on is `unresolved select at <file>:<line>`: the mapper resolves only bindings in the same file, so a select passed through an imported constant is not planned and falls back. If a source file can't be read or has a syntax error, or a directory can't be listed (diagnostic 2004), the CLI writes nothing and the content mapper keeps the last complete declarations.

Once declarations exist, you can drop the type arguments. `createClient(url, key)` reads the global `SupabaseDatabase`:

```diff
- const supabase = createClient<Database>(url, key)
+ const supabase = createClient(url, key)
```

## Step 2: opt into strictness

The Database fallback lasts until a chain is generated. Once every chain is generated, make an ungenerated chain a type error. This also disables the fallback. Set the mapper option `unplanned: 'error'` in the `options` of the `contentMappers` entry, then regenerate. The entry is in `tsconfig.json`, or in `tsconfig.pgrst.json` if you moved it there for the generated-file alternative (Step 1):

```jsonc
{
  "contentMappers": [
    {
      "package": "@supabase/postgrest-mapper",
      "extensions": [".pgrst-index"],
      "options": {
        "unplanned": "error",
        // ...the options `init` wrote
      },
    },
  ],
}
```

Do not redeclare `SupabasePgrstStatus` in your own code: the generated declarations already declare it, and a second declaration with a different `unplanned` is error TS2717.

In strict mode, an unplanned select literal is a type error. A select that is not a literal is `unknown`, because it has no key that could be missing. Strict mode applies to a client typed with the generated `SupabaseDatabase`, not to one typed with another Database.

## Step 3: replace deprecated forms

These forms still work. Move to the new ones when convenient. One exception: `.returns<T>()` and `.overrideTypes<T>()` are no longer available after `.explain()` or `.geojson()`, and neither is `.cast<T>()`; assert the type on the awaited `data` instead (`const plan = data as MyPlan[]`).

### `.returns<T>()`

It still replaces the whole `data`: an array for rows, one object after `.single()`. Prefer `.cast<Row>()`, which takes the type of one row.

```diff
- .select('id, name').returns<Foo[]>()
+ .select('id, name').cast<Foo>()
```

### `.overrideTypes<T, { merge?: boolean }>()`

It keeps its v2 semantics, applied on top of the planner's result: it merges by default, and `{ merge: false }` replaces. Prefer `.cast<T>()`, or a declaration in `supabase.overrides.ts` to override a column everywhere it appears.

```diff
- .select('id, status').overrideTypes<{ id: number }[], { merge: false }>()
+ .select('id, status').cast<{ id: number }>()
```

### `.single<T>()` and `.maybeSingle<T>()`

The type argument now means `.cast<T>()` before the call. Write that instead.

```diff
- .select('id, name').single<Foo>()
+ .select('id, name').cast<Foo>().single()
```

### Explicit row type on writes

`.insert<Row>(values)`, `.upsert<Row>(values)` and `.update<Row>(values)` still compile, and the values are checked
against `Row`. `Row` must fit the table's `Insert` or `Update` type. A `count` option stays in the response type as
`number | null`. Without the type argument, the values are checked against the table directly, so you can drop it.

### `foreignTable`

The `foreignTable` option on `.order()`, `.limit()`, `.range()`, `.or()` and `.filter()` is an alias of `referencedTable`. When both are given, `referencedTable` wins.

```diff
- .order('name', { foreignTable: 'instruments', ascending: false })
+ .order('name', { referencedTable: 'instruments', ascending: false })
```

### Client generics

These forms are accepted, and the options object is ignored:

- `createClient<Database, { PostgrestVersion: '12' }>()`
- `createClient<Database, { PostgrestVersion: '12' }, 'schema'>()`
- `createClient<Database, 'schema'>()`

The `PostgrestClientOptions` type is still exported, and deprecated.

The v3 form takes no type arguments once declarations are generated.

```diff
- createClient<Database, { PostgrestVersion: '12' }>(url, key)
+ createClient(url, key)
```

## Step 4: rare breaking changes

- **TypeScript 5.1 or later is required.** The builders use `const` type parameters, and the argument checks rely on template literal inference that TypeScript 5.0 doesn't do.
- **Builder type arguments changed shape.** If you wrote `PostgrestFilterBuilder<...>` or another builder type by hand, let inference work instead. With `@supabase/supabase-js`, `QueryData<typeof query>`, `QueryResult<typeof query>` and `QueryError` give the result types.
- **`UnstableGetResult` is removed.** It wrapped the v2 type-level select parser, which no longer exists.
- **The 4th and 5th type parameters of v2 `SupabaseClient` (`Schema`, `ClientOptions`) are removed.**
- **`overrideTypes<T, {}>()` now merges.** v2 replaced when you passed an explicit empty options object. Pass `{ merge: false }` to replace.
- **`.rpc(fn, args, { get: true })` can fail with `PGRSTJS01`.** `GET` and `HEAD` send the arguments in the query string, so the client refuses a call it can't encode faithfully, before any network call. The result is `{ data: null, error }` with `error.code === 'PGRSTJS01'` (it throws after `.throwOnError()`). It happens for:
  - a reserved key: `select`, `columns`, `on_conflict`, or a key ending in `.order`, `.limit`, `.offset`, `.and` or `.or`
  - a value whose encoded text PostgREST would read as a filter, such as the string `'eq.x'` or `'in.(1,2)'`
  - a value that can't be serialized, such as an invalid `Date` or a circular object (`GET and HEAD cannot encode the value of '<key>': ...`)

  Use `POST` (no `get`) for the first two. Under `POST` the body is JSON: a circular object makes `JSON.stringify` throw, so fix the input, and an invalid `Date` is sent as `null`, so the function receives NULL. The same refusal applies to `head: true`.

- **rpc arguments take `null`, and a `GET` or `HEAD` refuses it in the types.** The generated `Args` of a function lets a `POST` call send `null` for an argument: `p: T | null`, or `p?: T | null` when it has a default. An explicit `null` counts as sent, so it picks the overload or variant that has the argument and replaces the default, while leaving the key out (or `undefined`) uses the default. An argument of a `NOT NULL` domain does not take `null`, because the database refuses it. For a scalar `STRICT` function a `null` argument makes the result `null`, so its result stays `T | null` unless the overrides file declares `nullable: false`, and then none of its arguments takes `null`. A query string has no `null`, so a call that may be sent as `GET` or `HEAD` (`{ get: true }`, `{ head: true }`, or a flag the types can't narrow) is a type error for a value whose type includes `null` (a `Json` value, `string | null`). This is a type check only: the runtime sends what it is given, as before.

- **Filter and rpc values are encoded.** Filters (`eq`, `contains`, `in`, ...) and `GET`/`HEAD` rpc arguments now turn a JS value into query-string text in one place: an array becomes a quoted Postgres array literal (`['a,b', 'c']` is sent as `{"a,b",c}`), an object becomes JSON, and a `Date` becomes an ISO string. Other class instances, such as a `URL`, keep their string form. v2 joined array elements with commas and left quoting to you, so if you hand-quoted elements, pass the raw values now:

  ```diff
  - .contains('tags', ['"a,b"'])
  + .contains('tags', ['a,b'])
  ```

  A JS array is always sent as a Postgres array literal. For a `json` or `jsonb` column or argument, pass a JSON array as `JSON.stringify(value)`: the array literal isn't JSON, so the filter fails (the empty array is sent as `{{}}`, which no `jsonb` value equals). Prefer the list form of `or()`, which encodes every value. When you still build an `or()` or `and()` string by hand, or the list of `filter('col', 'in', ...)`, wrap each value in `encodeFilterValue` so commas and parentheses can't end it early:

  ```ts
  .or(`name.eq.${encodeFilterValue('Smith, John (Jr.)')},status.eq.active`)
  ```
