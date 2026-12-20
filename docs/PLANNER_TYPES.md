# How supabase-js v3 types database queries

This document explains how supabase-js v3 (and postgrest-js, the package that builds its database queries) works out the
TypeScript type of a query's result. It assumes you know TypeScript and have written a supabase-js query, and nothing about
the internals. For a hands-on tour, open the example project at
[`packages/core/supabase-js/example/planner-types`](../packages/core/supabase-js/example/planner-types/README.md) and hover the
queries. If you read one section, read [A query, step by step](#a-query-step-by-step).

## The idea in one sentence

TypeScript no longer parses select strings. A tool finds every query in the project, asks the **real PostgREST planner**
what each one returns, and writes the answers into a declaration file. The builders then look up their result type by key.

## Words used here

- **PostgREST**: the server behind a Supabase project's database API. It turns an HTTP request such as
  `GET /posts?select=title,author(name)` into SQL. supabase-js builds those requests.
- **Select string**: the argument of `.select()`, such as `'title, author(name)'`. It names columns, embeds (related rows,
  like `author(name)`), aliases, casts and aggregates.
- **Chain**: one query written with the builders, from `supabase.from('posts')` or `supabase.rpc('fn')` to the last call
  before `await`. The client can have any name (`supa`, `this.db`, `getClient()`): the mapper reads every `.from()` and
  `.rpc()` call, and keys do not include the client's name.
- **Planner**: the part of PostgREST that reads a request and the database schema and decides what SQL to run and what
  the response looks like. v3 runs PostgREST's own planner, compiled to WebAssembly (wasm), at development time. This is
  where the name **planner types** comes from: folders and files called `planner` or `planner-types` in this repository
  belong to this design.
- **Result shape**: what the planner says a request returns: each field, its type, whether it can be null, and for each
  embed whether it is one row or many.
- **Mapper**: `@supabase/postgrest-mapper`, the tool that finds the chains in a project, asks the planner about each one
  and writes the answers as TypeScript declarations.
- **Key** and **entry**: each chain gets a key built from its kind, schema, table and select string. The generated
  declarations hold one entry per key, and the builders read their result type from that entry.
- **Schema snapshot**: `postgrest-schema.json`, a committed copy of what the planner needs to know about the database,
  so that generating types needs no running database.
- **Content mapper**: a TypeScript 7.1 feature that lets the compiler ask a tool for a file's contents. With it, the
  mapper hands the declarations to the compiler directly, and there is no generated file.
- **Unplanned**: a chain with no entry yet, for example because its select string is built at runtime. It gets a looser
  type (see [When there is no plan](#when-there-is-no-plan)).

## Why change

In v2, the type of `select('id, author(name)')` came from a parser written in TypeScript's type system. It re-implemented
PostgREST's select grammar, embedding rules and nullability rules in types. It was:

- **Hard to maintain.** Every PostgREST feature (spreads, aggregates, JSON paths, computed fields, `!inner`, casts) had to be
  written a second time in type-level code.
- **Never quite right.** The type parser guessed from the generated `Database` type. It could not see foreign key
  validity, view definitions, function bodies or JSON Schema CHECKs, and filters never changed the result type.
- **Costly to type-check.** Every select string was parsed again by the type checker, character by character, and large
  schemas hit instantiation depth limits.

In v3 the answer comes from PostgREST itself. The planner (the code that turns a request into SQL) is compiled from upstream
PostgREST v16.8 to WebAssembly. Whatever PostgREST decides, the types say.

[Compared with v2](#compared-with-v2) sums up what this gains and costs: features, type-check performance and the day-to-day
workflow.

## Big picture

```mermaid
flowchart LR
  subgraph project["Your project"]
    code["src/**/*.ts<br/>supabase.from('posts').select('title, author(name)')"]
    tsconfig["tsconfig.json<br/>contentMappers options"]
  end

  subgraph db["Database schema"]
    snap["postgrest-schema.json<br/>(snapshot)"]
    live["or a live database<br/>(supabase-local / postgrest)"]
  end

  subgraph mapper["@supabase/postgrest-mapper"]
    scan["Scanner<br/>finds builder chains"]
    acquire["Schema acquisition<br/>dump + supplementary catalog"]
    plan["Planner host"]
    extra["Tracer (views, SQL functions)<br/>JSON Schema to TS"]
    print["Printers"]
  end

  wasm["@supabase/postgrest-planner<br/>PostgREST v16.8 planner (wasm)"]

  out["supabase.types.d.ts<br/>declare global { SupabaseSelects, ... }"]

  subgraph sdk["@supabase/postgrest-js (used through supabase-js)"]
    builder["Builders look up<br/>SupabaseSelects[key]"]
  end

  code --> scan
  tsconfig --> scan
  snap --> acquire
  live --> acquire
  scan -- "keys + requests" --> plan
  acquire --> plan
  plan <--> wasm
  acquire --> extra
  plan -- "result shapes" --> print
  extra --> print
  print --> out
  out --> builder
  code --> builder
```

Four packages take part:

| Package                       | Role                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `@supabase/postgrest-planner` | The PostgREST planner compiled to wasm, with a small JS API: `load` a schema, `plan` a request.                            |
| `@supabase/postgrest-mapper`  | Everything else: scanner, schema acquisition, tracer, printers, the `postgrest-mapper` CLI, the TS 7.1 content mapper.     |
| `@supabase/postgrest-js`      | The query builders. Their types read the generated globals; there is no select parser left.                                |
| `@supabase/supabase-js`       | `createClient()`, with no type argument needed (v2's `createClient<Database>()` still works). It forwards to postgrest-js. |

The mapper is a library first. The CLI and the content mapper are thin wrappers around the same functions
(`generate`, `check`, `watch`, `refresh`, `snapshot`, `init`), so other tools, such as the Supabase CLI, can call them
directly.

## A query, step by step

Take this query from the example project:

```ts
const { data } = await supabase
  .from('posts')
  .select('title, author:authors!author_id(name), editor:authors!editor_id(name)')
```

The schema has `posts.author_id` and `posts.editor_id`, both `NOT NULL`. The `author_id` foreign key is validated. The
`editor_id` foreign key is `NOT VALID`, so Postgres does not promise that the editor row exists.

### 1. The scanner finds the chain

The scanner parses every source file with [oxc-parser](https://oxc.rs), a fast JavaScript and TypeScript parser. It only
looks at syntax and never type-checks, which is why the client can have any name. It finds
`from('posts').select('…')` and builds a **key**:

```
r|public|posts|title, author:authors!author_id(name), editor:authors!editor_id(name)
│ │      │     └─ the select string, exactly as written
│ │      └─ the relation
│ └─ the schema (from .schema('…') or the defaultSchema option)
└─ the kind: r = read, w = mutation followed by .select(), f = rpc
```

### 2. The planner answers

The mapper turns the key into the request postgrest-js would send:

```
GET /posts?select=title,author:authors!author_id(name),editor:authors!editor_id(name)
Accept-Profile: public
```

The planner returns a **result shape**: every output field with its type and nullability, every embed with its
cardinality (one row or many) and join type. In this case the planner says `author` is a to-one embed that is never null (validated FK on a
`NOT NULL` column), while `editor` may be null (the FK is `NOT VALID`).

### 3. The printer writes an entry

```ts
// src/supabase.types.d.ts (generated, abridged)
declare global {
  interface SupabaseSelects {
    'r|public|posts|title, author:authors!author_id(name), editor:authors!editor_id(name)': {
      row: {
        title: string
        author: { name: string }
        editor: { name: string } | null
      }
      sources: { title: 'title' }
      embeds: {
        author: {
          path: ['author']
          rels: ['authors']
          outputs: [['author']]
          join: 'left'
          cardinality: 'one'
        }
        editor: {
          path: ['editor']
          rels: ['authors']
          outputs: [['editor']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
  }
}
```

- `row` is the result row.
- A column the project declares in `supabase.overrides.ts` (see [Overrides](#overrides)) is printed as the declared type.
- `sources` and `embeds` describe where each field comes from. Filters use them to adjust the row (see
  [Filters](#filters-change-nullability)). An embed's `rels` names the relation each segment of its `path` embeds, and
  is printed only where an alias hides one: a `referencedTable` may name an embed by either, and PostgREST takes the
  first embed of that level which answers to the name, so every embed that does is widened.

### 4. The builder looks it up

`from('posts')` records the kind, schema and relation in the builder's type state. `.select(q)` adds the select string.
The result type is then a plain indexed access:

```mermaid
flowchart LR
  a["from('posts')"] --> b["state: kind r,<br/>schema public,<br/>relation posts"]
  b --> c[".select(q)"]
  c --> d["key = r|public|posts|q"]
  d --> e{"key in<br/>SupabaseSelects?"}
  e -- yes --> f["row type from the entry,<br/>then filters, .single(), count…"]
  e -- "no: unplanned" --> g{"SupabasePgrstStatus<br/>unplanned"}
  g -- loose --> h["columns read from the<br/>relation's Row"]
  g -- error --> i["type error:<br/>run postgrest-mapper"]
```

What the editor shows on hover:

```ts
const data:
  | {
      title: string
      author: { name: string }
      editor: { name: string } | null
    }[]
  | null
```

There is no recursion over the string and no parsing, so the cost does not grow with the length of the select.

## The generated globals

Everything the builders need lives in global interfaces in one generated file. Global interfaces are why
`createClient()` needs no type argument.

| Global                | Content                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SupabaseDatabase`    | Per schema: `Tables` / `Views` (`Row`, `Insert`, `Update`), `Functions`, `Enums`. Used for `select('*')`, write payloads and plain-column filters. Carries a type-only brand.      |
| `SupabaseSelects`     | One entry per select key the project uses: reads, mutations with `.select()`, and rpc calls.                                                                                       |
| `SupabaseOperands`    | Filter targets that are not plain columns of the row: embedded columns (`author.name`), JSON paths, embeds tested with `is null`. Keyed by the select key followed by the operand. |
| `SupabasePgrstStatus` | `state`, the `unplanned` policy (`'loose'` or `'error'`) and feature flags.                                                                                                        |

A bare `select('*')` has no entry: the builder takes the `Row` from `SupabaseDatabase`. A `Row` leaves out the relation's
computed fields, as PostgREST's `*` does.

The brand on `SupabaseDatabase` is a private `unique symbol` property, declared in the generated module. The builders look
up planned entries only for a client whose `Database` carries it, which is what `createClient()` without a type argument
gets. A client typed with another `Database` (one written by hand, or types from an older `supabase gen types`) never
matches the planned entries by accident, even when its relations share names with planned ones: it reads types derived
from that `Database` (see [When there is no plan](#when-there-is-no-plan)), and the strict policy does not apply to it. A
client with no `Database` at all (`PostgrestClient<any>`) is unchanged.

## Two ways to deliver the declarations

Both use the same options, read from the `contentMappers` entry in `tsconfig.json`:

```jsonc
{
  "include": ["src"],
  "contentMappers": [
    {
      "package": "@supabase/postgrest-mapper",
      "extensions": [".pgrst-index"],
      "options": {
        "postgrest": "16.8",
        "defaultSchema": "public",
        "schema": { "source": "snapshot", "path": "postgrest-schema.json" },
      },
    },
  ],
}
```

`postgrest-mapper init` sets up a project in one command. Install the package first, because the scripts it adds call its
binary:

```bash
pnpm add -D @supabase/postgrest-mapper
pnpm exec postgrest-mapper init
```

`init` writes this entry, saves a schema snapshot from the running local stack, and picks one producer of the declarations
from the TypeScript the project resolves: the content mapper on 7.1 and later, otherwise a generated file, which it writes
once. Only in content mapper mode does it create the `src/supabase.pgrst-index` stub and add it to `include`; running
`init` again after an upgrade to 7.1 adds it then. It also adds `postgrest:watch`, `postgrest:check` and
`postgrest:snapshot` package scripts (only `postgrest:snapshot` for the content mapper). When the project depends on
`@supabase/supabase-js`, the entry gets the option `"importFrom": "@supabase/supabase-js"`: the module the generated
declarations import `Json` and `JsonIn` from, `@supabase/postgrest-js` by default. A step that cannot run, for example
because the stack is down, is reported as skipped, and `init` says `already set up` only when nothing changed and no step
was skipped.

`init` has no switch between the two producers: it follows the TypeScript version. On 7.1 the generated file stays
available, for CI or an editor that cannot enable external code. TypeScript 7.1 refuses a tsconfig with a `contentMappers`
entry unless external code is enabled (TS18068), so the entry moves to a tsconfig that only the mapper reads, for example a
`tsconfig.pgrst.json` that extends `tsconfig.json` and holds only the `contentMappers` entry. Delete the `.pgrst-index` stub
and its `include` (or `files`) entry, run `postgrest-mapper generate --project tsconfig.pgrst.json --out src/supabase.types.d.ts`
and include that file (path A below). Exactly one of the two producers must be in the project, because both declare the same
globals and TypeScript reports TS2717.

From then on `tsconfig.pgrst.json` is the project the mapper reads: every command of path A (`generate`, with `--watch` or
`--check`, and `refresh`) and every package script that runs one takes `--project tsconfig.pgrst.json`, because
`tsconfig.json` no longer has a `contentMappers` entry (`no-mapper-entry`). The `unplanned` option and the rest of the entry's
`options` are edited there too: putting the entry back in `tsconfig.json` brings back TS18068.

### A. Generated file (TypeScript 5.1 and later, Deno)

This is the path that works today in every editor.

```bash
postgrest-mapper generate --project tsconfig.json --out src/supabase.types.d.ts           # once
postgrest-mapper generate --project tsconfig.json --out src/supabase.types.d.ts --watch   # on every save
postgrest-mapper generate --project tsconfig.json --out src/supabase.types.d.ts --check   # CI: fail if stale
postgrest-mapper refresh --project tsconfig.json --out src/supabase.types.d.ts            # clear the cache, regenerate
```

```mermaid
sequenceDiagram
  actor Dev as Developer
  participant Editor as Editor (tsserver)
  participant Watch as postgrest-mapper --watch
  participant Planner as Planner (wasm worker)

  Dev->>Editor: types .select('title, excerpt') and saves
  Editor-->>Dev: hover: the table Row (key not generated yet)
  Watch->>Watch: file changed: scan, derive keys
  Watch->>Watch: cache lookup (node_modules/.cache/postgrest-mapper)
  Watch->>Planner: plan the new keys only
  Planner-->>Watch: result shapes
  Watch->>Editor: rewrites src/supabase.types.d.ts
  Editor-->>Dev: hover: { title: string, excerpt: string | null }[]
```

Plans are cached per schema, so a regeneration only plans keys it has not seen (see
[Caching](#caching-offline-use-and-freshness)).

### B. TypeScript 7.1 content mapper (no generated file)

TypeScript 7.1 (typescript-go) can run a **content mapper**: a process that supplies the contents of files with a given
extension. The mapper package registers itself for `.pgrst-index`. When the compiler opens the stub
`src/supabase.pgrst-index`, it asks the mapper for its contents, and the mapper answers with the same declarations,
in memory.

```mermaid
sequenceDiagram
  participant TSC as tsc 7.1 / LSP
  participant CM as postgrest-mapper content mapper
  participant Planner as Planner (wasm worker)

  TSC->>CM: initialize, openProject(tsconfig, options)
  CM->>CM: scan files, acquire schema
  CM->>Planner: plan keys missing from the cache
  Planner-->>CM: result shapes
  CM-->>TSC: declarations text + files to watch
  TSC->>CM: transform(src/supabase.pgrst-index)
  CM-->>TSC: the declarations, as a virtual module
  Note over TSC,CM: a watched file changes: openProject again
```

This runs external code, so the compiler requires opt-in: `tsc --runExternalCode`, or
`initializationOptions.runExternalCode` for the language server. The command line and the 7.1 language server work in the
example project. Editor extension support is still being verified, so path A is the default for now.

#### Why an index file?

A content mapper can only supply the contents of a file that is already in the program. The compiler finds files
through `include`, and asks the mapper for the TypeScript of each file whose extension is registered. It has no hook for
adding a module out of nothing. Our declarations do not belong to any one source file: they are globals built from every
query in the project. So the project needs one placeholder file whose only job is to be included with the registered
extension. Its content is ignored.

- **Its own extension**, so that only this file triggers the mapper. TypeScript 5.x and Deno (path A) skip it because
  `.pgrst-index` is not a TypeScript extension. The CLI reads only the options of the `contentMappers` entry.
- **One per project**, because the globals must be declared exactly once. Any other `.pgrst-index` file gets diagnostic
  2001 and an empty module.
- **Where errors show up**: the compiler reports problems in the generated declarations at the top of this file.

## Where the schema comes from

The planner needs the same inputs PostgREST loads at startup, plus facts PostgREST's schema dump does not keep. The
`schema` option says where to read them:

| `schema.source`  | What runs                                                                                                                             | Needs                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `snapshot`       | Reads a committed `postgrest-schema.json`.                                                                                            | Nothing: no Docker, no database, no network. |
| `supabase-local` | `supabase status` finds the local stack. `docker exec` runs `postgrest --dump-schema` and `--dump-config` in its PostgREST container. | `supabase start` running, Docker.            |
| `postgrest`      | `docker run` of the pinned `supabase/postgrest:v16.8` image with `--dump-schema` against the database URL in `schema.dbUrlEnv`.       | Docker, a reachable database.                |

Each acquisition has three parts:

1. **The PostgREST schema dump and config**: exactly what PostgREST itself uses to plan. The config is stored without
   `db-uri`.
2. **The supplementary catalog**: read-only SQL for what the dump lacks. That includes column order, foreign key validity
   (`convalidated`), function return and `OUT` types, view definitions, SQL function bodies, JSON Schema CHECK constraints,
   enums, casts, and aggregate overloads. It runs in a `READ ONLY` transaction that is rolled back.
3. **Versions**: the PostgREST release and the Postgres version. The mapper refuses a schema from another PostgREST
   `major.minor` line than the planner's (diagnostic 2006), because the planner's answers would not describe that server.
   A different patch release is only a warning. The message says where the release was read: the local stack's PostgREST
   release (the server's own), the PostgREST image the schema was dumped with (database-URL mode: that is the tool that
   dumped the schema, not a check of the server you deploy), or the snapshot's recorded release.

**Warnings and scan failures.** Problems that do not stop the module are warnings: the CLI prints them
as `warning: …`, and the content mapper logs them on stderr. The release mismatches above and
`unresolved select at <file>:<line>` (see [When there is no plan](#when-there-is-no-plan)) are warnings. Diagnostic 2004
means the scan was incomplete: a source file could not be read or has a syntax error, or a directory could not be listed.
The CLI then writes nothing, and the content mapper keeps serving the last complete text of the project, so a half-typed
file does not wipe the declarations.

```mermaid
flowchart LR
  live["supabase-local / postgrest<br/>(Docker + database)"] -- "postgrest-mapper snapshot" --> snap["postgrest-schema.json<br/>(commit it)"]
  live -- "or read directly" --> gen["generate / watch /<br/>content mapper"]
  snap --> gen
  gen --> cache[("node_modules/.cache/<br/>postgrest-mapper")]
  gen --> out["declarations"]
```

### Caching, offline use and freshness

**Offline.** `postgrest-mapper snapshot` reads a live source once and writes everything above into one JSON file. With
`schema.source: "snapshot"`, generating needs no Docker, no database and no network: the planner and the tracer are wasm
inside the npm packages. This is the recommended setup for CI and for teammates who only change queries. The example
project works this way.

**What is cached.**

- **Plans.** Each result shape is cached on disk in `node_modules/.cache/postgrest-mapper/`, in one file per schema. The
  file name comes from a hash of the whole acquired schema. An entry is reused only when the schema hash, the planner
  build and the generator version all match. The planner build is the wasm (its size and modification time) together
  with the content of the JavaScript that wraps it: a rebuilt wrapper around the same wasm is another build. Change the schema and every key is planned again. Add a query and only
  that key is planned.
- **The schema itself is not cached on disk.** Every run reads it first, even when every plan is in the cache. With a
  snapshot that is a file read. With a live source, Docker and the database must be up. A long-running process (`--watch`,
  the content mapper) reads a live schema once and keeps it in memory. It also keeps the planner loaded with that schema,
  so a regeneration only plans the new keys.
- `postgrest-mapper refresh` clears the cache and reads the schema again. It is rarely needed: use it to force a reload,
  when polling is turned off, or in a one-shot run.

**When the database changes.** With a live source, `--watch` and the content mapper check the database for schema
changes every 2 seconds (`pollIntervalMs` on the source, `0` or `false` to turn it off). The check is one read-only
query over a connection they keep open. It hashes the catalog rows PostgREST's schema cache is built from, so `CREATE`,
`ALTER`, `DROP` and `GRANT` change the hash while `ANALYZE`, `VACUUM`, `TRUNCATE` and `REFRESH MATERIALIZED VIEW` don't.
The baseline hash is taken just before the schema is read, so a migration that lands during the read is still seen. If
that baseline can't be taken, the first check that succeeds counts as a change. No check runs while a regeneration is in
progress. When the hash moves, the poller writes it to a stamp file in the cache directory. The watcher sees the stamp
change and reads the schema again, and so does the content mapper, which asks `tsc` to watch the same stamp. A migration
therefore regenerates the types within a couple of seconds, with no command to run. The hash covers the whole database,
so DDL in a schema PostgREST doesn't expose also triggers a regeneration, which re-reads the schema but leaves the
output unchanged. A failed check keeps the last state, warns once and is retried at the next interval. One-shot commands
(`generate`, `--check`, `snapshot`, `refresh`) never poll.

With a snapshot, nothing polls: run `postgrest-mapper snapshot` again after a migration and commit the file. The watcher
sees the new file and regenerates.

## What the mapper adds on top of the planner

The planner decides structure: which embeds exist, their cardinality and join type, field names, spreads, aggregates and
casts. The mapper adds facts the planner does not track.

**View and SQL function tracer.** Postgres reports every view column and every function result column as nullable. The
tracer reads view definitions and `LANGUAGE sql` function bodies and follows each column back to its table:

```sql
create view post_summaries as
  select p.title, a.name as author_name, e.name as editor_name
  from posts p
  join authors a on a.id = p.author_id       -- inner join: keeps NOT NULL
  left join authors e on e.id = p.editor_id; -- left join: nullable
```

```ts
// the rows of select('title, author_name, editor_name') on the view
type Rows = {
  title: string
  author_name: string
  editor_name: string | null
}[]
```

A function body it cannot trace keeps every column nullable, which is what Postgres promises.

The tracer proves a column non-null only where the database promises it, so some queries lose a proof on purpose:

- **Writable views.** A `WHERE` or inner-join `ON` that rejects NULLs makes a view column non-null for the rows the view
  returns, but not for the row an `insert` or `update` through the view writes back with `.select()`: nothing checks that
  row against the view's `WHERE`. A view that takes `INSERT` or `UPDATE` (automatically, or through an `INSTEAD OF`
  trigger or an `INSTEAD` rule) and does not enforce its own predicates (a layer with a `WHERE` and no `CHECK OPTION`
  above it) keeps those columns nullable, and so does a view whose
  write an `INSTEAD OF` trigger or an `INSTEAD` rule takes even with a `CHECK OPTION`: the option guards only the
  automatic write path. An `INSTEAD` rule on a relation below the view reaches the same result: Postgres then ignores
  the check option of every view above it, so a `CHECK OPTION` view over such a relation keeps nothing either (an
  `INSTEAD OF` trigger below does not, the outer option still runs). A layer a rule or trigger takes leaves every
  relation its definition reads unenforced too (through views, in any shape: subquery, join, `WITH`, set operation). An
  automatically updatable layer with no predicate filters nothing, so it never costs the write its proofs. With a
  `CHECK OPTION` and no trigger or rule, for a
  view that takes no write, and for a function body, the proof stays, as far as the option reaches: a `LOCAL` option
  enforces its own view's predicates only, a `CASCADED` option those of every view below it that the write is rewritten
  through, but nothing at or below an `INSTEAD OF` trigger layer; an `INSTEAD` rule drops the options above it as well.
  A `DELETE`, an `INSERT` or an `UPDATE` an `INSTEAD` rule takes (on the relation or below a view) answers with the row the rule's `RETURNING` returns, so its columns are nullable as an `INSTEAD OF` trigger's are, and nothing the stored row proves (a `NOT NULL`, a key's embed, a JSON Schema `CHECK`, a cast of a column) is claimed of it. A `DELETE` through automatically updatable layers returns the
  stored rows the read type describes. An upsert whose `INSERT` and `UPDATE` are answered differently returns either row.
- **Grouping sets.** A SELECT whose SQL, as the tracer reads it, has grouping-set syntax (`GROUPING SETS`, `ROLLUP` or `CUBE`) is an opaque boundary. A view's definition is read as `pg_get_viewdef` deparses it, which writes a single nonempty grouping set as a plain `GROUP BY` (`GROUP BY GROUPING SETS ((a))` is `GROUP BY a`), and expands `ROLLUP` and `CUBE` and drops duplicate sets first for `GROUP BY DISTINCT`, so a view whose grouping sets come out as one nonempty set has no grouping-set syntax and keeps its proofs (`GROUP BY DISTINCT a, ROLLUP (a)`, whose one remaining set is `(a)`, is `GROUP BY DISTINCT a`); `ROLLUP` or `CUBE` without `DISTINCT` and several sets keep their syntax (`GROUPING SETS ((a), (a))` stays), and a function body is read as written. Every column of its output is nullable (reason `output of a SELECT with GROUPING SETS, ROLLUP or CUBE`), whatever its expression, with no proof, no provenance and no join recovery, so a declaration that removes the NULL is accepted (a known miss when the column really can be NULL). A plain `GROUP BY` keeps its proofs. A predicate outside the boundary still proves the column it tests. A cast converts to the type its target names (`s.status::public.user_status` is a user type): a bare type name in a function body resolves along the function's search path as PostgreSQL resolves it (`pg_catalog` first when the path does not name it): a name `pg_catalog` defines is the `pg_catalog` type unless a schema searched before `pg_catalog` defines it (the names `pg_catalog` defines, array types included, are read from the database's `pg_type`; a `pg_catalog` type the tracer does not read leaves the cast's target type unknown), any other name is the type of the first schema that lists it, and a schema the catalog does not list entirely that may define the name leaves the cast's target type unknown. Exact types follow PostgreSQL's common-type rules: a `VALUES` column, a `COALESCE` or a `CASE` has a domain type only when every input has that domain (a domain meeting an untyped literal is its base type), untyped literals alone are `text`, `text`, `varchar` and `bpchar` mixed resolve to the first of them (a `CASE` reads its `ELSE` first), as PostgreSQL keeps the first candidate when both convert implicitly, and the modifier is kept only when every input agrees; `array_agg` has the array type of its exact input, a domain included (`array_agg(d)` is `d[]`, as PostgreSQL resolves `anynonarray`); `string_agg` resolves its overload over all its arguments, a domain read as its base type, and only a `pg_catalog` type belongs to its `text` or `bytea` family (a user type named `bytea` does not); an array type is the same whatever it is spelled (`bigint[]`, `bigint[][]` and `_int8` are one; the array type of a user type the catalog links to its element, `_tag`, is `tag[]`; a qualified `_name` the catalog neither links to an element nor lists leaves the type unknown). A NULL constant, a function call and a user cast function are not traced: they prove nothing. Every conversion (a cast, the common type of a set operation, `VALUES`, `COALESCE` or `CASE`, a `USING` column, the declared type of an output) keeps what says which value it is (stored column, view: `source`, `via`) only for the same exact type (a target with no modifier changes nothing; a cast drops it too). It keeps `nullable: false` and the outer joins that recover a value, which cross together, when the conversion cannot change NULL-ness: the same type, or two known types where no cast function of a user can be the conversion (a cast between two `pg_catalog` types never is one). Otherwise the value is read as converted: it has no recovery fact, and it is nullable where a cast function of a user may perform the conversion (a type the tracer cannot read stands for any type there). Every site that reads an operand through an implicit conversion reads it converted: an aggregate argument, a `USING` merge, a set operation, `VALUES`, `COALESCE`, `CASE` (also in the raw body of a function, which keeps the implicit conversion that a view's deparsed definition shows) and an output. When the target type is unknown, a non-null proof survives only where no cast function of a user can apply to the operand's type. An outer join's NULL and the facts that recover it travel together through a transparent cast and through a CTE or subquery column, whatever the projection syntax, as read in the query that owns the join: a reference from a `LATERAL` subquery to a column of an enclosing query's outer join keeps neither the NULL the join made nor its recovery, which can miss a refusal but never refuses a valid declaration. Every outer join makes its own NULL whatever facts of an earlier join survive (an `EXCEPT` removes the first's). Some conversions keep less: an outer join's NULL crosses a cast only together with the joins that recover it and only when the cast never makes a NULL of a value (a cast that may, such as `timestamptz` to `time`, keeps neither of an outer join's, so a join that matched proves nothing about its value); a cast and the declared type of an output keep a non-null value non-null only between built-in types whose cast never returns NULL for one; an inner `USING` column of two types is non-null only when both sides are non-null after their conversion, since PostgreSQL may return either operand (below). The common type is the one shared exact type, the wider built-in numeric, or the first of `text`/`varchar`/`bpchar`; anything else is unknown (so a domain array meeting its base array has no known common type, a known miss). An array whose elements are converted keeps a NULL array NULL. A parameter has the type the catalog declares. A literal a SELECT settles to `text` is `text` for a later `UNION`. `integer[]` and `bigint[]` widen like their elements. Limits: a cast whose target type the tracer does not resolve exactly (a modifier that is not one or two whole numbers, or a bare name that a schema the catalog does not list entirely may define: `a.id::int8` under `search_path cast_c, pg_catalog`) has an unknown exact type, so a conversion from or to it keeps no recovery fact. A set operation keeps its resolved common type (an untyped literal meeting a user type takes that type) for the next set operation. A `USING` or `NATURAL` merged column whose two sides differ in type is a converted value: an inner merge is non-null only when both sides are non-null after their conversion to the merged type (a known miss when only one side is proven), a `LEFT` or `RIGHT` merge is nullable when its kept side is, it carries no recovery fact, is nullable where a cast function of a user may convert the side it reads, and has an identity of its own, so a predicate on it proves only the merged value itself, never a sibling column.
- **Shadowed names in function bodies.** A function body is resolved along the function's search path, where an operator
  such as `public.=(varchar, varchar)` or an aggregate such as `public.array_agg(int)` wins over the builtin one and may
  return NULL. A schema of the path that holds an operator of the name used, or an aggregate named like one the tracer
  proves, takes those proofs away in that body (the name decides, not the argument types). An operator of a user is a
  function, so it may also return a set. Views are not affected: their text qualifies every name outside `pg_catalog`.
  One assumption stays: the path is the one the request sets (the request's schema, then `db-extra-search-path`). An
  `ALTER ROLE <api role> SET search_path` applies after it, and for a body with no `SET search_path` of its own it can put
  a schema first whose operator or aggregate wins over the builtin one. The tracer does not model that: withholding every
  comparison proof for the chance of a shadowing operator would remove them almost everywhere, since the `extensions`
  schema of a Supabase database defines `=`.
- **Boolean operators.** `AND`, `OR` and `NOT` prove non-null only over operands that are built-in booleans: another type
  reaches them through a cast that may return NULL.
- **Function results and rows.** A function body is traced as a query, and each column is read through the conversion to
  the declared type of its output (the rules above). A scalar function's result is proven non-null only when the query
  also returns a row for any data, since a function that returns no row yields NULL. One rule decides it for the
  function's query, a `VALUES` and a scalar subquery that selects only an `EXISTS` alike: a `SELECT` with no `FROM` and
  no `WHERE`, an ungrouped aggregate query over a `FROM` (no `GROUP BY`, `HAVING`, `LIMIT` or `OFFSET`), or a `VALUES`
  without `LIMIT` or `OFFSET`. A set operation, a `GROUP BY`, `HAVING`, `LIMIT` or `OFFSET` give no such guarantee, and
  neither does a function call that is no builtin aggregate, an operator that is no `pg_catalog` one (`OPERATOR(s.##)`, or an
  unqualified name, `LIKE` and `ILIKE` included, that a schema of the function's search path defines or where that path
  cannot be named), or a name in functional notation that may call a function (`rel.f` where `f` is no column of the query
  or of an enclosing one, and `(expr).f`), in the select list, `ORDER BY`, `DISTINCT ON` or a window: it may be
  set-returning, and an empty set returns no row. PostgreSQL refuses a set inside `CASE`, `COALESCE`, `IN`, `BETWEEN`,
  `ANY`, `ALL`, `IS DISTINCT FROM` and `NULLIF`, so an operator or a name in functional notation spelled there is no such
  call (a function call still is). A function that returns a named row type, a domain over one
  included, answers the attributes of that type as its columns whatever its single `OUT` column or the function itself
  is called (`f(OUT u users)` answers the columns of `users`, not a `u` key). A named row type the catalog does not list gives no trace, and no scalar trace stands in for it. Its body is read attribute by attribute
  when it selects one expression per attribute; a single expression for a domain over a row type, for a row type of
  several attributes, or for a function of two or more declared columns (`OUT`, `RETURNS TABLE`: PostgreSQL accepts it
  only as a composite or a `record`), is one whole datum: it proves no attribute and gives none a provenance. A NULL of the whole datum is the NULL of
  every attribute, and a declaration that removes it is refused only for a constant `NULL::schema.composite` of a
  relation's row type that the mapper's refusal certifier reads (the same constant the function returns). Any other NULL
  of a whole datum (a `CASE`, an outer join or a `VALUES` list that makes it in some rows, a `WHERE`, `LIMIT` or `OFFSET`
  that may leave it out, a function call) is not told, a conservative omission. A single expression in its body is first converted to the whole row type, so a cast function of a user to that type makes every attribute nullable. An aggregate that skips
  NULL inputs, an inner `USING` merge of two types and a `CASE` or `COALESCE` in a raw body read their operands after the
  implicit conversion PostgreSQL applies; an operand that a cast function of a user may convert proves nothing.

**To-one embeds off a view.** The planner treats every to-one embed hanging from a view as nullable (reason
`view-origin`), because the catalog does not say a view's column is `NOT NULL`. When only the view blocks the proof (a
plain view embedding a table, with no filter on the embed and no `!inner` child), the planner reports
`view-origin-traceable` instead and the mapper finishes the proof with the trace: the embed is non-null when the
relationship has a single key column that is a `NOT NULL` pass-through of a base table column and that table's foreign
key (the view inherits it by name) is validated.

```sql
create view project_list as select id, org_id from private.projects; -- org_id NOT NULL, validated FK to orgs
```

```ts
// select('id, org:orgs(slug)') on the view: non-null, the same as on private.projects
type Rows = { id: number; org: { slug: string } }[]
```

It stays nullable when the key column comes from the nullable side of a `LEFT JOIN`, the foreign key is `NOT VALID` or
composite with a nullable column, the key does not compare its columns by the equality of their exact types (it is
checked by `pg_constraint.conpfeqop`: `varchar`, a domain, `citext` and a `text` column indexed with `bpchar_ops` do not
qualify, since the join PostgREST writes is not the key's equality there), the view is a materialized view (its stored rows are not traced), or the embed targets
a view. A write that embeds from a view keeps the `write` reason.

Two limits of that proof hold on purpose:

- **Composite keys.** A view can combine the columns of one key from different rows of its base table (a self join that
  pairs `l.a` with `r.b`), so a composite foreign key never proves the embed off a view, even when every column is
  `NOT NULL` and the table's key is validated. A single-column key cannot be combined that way.
- **Inheritance.** A foreign key is not inherited by the children of an ordinary (`INHERITS`) parent, and a scan of the
  parent returns the children's rows too. The embed is nullable (planner reason `inherited-source`) when the table that
  owns the key has such children, and likewise when the traced base table of a view has some. Declarative partitions are
  not affected: the parent's key is enforced on them. The mapper reads the set from the catalog (`inheritanceParents`
  and `referencedInheritanceParents` in the supplementary data).

**JSON Schema CHECKs.** A validated `CHECK (jsonb_matches_schema('{…}', metadata))` (pg_jsonschema) becomes the column's
TypeScript type. JSON paths into it are typed too:

```ts
.select('title, metadata, seo_title:metadata->seo->>title, tags:metadata->tags')
// metadata:  { tags: string[]; featured?: boolean; theme?: 'light' | 'dark'; seo?: {…} } | null
// seo_title: string | null
// tags:      string[] | null
```

## Filters change nullability

Filters do not change the planned entry, but they can change what the response may contain. The builder applies those
changes to the row type, using `embeds` and `SupabaseOperands`.

```ts
// author is non-null in a plain select (validated FK)
supabase.from('posts').select('title, author:authors!author_id(name)')
// → { title: string; author: { name: string } }[]

// a filter on a left-joined embed can null it out: PostgREST keeps the post, with author: null
supabase
  .from('posts')
  .select('title, author:authors!author_id(name)')
  .eq('author.name', 'Ada Lovelace')
// → { title: string; author: { name: string } | null }[]

// testing the embed itself narrows it back
supabase.from('posts').select('title, editor:authors!editor_id(name)').not('editor', 'is', null)
// → { title: string; editor: { name: string } }[]
```

Filter values are checked against the column type:

```ts
supabase.from('posts').select('title').eq('status', 'published') // ok: an enum label
supabase.from('posts').select('title').eq('status', 'announced') // error: not a post_status
supabase.from('posts').select('title').eq('views', 'many') // error: views is an integer
```

### What the types assume about visibility

The planner types embeds, spreads and traced rpc results as if the caller can see every row they reference. PostgREST
joins an embed with `LEFT JOIN LATERAL`, so a row that row-level security hides makes a to-one embed `null` at runtime,
even when the foreign key column is `NOT NULL` and the type says the embed is non-null. `!inner` changes which parents
are returned (a parent whose embed is hidden is dropped), and `.cast<T>()` asserts a type without checking it. v2 behaves
the same way. If a policy can hide the target of a foreign key from the caller, treat that embed as possibly `null`.

### Filters on embeds and in `or()`

A filter on an embed name takes only a test for null: `.is('editor', null)`, `.not('editor', 'is', null)`, or an `or()`
condition with the `is` operator and `null`. Any other filter on the embed itself is a type error, because the embed has no
value to compare. The columns inside it (`editor.name`) are ordinary columns. The printed operand of an embed tested this
way carries `kind: 'embed'`.

The list form of `or()` checks its values by type and at runtime. `in` requires an array and `is` requires `true`, `false`
or `null`. Anything else is a type error, and a value that gets past the types (through `any`) throws a `TypeError` before
the request is sent.

## RPC

An rpc entry has one `calls` element per set of argument keys and HTTP method the project actually uses. The builder
picks the call by the **keys** of the argument object, just like PostgREST picks an overload:

```ts
// find_posts(term text) returns setof posts
// find_posts(author_id bigint, status post_status) returns table(id, title, views)
await supabase.rpc('find_posts', { term: 'compiler' }) // posts rows
await supabase.rpc('find_posts', { author_id: 1, status: 'published' }) // { id, title, views } rows
await supabase.rpc('find_posts', { author_id: 'one' }) // error: bigint expected
```

A function returning rows accepts `.select()`, embeds and filters, like a table. With `{ get: true }`, arguments travel in
the query string. An argument the query string cannot carry, such as an object for a `jsonb` parameter, is a type error
that names the key. At runtime the same call returns the error `PGRSTJS01` instead of sending the request.

For a client typed with a `Database` the planner did not describe, the call is read from that `Database`'s `Functions`.
Generated function metadata carries `SetofOptions` (regenerate types made before it was added): `Returns` alone cannot say
whether an array is a set of values or the one value of a function that returns an array. `isSetofReturn: false` is one
value, so an array is that value. A set is an array with an element per row, and its `to` names the table of a set of its
rows and is `''` for every other set. The generated `SetofOptions` also says what the result is, from the routine's
descriptor and not from the type of its elements: `isScalar: true` is a set of scalars (a primitive, an array, a `Json`
value, a record) or, with `isSetofReturn: false`, one scalar (a function that returns `jsonb`, a primitive or an array),
and `isScalar: false` a set of rows. A declaration of the function's result can give a set of `jsonb` an object type, which
would read as a row, and a function that returns one `jsonb` document an array or an object type, which would read as rows
or as a row to project; PostgREST still answers a set's one row as `{ pgrst_scalar: value }` and one scalar as the value
itself (`null` when a limit removes it), so the marker decides, and the element type decides only for a Database without
it (`supabase gen types`, or a generator that predates it). One scalar has `SetofOptions` only in the generated form: a
function that returns one row (a composite type, `OUT` columns) or nothing has none, while a set of rows has it even
when its type names no table (`RETURNS TABLE`: `isSetofReturn: true`, `isScalar: false`, `to: ''`). An object
(`RETURNS TABLE`, a composite type) is a row, which `.single()` answers as the plain object. A primitive or an array is a
scalar: PostgREST unwraps the `pgrst_scalar` column of the singular response for a function that returns one scalar
only, so the one row of a set of scalars is `{ pgrst_scalar: value }`, which is the data of `.single()`, while `.maybeSingle()` takes the element of the
list. Without `isScalar`, an element that could be either (`Json`, a record, `unknown`) stays rows: `.single()` is the element
type, which holds the wrapped object without naming the wrapper. A select that names columns of a call known to answer a scalar (one
value, one array, a set of scalars) has no column to resolve against and can change the value and its name
(`pgrst_scalar:pgrst_scalar->>0` of `[1]` answers the text `"1"`), so its data is `unknown`. Without `SetofOptions` an
array `Returns` is read as a set of rows, as in v2: a set of scalars is then typed as rows, an ambiguity regenerating the
types removes. A function that returns `void` has `null` as its data. `rpc('fn')` and `rpc('fn', {})` are a type error when every overload
of the function requires arguments, since PostgREST would pick an overload that takes none.

## Writes

`Insert` requires exactly the columns that are `NOT NULL` with no default. It leaves out identity and generated
columns. `Update` makes every column optional. A `.select()` after a write that neither an `INSTEAD OF` trigger nor an `INSTEAD` rule takes is planned like a read, under a `w|`
key (its fields are what `RETURNING` gives, and the filters of the write never narrow it):

```ts
const { data } = await supabase
  .from('posts')
  .insert({ author_id: 1, editor_id: 2, title: 'Hello', slug: 'hello' })
  .select('id, title, status')
  .single()
// data: { id: number; title: string; status: 'draft' | 'published' | 'archived' } | null
```

A to-one embed in that response is proven like a read's: a `NOT NULL` column with a validated foreign key is non-null.
When an `INSTEAD OF` trigger or an unconditional `INSTEAD` rule takes the statement, the key is `t|` and the fields are the
row the interception returns: each column's own type, and `null`, except a value an outer `CHECK OPTION` proves. At the root of a response an `INSTEAD OF` trigger or an
`INSTEAD` rule answers, neither the foreign-key proof nor a declaration applies: the key is the interception's, so such
a to-one embed stays nullable. An `!inner` embed at the root keeps its type: the inner join drops a response row without a
match. A view whose only `INSTEAD` rule for a statement is conditional refuses that statement (PostgreSQL needs an
unconditional rule or an `INSTEAD OF` trigger), so the types offer no `Insert` or `Update` for it, and the triggers and rules of the views below it are not consulted for that statement. A view above such a view is not covered: it still gets the statement from PostgreSQL's `pg_relation_is_updatable`, which does not look at conditional rules, and the statement fails at the database (a known limit). `delete()` has no type-level gate: the statement stays callable and PostgreSQL refuses it at run time.
PostgREST reads the embeds of a write from the physical tables under the snapshot of the write statement, which cannot see the
rows the statement writes. An embed of the written relation itself (a self-referential key, or a row the same statement
inserts) stays nullable (planner reason `write`). So does a to-one embed above an `!inner` descendant that can miss the
written row, through consecutive `!inner` joins: the inner join drops the row of every embed above the chain, and the
descendant keeps its own reason (`inner-join`, `array`). A descendant can miss it when it reads the written relation,
when it is a computed relationship (its function can read any table, whatever relation it returns; only a function that
returns one composite yields a row whatever it reads, and then only as a leaf: the composite is all NULL when the
function cannot see what the statement writes, so a computed embed that is not one, or one with an `!inner` child, is
`write` itself), when it scans a table that has children by ordinary inheritance (a scan returns the rows of its
children, and the statement may write one), or when it is a many-to-many embed whose junction table is the written one.
A mutation directed at a table that has such children hides every embed (an update through the parent changes the key a
child row joins by, which the physical scan of another relation still reads under the old one). These are conservative: an
update can still find the old row of a relation it changes, and the embed stays nullable where it might be present. The
same holds when the embed target or the written relation is a view, since the schema cache does not say which tables a
view reads. A view that sits below an embed of the write is read like
on a read, and its embeds are traced the same way. A filter or a `referencedTable` option on the embed widens it, as on a
read. `limit` and `range` widen conservatively: PostgREST v16.8 applies no range to a mutation (`addRanges` skips them),
but the type does not rely on that.

```ts
// with the `NOT NULL`, validated `posts.author_id` of the example above, and a self-referential `posts.parent_id`
const { data } = await supabase
  .from('posts')
  .insert({ author_id: 1, editor_id: 2, title: 'Hello', slug: 'hello' })
  .select('id, author:authors!author_id(name), parent:posts!parent_id(id)')
// data: { id: number; author: { name: string }; parent: { id: number } | null }[] | null
```

The proof assumes the referenced row exists before the statement. A row created by a trigger of the same statement, or a
`DEFERRABLE` foreign key that is not yet satisfied, is not covered: the embed can be `null` at runtime although it is typed
non-null (the same family of assumptions as a read that ignores row level security).

Concurrent upserts are outside the proof too. Under `READ COMMITTED`, `INSERT ... ON CONFLICT DO UPDATE` can update a row
that another transaction has just committed, together with the row its foreign key points to. The statement's snapshot
predates that commit, so the embed read from the physical tables does not see the referenced row and is `null` although
it is typed non-null. The type does not model transactions that commit while the statement runs.

`.single()`, `.maybeSingle()`, `{ count: 'exact', head: true }`, `.csv()` and `.throwOnError()` reshape the response
around the planned row as before. v2's explicit type argument on `insert`, `upsert` and `update`
(`.insert<Row>(values)`) is still accepted: the type must fit the table's `Insert` or `Update`, and the values are
checked against it. Naming the row type this way keeps a `count` option in the response type, as `number | null`, because
the options are no longer inferred from the call.

## When there is no plan

A chain is **unplanned** when the generated file has no entry for its key. That happens when:

- the select string is not a literal (`select(columns.join(','))`). No tool can know it before the program runs.
- the mapper cannot prove the select is a literal. It resolves only bindings in the same file, so a select passed through
  an imported constant is unresolved. The mapper warns `unresolved select at <file>:<line>` (the CLI prints it, the content
  mapper logs it on stderr) and the chain falls back.
- the code is new and `generate` has not run yet. `--watch` closes this gap within a moment of saving.

Unplanned chains follow the `unplanned` option:

- `'loose'` (default): the rows come from the relation's `Row` in the client's `Database` (the generated
  `SupabaseDatabase`, or a v2 `Database` passed as `createClient<Database>()`), according to the select:
  - `select()` or `select('*')`: the `Row`, minus the relation's computed fields.
  - only plain columns (`select('id, title')`): exactly those columns, with their types.
  - a mix (`select('id, mine:owner, tags(id)')`): the plain columns it names, plus an open record
    (`{ [k: string]: any }`) for everything else, because the select may alias or embed.
  - a select that is not a literal: `unknown`.

  An unplanned rpc gets the function's `Returns`. With no `Database` the rows are `Record<string, unknown>`. The code
  still compiles either way.

- `'error'`: an unplanned select literal is a type error, and the fallback is off. Use this in CI together with
  `generate --check`. It applies to clients whose `Database` is the generated one. A select that is not a literal is
  `unknown` in strict mode too, because it has no key that could be missing.

`*` leaves out computed fields because PostgREST does. A `Database` generated with a `ComputedFields` list per relation
says which they are. For a `Database` generated before that list existed, the fallback infers them from the functions that
take the relation's row and are named like a column of it, as v2 does.

A select the planner **rejects** (an unknown column, an ambiguous relationship) gets an `{ error }` entry. The builder
shows the PostgREST error message, for example `PGRST200: Could not find a relationship …`, as a type error at the call.

## Overrides

**`supabase.overrides.ts`** states what the database cannot prove, such as the shape of a plain `jsonb` column or an
array that may hold nulls, in a file the mapper validates against the schema. Each declaration has a reason, applies
everywhere the column appears (selects, filters and write payloads, per dimension) and keeps the column's own nullability
unless it declares otherwise. A declared value that does not fit the type the database gives the column is a type error
of the program that includes the generated `supabase.overrides.check.ts`.

```ts
// src/supabase.overrides.ts
export type Overrides = {
  columns: {
    'public.authors.socials': {
      read: { value: { github?: string; mastodon?: string } }
      reason: 'the profile form writes these two keys'
    }
  }
}
// select('name, socials') → { name: string; socials: { github?: string; mastodon?: string } | null }[]
```

**`.cast<T>()`** replaces the row type of one call and keeps the response shape (array, single row, count). v2's
`.returns<T>()` and `.overrideTypes<T>()` still work with their v2 meaning, applied on top of the planned result, and
are deprecated in favour of `.cast<T>()` and `supabase.overrides.ts`. So is v2's type argument on `.single<T>()` and
`.maybeSingle<T>()`, which now mean `.cast<T>().single()` and `.cast<T>().maybeSingle()`. For a function that returns a set of scalars `T` is one
scalar, so `.cast<number>().single()` is `{ pgrst_scalar: number }` as the response is, and `.returns<number[]>()` and
`.overrideTypes<number[], { merge: false }>()` keep that wrapper until `.single()`. After `.single()` the data is the
object itself: replacing it takes `T` as it is, with no second wrapper, and the response stays that of a set of scalars, so
`.single().cast<{ pgrst_scalar: number }>().maybeSingle()` is `number | null`. An element that is an array stays whole
for `.maybeSingle().returns<User[]>()`. A select of a set of scalars that names a column is unproven, and so is the row
`.single()` answers: casting its element does not prove that row, which stays `unknown`. A strict select whose columns
are not a literal (`select(cols: string)`) is the same: its data is `unknown`, and the call stays a set of scalars, so
`.cast<number>().single()` is still `unknown` and not a bare number. `.maybeSingle()` takes `null` for no row off the
element, and an element that can itself be `NULL` (a set of `int4` that holds one, a function that returns a nullable
scalar) keeps it when the replacement admits `null`: `.maybeSingle().returns<number | null>().single()` is
`{ pgrst_scalar: number | null }`. One value that may be an array (a scalar array, a `jsonb` document) replaced after
`.maybeSingle()` has its element as the data, which cannot rebuild the value, so a later `.single()` is `unknown`.
A result that admits arrays and other values (the generated `Json`, a dispatch between a set and one value) contradicts no
declaration: it is taken as written, with its array alternative whole (`.returns<number[] | number | null>()` keeps
`number[]`), and a readonly array or `null` is accepted wherever the mutable array is. A known array or one value still
refuses the other shape. The default `overrideTypes` merge applies only to object rows: an element that is a primitive,
`null`, an array or a union of those is the declaration's, whole, with its `null`. Replacing the same call twice after
`.maybeSingle()` states the element again (`.maybeSingle().cast<number[]>().cast<number[]>()` stays `number[] | null`).
Precision loss: a replacement over a call whose forms differ in cardinality gives `unknown` to a member that is one value
that may be an array, because the element the declaration states is not the document that member answers with.

```ts
const { data } = await supabase
  .from('posts')
  .select('id, title')
  .cast<{ id: number; title: string; note?: string }>()
```

## Compared with v2

### What v3 types that v2 did not

Both versions type embeds, aliases, `!inner`, foreign key hints, spreads, aggregates, casts, JSON paths, computed fields,
rpc overloads and filter values. The difference is in how right the answer is, and in what the type parser could not
know:

| Case                                                    | v2 (type-level parser)                                                            | v3 (planner)                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| To-one embed through a `NOT VALID` foreign key          | Non-null when the FK column is `NOT NULL`, though the row may not exist           | Nullable: the FK is not validated                                                     |
| View columns                                            | Whatever the generated `Database` type says                                       | Traced to the base table: `NOT NULL` through inner joins, nullable through left joins |
| `LANGUAGE sql` function results                         | Whatever the generated `Database` type says                                       | Traced like a view                                                                    |
| `jsonb` column with a JSON Schema CHECK (pg_jsonschema) | `Json`                                                                            | The TypeScript type of the schema, and JSON paths into it                             |
| `sum`, `avg`, `min`, `max`                              | `number`                                                                          | `number \| null`: they are null on an empty set                                       |
| A filter on an embedded column, `.eq('author.name', …)` | Result type unchanged, so `author` stays non-null though PostgREST returns `null` | `author` becomes nullable                                                             |
| `.not('editor', 'is', null)` on an embed                | Root columns only                                                                 | Narrows the embed to non-null                                                         |
| rpc `{ get: true }` with an argument read as a filter   | Not checked                                                                       | Type error naming the key                                                             |
| Unknown column or relationship                          | A parser error type                                                               | PostgREST's own error, e.g. `PGRST200: Could not find a relationship …`               |
| Select string that is not a literal                     | Error type                                                                        | `unknown` rows, with or without `unplanned: 'error'`                                  |
| Column type the database does not describe              | `.returns<T>()` / `.overrideTypes<T>()` per call                                  | `supabase.overrides.ts` once per column, or `.cast<T>()` per call                     |

More generally, any PostgREST behaviour the parser did not reimplement was wrong or missing in v2. In v3 it is right by
construction, and a new PostgREST release is a rebuild of the wasm, not new type-level code.

### Upgrading

v2 code compiles on v3 in the common case. Until the declarations are generated, chains are typed from the v2 `Database`
passed to `createClient<Database>()` (see [When there is no plan](#when-there-is-no-plan)). `.returns<T>()`,
`.overrideTypes<T>()`, `.single<T>()`, `.maybeSingle<T>()`, the `foreignTable` option, v2's `createClient` type
arguments and the `DatabaseWithoutInternals` type are kept as deprecated forms, and the explicit row type on writes is
still accepted. The [migration guide](../packages/core/postgrest-js/migrations/v3-planner-types.md) lists the steps
(`postgrest-mapper init`, then `unplanned: 'error'`) and the few remaining breaking changes. `@supabase/supabase-js` re-exports the types `FilterCondition` and `FilterTree`
(the list form of `or()`) and the function `encodeFilterValue`. `normalizeSelect` and the `PgrstFeature` type are internal
and not exported.

### Performance

The same queries were type-checked with each version: 500 chains over the example project's schema (selects with embeds,
aliases, casts, spreads and `!inner`, filters, writes, rpc calls, and some long nested selects). v2 is
`@supabase/supabase-js` 2.120.1 with a `Database` type from `supabase gen types` (Supabase CLI 3.6.0). v3 is this branch
with the generated file. Both compile with zero errors. Results are the median of 7 runs of
`tsc --noEmit --extendedDiagnostics` on an Apple M3, measured on 2026-12-15. Other work was running on the machine, so
the ratios are more reliable than the absolute times.

| TypeScript | v2 check time | v3 check time | v2 instantiations | v3 instantiations | v2 peak memory | v3 peak memory |
| ---------- | ------------- | ------------- | ----------------- | ----------------- | -------------- | -------------- |
| 5.9        | 3.90 s        | 0.43 s        | 5.5 M             | 256 k             | 1068 MB        | 326 MB         |
| 6.0        | 3.88 s        | 0.42 s        | 5.5 M             | 256 k             | 1053 MB        | 324 MB         |
| 7.1 RC     | 0.36 s        | 0.04 s        | 5.7 M             | 304 k             | 235 MB         | 96 MB          |

- **9 to 10 times faster** to check, with 19 to 21 times fewer type instantiations, on every TypeScript version.
- **Each extra query** costs about 7.7 ms in v2 and 0.8 ms in v3 (TypeScript 5.9). In v3 the cost does not depend on the
  length of the select string.
- **Hover in the editor** (TypeScript 5.9 language service, a long select in a 200-query project): 69 ms in v2 and 3 ms
  in v3 once warm, 109 ms and 30 ms right after an edit.
- **Generating the types** with the mapper, from a snapshot: 0.60 s for 500 queries from an empty cache, 0.17 s after
  editing one select. The generated file is 386 KB.

The schema is small (three tables and a view). v2's cost also grows with the size of the `Database` type, which v3's
lookup does not depend on, so on a real project the gap is likely wider. 428 of the 500 result types are identical in both
versions. The other 72 differ because v3 is more precise (the `NOT VALID` foreign key, filters, write responses).

#### Full results

**Method.** A generator writes deterministic query files (seed 20261024, 25 chains per file) at 1, 50, 200 and 500
chains. The 500-chain corpus holds 132 selects with embeds, 126 flat selects, 74 writes, 58 filtered selects, 30 filtered
`.single()` or `.maybeSingle()` calls, 71 rpc calls and 9 long nested selects, for 462 distinct select strings. Each
configuration runs `tsc --noEmit --extendedDiagnostics` under `/usr/bin/time -l`. All configurations run round-robin, so
machine drift hits them alike, after one discarded warm-up. Each number is the median of 7 runs. The machine is an Apple
M3 (8 cores, 24 GB) on Node 26.15.0. It was busy during the check benchmark, with a load average (1, 5 and 15 minutes) of
9.3, 11.5 and 37.2 before the run and 3.8, 8.3 and 31.6 after, so trust the ratios over the absolute times. TypeScript
versions are the latest stable release of 5.x and 6.x (5.9.3 and 6.0.3) and the 7.1 release candidate (7.1.1-rc). v3 uses
the generated file unless a row says otherwise. Hover latency is measured on 5.9 and 6.0 only, because TypeScript 7 has
no stable JavaScript API for the language service.

Check time is the compiler's own `Check time`. Instantiations are `Instantiations`. Peak memory is the process's peak
resident set size. The ratio columns are v2 divided by v3.

TypeScript 5.9.3:

| Chains | v2 check | v3 check | Ratio | v2 instantiations | v3 instantiations | Ratio | v2 peak memory | v3 peak memory |
| ------ | -------- | -------- | ----- | ----------------- | ----------------- | ----- | -------------- | -------------- |
| 1      | 0.07 s   | 0.03 s   | 2.3x  | 14 k              | 2 k               | 8.2x  | 212 MB         | 186 MB         |
| 50     | 0.42 s   | 0.13 s   | 3.2x  | 430 k             | 38 k              | 11.2x | 318 MB         | 221 MB         |
| 200    | 1.69 s   | 0.23 s   | 7.3x  | 2.23 M            | 111 k             | 20.0x | 569 MB         | 267 MB         |
| 500    | 3.90 s   | 0.43 s   | 9.1x  | 5.46 M            | 256 k             | 21.3x | 1068 MB        | 326 MB         |

TypeScript 6.0.3:

| Chains | v2 check | v3 check | Ratio | v2 instantiations | v3 instantiations | Ratio | v2 peak memory | v3 peak memory |
| ------ | -------- | -------- | ----- | ----------------- | ----------------- | ----- | -------------- | -------------- |
| 1      | 0.07 s   | 0.03 s   | 2.3x  | 14 k              | 2 k               | 8.2x  | 220 MB         | 189 MB         |
| 50     | 0.41 s   | 0.12 s   | 3.4x  | 430 k             | 38 k              | 11.2x | 319 MB         | 224 MB         |
| 200    | 1.63 s   | 0.23 s   | 7.1x  | 2.23 M            | 111 k             | 20.0x | 588 MB         | 268 MB         |
| 500    | 3.88 s   | 0.42 s   | 9.2x  | 5.46 M            | 256 k             | 21.3x | 1053 MB        | 324 MB         |

TypeScript 7.1.1-rc:

| Chains | v2 check | v3 check | Ratio | v2 instantiations | v3 instantiations | Ratio | v2 peak memory | v3 peak memory |
| ------ | -------- | -------- | ----- | ----------------- | ----------------- | ----- | -------------- | -------------- |
| 1      | 0.005 s  | 0.002 s  | 2.5x  | 14 k              | 2 k               | 8.1x  | 52 MB          | 51 MB          |
| 50     | 0.041 s  | 0.010 s  | 4.1x  | 445 k             | 49 k              | 9.2x  | 75 MB          | 58 MB          |
| 200    | 0.136 s  | 0.019 s  | 7.2x  | 2.32 M            | 137 k             | 16.9x | 135 MB         | 70 MB          |
| 500    | 0.364 s  | 0.036 s  | 10.1x | 5.72 M            | 304 k             | 18.8x | 235 MB         | 96 MB          |

v3 through the TypeScript 7.1 content mapper (`tsc --runExternalCode`, no generated file) checks about as fast as with
the generated file. Its wall time includes the planner, which runs inside the compiler:

| Chains | Check   | Total wall time | Instantiations | Peak memory |
| ------ | ------- | --------------- | -------------- | ----------- |
| 1      | 0.001 s | 0.13 s          | 2 k            | 72 MB       |
| 50     | 0.010 s | 0.14 s          | 40 k           | 77 MB       |
| 200    | 0.022 s | 0.18 s          | 141 k          | 87 MB       |
| 500    | 0.037 s | 0.23 s          | 312 k          | 101 MB      |

**Cost of each extra query**, the difference between 500 and 1 chains divided by 499:

| TypeScript | v2 check | v3 check | v2 instantiations | v3 instantiations |
| ---------- | -------- | -------- | ----------------- | ----------------- |
| 5.9.3      | 7.68 ms  | 0.80 ms  | 11 k              | 509               |
| 6.0.3      | 7.64 ms  | 0.78 ms  | 11 k              | 509               |
| 7.1.1-rc   | 0.72 ms  | 0.07 ms  | 11 k              | 606               |

**Spread.** At 500 chains, the 7 v2 runs ranged from 3.80 s to 3.99 s on TypeScript 5.9 and from 3.78 s to 4.00 s on 6.0.
The v3 runs ranged from 0.42 s to 0.46 s on 5.9 and from 0.41 s to 0.46 s on 6.0. On 7.1 RC, v2 ranged from 0.334 s to
0.388 s and v3 from 0.032 s to 0.041 s.

**Generating with the mapper** (`postgrest-mapper generate` from a snapshot, median of 7, including about 50 ms of
process startup):

| Chains | Planned entries | Empty cache | Warm cache, nothing changed | Warm cache, one select edited | Generated file     |
| ------ | --------------- | ----------- | --------------------------- | ----------------------------- | ------------------ |
| 1      | 1               | 0.22 s      | 0.06 s                      | 0.13 s                        | 12 KB, 257 lines   |
| 50     | 52              | 0.24 s      | 0.07 s                      | 0.14 s                        | 54 KB, 675 lines   |
| 200    | 194             | 0.35 s      | 0.08 s                      | 0.15 s                        | 170 KB, 1816 lines |
| 500    | 467             | 0.60 s      | 0.12 s                      | 0.17 s                        | 386 KB, 3958 lines |

**Hover** on a long select through the language service API, in the 200-chain project, median of 7:

| Version | TypeScript | First hover, including startup | Second hover, another chain | After editing that file | In another file, after the edit |
| ------- | ---------- | ------------------------------ | --------------------------- | ----------------------- | ------------------------------- |
| v2      | 5.9.3      | 320 ms                         | 69 ms                       | 109 ms                  | 64 ms                           |
| v2      | 6.0.3      | 331 ms                         | 70 ms                       | 116 ms                  | 61 ms                           |
| v3      | 5.9.3      | 236 ms                         | 3 ms                        | 30 ms                   | 2 ms                            |
| v3      | 6.0.3      | 239 ms                         | 3 ms                        | 34 ms                   | 3 ms                            |

**Sanity checks.** Both versions compile every corpus with no diagnostics. A probe hovered all 500 result types in each
version: none is `any`, `unknown`, `never`, an error type or a loose record. 428 are identical in both versions, and the
other 72 are more precise in v3 (58 reads with embeds or filters, and 14 writes).

### Developer experience

|                            | v2                                               | v3, TypeScript 5.1 to 7.0, Deno                                         | v3, TypeScript 7.1                       |
| -------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------- |
| Setup                      | `supabase gen types`, `createClient<Database>()` | `postgrest-mapper init` once, no type argument                          | Same, plus `--runExternalCode`           |
| A new or edited select     | Typed as you type                                | Read from the `Row` until you save, then exact after `generate --watch` | Typed by the compiler itself, no watcher |
| Schema change              | Run `supabase gen types` again                   | Automatic with a live source; `snapshot` again for a snapshot           | Same                                     |
| Generated file in the repo | `database.types.ts`                              | `supabase.types.d.ts`                                                   | None, only the `.pgrst-index` stub       |
| CI                         | `tsc`                                            | `generate --check`, then `tsc` with `unplanned: 'error'`                | `tsc --runExternalCode`                  |
| Errors                     | Parser error types                               | PostgREST's messages at the call                                        | Same                                     |

The main cost is the watcher. Below TypeScript 7.1, the generated file only knows the queries that existed at the last
generation, so `generate --watch` has to run during development (the example's `pnpm types:watch`). Between a keystroke
and the next save, a new select reads the columns it names from the table's `Row` (any other key `any`) rather than its exact
type, and `--check` with `unplanned: 'error'` keeps a stale file out of CI. TypeScript 7.1 removes the watcher and the generated file, and `init`
picks the content mapper when the project resolves 7.1 or later.

## Known limits

- **Arrays** are typed as one-dimensional with non-null elements (`int4[]` is `number[]`). Postgres enforces neither
  property; state the row with `.cast<T>()` when a column holds null elements or nested arrays (a declaration of
  `supabase.overrides.ts` must fit the type the database gives the column, and `(number | null)[]` does not fit `number[]`).
- **Aggregates** assume Postgres' builtin `count`, `sum`, `avg`, `min` and `max`. A user function of the same name that
  Postgres would pick instead is only detected in the common cases.
- **Dynamic select strings** are always unplanned, and their rows are `unknown` (see above).
- **An rpc called with a union of function names** gets no `Returns` fallback when it is unplanned.
- **After `.explain()` or `.geojson()`**, `.cast<T>()`, `.returns<T>()` and `.overrideTypes<T>()` are not available;
  assert the type on the awaited `data` instead.
- **Deep chains of conditional `const`s** that each reuse the previous one in both branches
  (`const qN = flag ? qM : qM`, dozens deep) make the mapper's scan slow down sharply, because each path is resolved
  separately.
- **Untraceable function bodies** (anything but a single-query `LANGUAGE sql` function, or a `search_path` with `$user`)
  keep their result columns nullable.
- **Declarations against a NULL the query makes.** A declaration that removes a NULL a view or function query makes is
  refused only where the mapper's refusal certifier reads the whole statement: constants of `int4` and `text`, `VALUES`
  lists and `UNION ALL` statements of them, one projection through a derived table or `WITH` query, and a lone
  `NULL::schema.composite`. Any other NULL (a `CASE`, a join, a `COALESCE`, a function call, another set operation) is not
  told, and a declaration that removes it is accepted: a missed refusal, never a refused valid declaration.

The package READMEs list the precise limits:
[postgrest-mapper](../packages/tooling/postgrest-mapper/README.md),
[postgrest-planner](../packages/tooling/postgrest-planner/README.md) and
[postgrest-js](../packages/core/postgrest-js/README.md#typing).

## Where to look in the code

| Concern                         | Location                                                      |
| ------------------------------- | ------------------------------------------------------------- |
| Planner wasm and JS API         | `packages/tooling/postgrest-planner/`                         |
| Scanner and key derivation      | `packages/tooling/postgrest-mapper/src/scanner.ts`, `keys.ts` |
| Schema acquisition and snapshot | `packages/tooling/postgrest-mapper/src/schema/`               |
| Planner host (worker, timeouts) | `packages/tooling/postgrest-mapper/src/host/`                 |
| Tracer and refusal certifier    | `packages/tooling/postgrest-mapper/src/tracer/`               |
| JSON Schema to TypeScript       | `packages/tooling/postgrest-mapper/src/jsonschema/`           |
| Generator, cache and printers   | `packages/tooling/postgrest-mapper/src/generate/`, `printer/` |
| CLI and library operations      | `packages/tooling/postgrest-mapper/src/cli/`, `operations/`   |
| TS 7.1 content mapper           | `packages/tooling/postgrest-mapper/src/content-mapper/`       |
| Builder lookup and filter facts | `packages/core/postgrest-js/src/types/planner/`               |
| End-to-end example              | `packages/core/supabase-js/example/planner-types/`            |
