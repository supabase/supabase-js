<br />
<p align="center">
  <a href="https://supabase.io">
        <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/supabase/supabase/master/packages/common/assets/images/supabase-logo-wordmark--dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/supabase/supabase/master/packages/common/assets/images/supabase-logo-wordmark--light.svg">
      <img alt="Supabase Logo" width="300" src="https://raw.githubusercontent.com/supabase/supabase/master/packages/common/assets/images/logo-preview.jpg">
    </picture>
  </a>

  <h1 align="center">Supabase PostgREST JS SDK</h1>

  <h3 align="center">Isomorphic JavaScript SDK for <a href="https://postgrest.org">PostgREST</a> with an ORM-like interface.</h3>

  <p align="center">
    <a href="https://supabase.com/docs/guides/database">Guides</a>
    ·
    <a href="https://supabase.com/docs/reference/javascript/select">Reference Docs</a>
    ·
    <a href="https://supabase.github.io/supabase-js/postgrest-js/v2/spec.json">TypeDoc</a>
  </p>
</p>

<div align="center">

[![Build](https://github.com/supabase/supabase-js/workflows/CI/badge.svg)](https://github.com/supabase/supabase-js/actions?query=branch%3Amaster)
[![Package](https://img.shields.io/npm/v/@supabase/postgrest-js)](https://www.npmjs.com/package/@supabase/postgrest-js)
[![License: MIT](https://img.shields.io/npm/l/@supabase/supabase-js)](#license)
[![pkg.pr.new](https://pkg.pr.new/badge/supabase/postgrest-js)](https://pkg.pr.new/~/supabase/postgrest-js)

</div>

### Quick start

Install

```bash
npm install @supabase/postgrest-js
```

Usage

```js
import { PostgrestClient } from '@supabase/postgrest-js'

const REST_URL = 'http://localhost:3000'
const postgrest = new PostgrestClient(REST_URL)
```

- [select()](https://supabase.com/docs/reference/javascript/select)
- [insert()](https://supabase.com/docs/reference/javascript/insert)
- [update()](https://supabase.com/docs/reference/javascript/update)
- [delete()](https://supabase.com/docs/reference/javascript/delete)

#### Typing

Query results are typed by a planner: the real PostgREST planner (upstream PostgREST compiled to wasm) answers for every query in your project, and the `@supabase/postgrest-mapper` generator writes the answers as global interfaces (`SupabaseSelects`, `SupabaseOperands`, `SupabaseDatabase`, `SupabasePgrstStatus`) that the builders look up. `select('id, channels(id)')` returns the row that query produces, and filters take the column's type. The client no longer parses select strings at the type level.

A chain the generated declarations don't cover is typed from the `Database` you pass (`new PostgrestClient<Database>()` with a `supabase gen types typescript` database): the relation's `Row` (minus its computed fields) for `*`, exactly the columns for a select of plain columns, the plain columns it names plus an open record for a select that aliases or embeds, and `unknown` for a select that is not a literal. An rpc answers with the function's `Returns`, and its `Args` take `null` for any argument the database does not reject it for (a `GET` or `HEAD` call refuses a `null`-typed value in the types, and an index-signature argument bag one that can be `null`: the query string has none). A STRICT function declared never null also requires an argument that defaults to NULL, since leaving it out sends NULL; that does not hold for a computed field or for the `{}` a body overload admits, whose results keep `| null`, and a variant cannot omit such an argument. An argument of a STRICT function declared never null or of a `NOT NULL` domain excludes a top-level `null`, typed `unknown` or JSON included (a nested JSON `null` stays allowed). A write to a view an `INSTEAD OF` trigger takes answers, for the statements the trigger takes, with the columns' own types and `null`; the statements it does not take answer as a write PostgreSQL carries out, and a read of the view keeps its predicates. A view over a trigger view inherits the statements only when PostgreSQL can rewrite a write to it (the sole `FROM` relation of each view leads down to the trigger, every layer automatically updatable; a trigger view reached only through a predicate grants nothing), and only for the columns that pass through every layer; only a `CHECK OPTION` above a trigger proves the response, and it never narrows the input; a relation union is planned per member (`t` for a trigger member, `w` for the others). A Database without named columns, or no Database, gives `Record<string, unknown>` rows. With the mapper option `unplanned: 'error'`, a select literal the generator didn't cover is a type error and the fallback is off; a select that is not a literal stays `unknown`. Planned types and strict mode apply only to a client typed with the generated `SupabaseDatabase`; a client typed with another Database reads types derived from it. An rpc whose name is a union (`rpc(flag ? 'a' : 'b')`) gets no `Returns` fallback, so a call the generated declarations don't cover has `unknown` data; call each function by its literal name.

When you need to state a result yourself, use `.cast<T>()`, which takes the type of one row and does nothing at runtime. `.returns<T>()`, `.overrideTypes<T>()`, `.single<T>()`, `.maybeSingle<T>()` and the `foreignTable` option still work but are deprecated:

```ts
const { data } = await postgrest.from('users').select(columns).cast<{ id: number }>()
```

To set up generation, and for the v2 to v3 changes, see the [migration guide](./migrations/v3-planner-types.md).

To type a column yourself, declare it in `supabase.overrides.ts`, keyed by `schema.table.column`, with a reason. A `read` declaration types what a select returns and what a filter compares it with, an `insert` or `update` one the payload of that mutation, and the three are independent; the mapper validates the declaration against the schema and the column's own nullability stays outside. Postgres arrays are typed with non-null, one-dimensional elements (`int4[]` is `number[]`), because Postgres doesn't enforce element nullability or dimensions; a declaration must fit the type the database gives the column, so state the row of a call that reads such an array with `.cast<T>()`:

The mapper reads `supabase.overrides.ts` next to the `tsconfig.json`. To keep the file elsewhere, name it in the options of the content mapper entry (`"overrides": "src/supabase.overrides.ts"`, relative to the tsconfig), and include the check file the mapper writes beside it (`supabase.overrides.check.ts`) in the `include` of the tsconfig: a declaration that does not fit the column is reported there (the content mapper checks the same assertions inside its own module, where the errors surface at the index file).

```ts
// src/supabase.overrides.ts, with "overrides": "src/supabase.overrides.ts" in the mapper options
export type Overrides = {
  columns: {
    'public.authors.socials': {
      read: { value: { github?: string; mastodon?: string } }
      reason: 'the profile form writes these two keys'
    }
  }
}
```

Typing requires TypeScript 5.1 or later (the builders use `const` type parameters, and the argument checks rely on template literal inference that TypeScript 5.0 doesn't do).

A filter on an embedded column makes that embed nullable in the result, because the filtered-out rows come back as `null`. Three rare forms don't widen the embed, so it stays non-null in the type:

- a union-typed column that mixes root and embedded columns (`.eq(col, v)` where `col` is `'id' | 'channels.id'`)
- `.match()` given a union of object types
- `.filter()` with a nested column relative to `referencedTable` (`.filter('channels.id', 'eq', 1, { referencedTable: 'messages' })`)

Write those filters with a literal column, or with `.eq()` on the full path (`.eq('messages.channels.id', 1)`).

#### Custom `fetch` implementation

`postgrest-js` uses the runtime's global `fetch` to make HTTP requests, but an alternative `fetch` implementation can be provided as an option. This is useful in environments where the global `fetch` is unavailable or where you want to customize request behavior:

```js
import { PostgrestClient } from '@supabase/postgrest-js'

const REST_URL = 'http://localhost:3000'
const postgrest = new PostgrestClient(REST_URL, {
  fetch: (...args) => fetch(...args),
})
```

## Development

This package is part of the [Supabase JavaScript monorepo](https://github.com/supabase/supabase-js). To work on this package:

### Building

```bash
# Build (from monorepo root)
pnpm nx build postgrest-js

# Build with watch mode for development
pnpm nx build:watch postgrest-js

# TypeScript type checking
pnpm nx type-check postgrest-js

# Generate documentation
pnpm nx docs postgrest-js
```

### Testing

**Supabase CLI Required!** The `postgrest-js` tests use the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) to run a local PostgreSQL database and PostgREST server.

#### Quick Start

```bash
# Run all tests (from monorepo root)
pnpm nx test:ci:postgrest postgrest-js
```

This single command automatically:

1. Stops any existing Supabase CLI containers
2. Starts PostgreSQL database and PostgREST server via Supabase CLI
3. Resets and seeds the database
4. Runs all Jest unit tests with coverage
5. Cleans up containers

#### Individual Test Commands

```bash
# Run Jest tests with coverage (requires infrastructure running)
pnpm nx test:run postgrest-js

# Run type tests with tstyche
pnpm nx test:types postgrest-js

# Run smoke tests (CommonJS and ESM imports)
pnpm nx test:smoke postgrest-js

# Format code
pnpm nx format postgrest-js

# Check formatting
pnpm nx format:check postgrest-js
```

#### Test Infrastructure

The tests use Supabase CLI to spin up:

- **PostgreSQL** - Database with test schema and seed data (port 54322)
- **PostgREST** - REST API server that the client connects to (port 54321)

```bash
# Manually manage test infrastructure (from monorepo root)
pnpm nx test:infra postgrest-js      # Start containers
pnpm nx test:clean-pre postgrest-js  # Stop and remove containers
```

Or directly via Supabase CLI:

```bash
cd packages/core/postgrest-js
npx supabase --workdir ./test start        # Start all services
npx supabase --workdir ./test db reset     # Reset and seed database
npx supabase --workdir ./test stop         # Stop all services
```

#### Regenerating TypeScript Types

The tests are typed by declarations that `@supabase/postgrest-mapper` generates from the test schema and from the queries the tests make. After changing the schema or a query in a test, regenerate them:

```bash
# From the monorepo root
pnpm run codegen:postgrest
```

This command:

1. Uses the running test stack, or starts one for the run and stops it afterwards
2. Snapshots the schema into `test/postgrest-schema.json` (`postgrest-mapper snapshot`)
3. Generates `test/postgrest.generated.d.ts` from that snapshot and the queries in `test/**/*.test.ts` (`postgrest-mapper generate`, options in `tsconfig.test.json`)

`pnpm run codegen:check:postgrest` verifies both files without writing them.

#### Test Types Explained

- **Unit Tests** - Jest tests covering all client functionality (`pnpm nx test:run postgrest-js`)
- **Type Tests** - Validates the planner-typed builders using tstyche (`pnpm nx test:types postgrest-js`). The tests live in `test/types/` and run twice, against a loose and a strict `SupabasePgrstStatus` fixture (`tstyche.config.json` and `tstyche.strict.config.json`). `test/types/mutate.sh` is a negative control: it breaks one rule of the type machinery at a time and checks that the tests fail
- **Smoke Tests** - Basic import/require tests for CommonJS and ESM (`pnpm nx test:smoke postgrest-js`)

#### Prerequisites

- **Supabase CLI** must be installed ([instructions](https://supabase.com/docs/guides/local-development/cli/getting-started)) or can be used through `npx` (`npx supabase`)
- **Docker** must be installed and running (Supabase CLI uses Docker under the hood)
- **Port 54321** - PostgREST API
- **Port 54322** - PostgreSQL database
- **Port 54323** - Supabase Studio (used for type generation)

#### PostgREST v12 Backward Compatibility Tests

We maintain backward compatibility tests for PostgREST v12 (the current Supabase CLI uses v14+). These tests ensure the SDK works correctly for users still running older PostgREST versions.

```bash
# Run v12 compatibility tests (requires Docker)
pnpm nx test:ci:v12 postgrest-js
```

This command:

1. Starts PostgREST v12 + PostgreSQL in Docker (ports 3012/5433)
2. Runs runtime tests that verify v12-specific behavior
3. Cleans up containers

**Note:** These v12 tests will be removed when v3 ships (sometime in 2026).

### Contributing

We welcome contributions! Please see our [Contributing Guide](../../../CONTRIBUTING.md) for details on how to get started.

For major changes or if you're unsure about something, please open an issue first to discuss your proposed changes.

## License

This repo is licensed under MIT License.
