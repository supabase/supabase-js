# @supabase/postgrest-mapper

Private for now. The scanner and TypeScript content mapper of the postgrest builder planner (design v5 §4.2, §4.3): a syntax-only pass over TS/TSX that finds supabase/postgrest builder chains and records what must be planned. A library with a typed API: all I/O is injected or explicit, nothing reads `process.cwd` or prints.

## Usage

```ts
import { scanFiles, scanSource, selectKey } from '@supabase/postgrest-mapper'

const result = scanSource('app.ts', `supabase.from('todos').select('id, title').eq('done', false)`)
// result.selects  -> [{ target: { kind: 'r', schemas: 'exposed', relation: 'todos' }, select: 'id, title', locations }]
// result.operands -> [{ target: ..., select: 'id, title', operand: 'done', via: 'column', locations }]

scanFiles(files, { exposedSchemas: ['public'] }) // many files, one deduplicated result
```

`ScanResult` lists, deduplicated and sorted (the result does not depend on file order):

- `selects`: one per relation or function target and select value. Kind `r` is a read (GET/HEAD), `w` a mutation's `.select()` representation, `f` an rpc (`keys` is its sorted argument key set or `null` when not a literal, `method` is `GET`, `HEAD` or `POST`; a function with one overload has signature calls with `required` and `allowed` keys in place of a `keys` set).
- `operands`: filter columns against a select (`via: 'column'`), `.order()` columns against a select (`via: 'order'`), or `@table` for a `referencedTable` / `foreignTable` option (`via: 'referencedTable'`). The `.order()` column of a call whose option names exactly one literal table is recorded too, as `via: 'order'` with that `table`: it belongs to that embed. A table that is not one literal (a non-literal, a union, a key that may be absent) records no column. The option is read as JavaScript does: the last write of a key wins, so `{ ...rest, referencedTable: 't' }` names `t` and `{ referencedTable: 't', ...rest }` may not; a `const` that is `undefined` counts as absent. An `.order()` of an rpc or a mutation builder is recorded against the selects it can still reach, but its embed column only against an explicit select (not `*`): before `.select()` the builder has no embed yet, so the order of an embed has no entry (the select that follows decides, and the type leaves such an order unchecked).
- `fallbacks`: per file, every select that is not connected to a chain (a helper taking a builder) paired with each relation and function the file names, at most 64 per file.
- `unresolved`: selects, relations, functions and schemas that did not resolve to a finite string set.
- `files`: per-file parse error count and whether the fallback was truncated.

Every request carries `locations` (UTF-16 offsets, 1-based line and column). The select strings are raw cooked strings: no normalisation. `selectKey` / `operandKey` / `orderKey` / `requestKeys` build the keys of postgrest-js `src/types/planner/lookup.ts`.

`ScanOptions`: `exposedSchemas` (what a chain with no `.schema()` or an unresolved one ranges over) and `defaultSchema`: a chain with no `.schema()` call is in `defaultSchema` when it is given, while an explicit `.schema(x)` whose argument does not resolve ranges over every exposed schema, so the default does not hide it. The package is loadable by name from CommonJS (`require`) and from ESM (`import`, through the `default` condition), with its types.

Resolution is lexical: string literals, templates without substitutions, unannotated same-file `const`s, conditionals whose branches both resolve, `as const` and parentheses. Builders resolve through the same `const`s. `let`, parameters and annotated consts are not followed.

- Limit: a chain of conditional `const`s that each reuse the previous one in both branches (`const qN = flag ? qM : qM`, dozens deep) is resolved once per path, so the work doubles with each link and the scan stalls.

## JSON Schema to TypeScript

`jsonSchemaToTs(schema, { jsonType? })` turns a parsed `pg_jsonschema` schema (design v5 §6.1) into a one-line TypeScript type expression. Pure and deterministic: members keep the schema's order, duplicates are dropped, property names are quoted only when they are not identifiers. `jsonType` (default `Json`) names the "any JSON value" type.

The result is always a superset of what the schema accepts. Nothing is guessed narrower.

- Converted: `type` (string or array), `enum`, `const`, `properties`, `required`, `additionalProperties`, `items` (schema or array form), `additionalItems`, `minItems` (tuples only), `anyOf` / `oneOf` (unions), `allOf` (intersections), `nullable: true`, local `$ref` (`#`, `#/$defs/...`, `#/definitions/...`, any JSON pointer), and the boolean schemas (`true` is `Json`, `false` is `never`).
- Objects: `additionalProperties: false` closes the object. Otherwise (absent, `true` or a schema) an index signature `[k: string]: V` is added, where `V` is the additional type (`Json` by default), plus every named property type that is not already a `Json`, plus `undefined` when a named property is optional, because TypeScript requires named properties to fit the index signature. A required name without a `properties` entry takes the open type. A closed object with no properties is `{ [k: string]: never }`.
- Widened to `unknown` at that position: `patternProperties` (the open positions of that object), a recursive, remote, malformed or unresolvable `$ref`, an unknown `type`, a non-schema value, nesting deeper than 64 levels.
- Limit: a `$ref` fragment is split on `/` before it is percent-decoded, so `%2F` stays inside one key (`#/$defs/a%2Fb` reads the key `a/b`) where RFC 6901 would decode it into a separator.
- Arrays: only the array form of `items` (with `additionalItems`) is a tuple. `prefixItems` is ignored, whatever `$schema` says: pg_jsonschema (checked against 0.3.3) does not implement it under any dialect, so it never constrains an element, and `{ prefixItems: [...], items: true }` is `Json[]`. For the same reason a 2020-12 document's array-form `items` still counts as a tuple.
- Ignored (they only narrow): `pattern`, `format`, `minimum` and friends, `minLength`, `maxItems`, `uniqueItems`, `not`, `if` / `then` / `else`, `dependent*`, `contains`, titles and descriptions. Type-specific keywords without a `type` constrain nothing the converter can use, so the schema stays `Json`. A `$ref` ignores its siblings.

## View and SQL function tracer

```ts
import { createTracer } from '@supabase/postgrest-mapper'

const tracer = await createTracer() // loads libpg_query (wasm); options: { pgVersion: 15 | 16 | 17 }, default 17
const result = await tracer.trace({
  sql: `SELECT u.username, p.id AS pid FROM (users u LEFT JOIN user_profiles p ON ((p.username = u.username)))`,
  columns: ['username', 'pid'],
  catalog: {
    searchPath: ['public'], // default
    relations: [
      {
        schema: 'public',
        name: 'users',
        kind: 'table',
        columns: [{ name: 'username', notNull: true }],
      },
      {
        schema: 'public',
        name: 'user_profiles',
        kind: 'table',
        columns: [
          { name: 'id', notNull: true },
          { name: 'username', notNull: false },
        ],
      },
    ],
  },
})
// result.columns -> [
//   { nullable: false, source: { schema: 'public', relation: 'users', column: 'username' } },
//   { nullable: true, source: { schema: 'public', relation: 'user_profiles', column: 'id' }, reason: 'nullable side of a LEFT JOIN' },
// ]
```

Plain data in, plain data out: no database, file or console access. `trace` is async only because libpg_query's parse call is; it never rejects for SQL it cannot handle, it returns every column nullable with `error` set.

Input (`TraceInput`):

- `sql`: `pg_get_viewdef` text, or the `prosrc` of a single-query `LANGUAGE sql` function (SETOF / RETURNS TABLE). Exactly one `SELECT` (set operations, `VALUES` and `WITH` included).
- `columns`: the output column names in order. Only their count matters; the result is positional.
- `catalog.relations`: per base relation `{ schema, name, kind, columns: [{ name, notNull, type? }] }`, columns in attribute order. `kind: 'table'` (partitioned tables too) uses `notNull`; `'view'` is traced from `definition` (`pg_get_viewdef`) or taken from `traced` (a previous result), so views over views compose; `'other'` (foreign tables, composite types, materialized views) is all nullable: a materialized view is traced like a view only when it is a view (`relkind 'v'`), because its stored rows can lag its definition. Views are traced recursively on demand, once per `trace` call, with a cycle guard (a view that reaches itself is all nullable); a view that cannot be traced is all nullable and never fails the caller.
- `catalog.searchPath`: schemas searched in order for an unqualified relation, default `['public']`. Use the search path the definitions were rendered under.
- `parameters` / `functionName` (function bodies): a name that is not a column of the query, `function_name.param` and `$n` resolve to a parameter, an expression of unknown nullability.

Output (`TraceResult`): `columns[i] = { nullable, source?, reason? }` and `error?`. `source` is `{ schema, relation, column }` and is set when the column is a plain pass-through of a base table column (through views, subqueries, CTEs, joins and set operations whose arms agree), whatever its nullability. `via` is set when the column is a column of a view the query read, whatever that column is (a pass-through of a stored column or an expression of one) and nothing changed it since: it tells a body that reads a view from one that reads the table below it. `reason` is set when `nullable`. The tracer reports provenance and nullability only: the function's volatility and single-row composite returns (design v5 §4.3) are for the caller.

Rules (design v5 §6.2, conservative: anything not proven non-null is nullable):

- Set operations: `UNION` is non-null only when every arm is, `INTERSECT` when any arm is, `EXCEPT` follows the left arm. Each arm is judged by the rules below.
- `GROUPING SETS`, `ROLLUP`, `CUBE`: column references are nullable, and so is every constant, `CASE`, cast, `COALESCE`, operator, boolean operator and `EXISTS`: an expression that is itself a grouping expression (a constant too: `select 2026 as year ... group by rollup (1, 2)`) is replaced by NULL in the rows of a set that leaves it out, whatever it proves. Only `count` keeps its proof.
- Plain column: its base column's `NOT NULL`, unless its relation is the nullable side of a `LEFT` / `RIGHT` / `FULL` join. `INNER` and `CROSS` joins preserve it. `USING` / `NATURAL` merge columns (the left value, the right one for `RIGHT`, nullable for `FULL`).
- `count(...)` (also with `FILTER` or `OVER`) and non-null constants are non-null. `COALESCE` is non-null when an argument is. `VALUES` needs every row to prove the column. An unqualified `count(x)` is read as the builtin aggregate unless a function or aggregate named `count` of the search path takes the operand (`aggregateOverloads`).
- `CASE` with an `ELSE` and non-null branches, `EXISTS`, `AND` / `OR` / `NOT` and the allowlisted `pg_catalog` operators (arithmetic, comparison and text `||` within one type family) over non-null operands are non-null. An operand of a boolean operator must itself be a built-in boolean: another type is coerced to boolean by a cast, which may return NULL for a value that is not. `array_agg`, `json_agg`, `jsonb_agg`, `bool_and`, `bool_or`, `every` and `string_agg` are non-null in a query with a plain `GROUP BY` on an input column (no group is empty); the ones that skip NULL inputs (all but the first three) also need a non-null first argument.
- A `WHERE` conjunct, or the `ON` of an inner join, that rejects the NULLs of a bare column (`col IS NOT NULL`, or an allowlisted comparison of it) proves the column non-null in the rows that remain.
- **Writable views**: those predicates prove nothing for the output of a view whose writes can bypass them, because a write read back with `RETURNING` returns the written row as it is, not as the view's `WHERE` would have kept it. That is a view that takes `INSERT` or `UPDATE` (automatically updatable, through a rule, or through an `INSTEAD OF` trigger) and has no `WITH [LOCAL | CASCADED] CHECK OPTION`, and any view whose `INSERT` or `UPDATE` an `INSTEAD OF` trigger or an `INSTEAD` rule takes, `CHECK OPTION` or not: the option guards only the automatic write path, so the trigger or rule runs first and `RETURNING` gives its row back unchecked (the supplementary catalog carries `checkOption`, `insteadTriggers` and `insteadRules` per relation). A view that takes no write, a view with a `CHECK OPTION` and no trigger or rule, and a function body keep the proof; a `CHECK OPTION` view keeps what the view below it proves, except over a relation with an `INSTEAD` rule, which makes Postgres ignore the option (`insteadRulesBelow`).
- **Shadowing in function bodies**: a raw `LANGUAGE sql` body resolves its operators and aggregates along the function's search path, where an operator outside `pg_catalog` whose arguments fit the operands exactly (`public.=(varchar, varchar)`) is preferred to the builtin one, and an aggregate that fits the operand (`public.array_agg(int)`) to a polymorphic builtin one. Either may return NULL for non-null operands, so when a schema of the body's path holds an operator named like one the tracer proves (`+ - * / = <> < <= > >= ||`) or a function or aggregate named like one of the grouped aggregates above, an unqualified use of that name proves nothing (`userOperators`, `userFunctions` of the supplementary catalog; the name decides, not the argument types). A name qualified with `pg_catalog` cannot be shadowed. A view is not affected: `pg_get_viewdef` qualifies every name outside `pg_catalog`.
- Every other expression is nullable: other aggregates, window functions, scalar subqueries, function calls, whole-row references, functions in `FROM`.
- Beyond the flowchart: a cast of a non-null expression to a type in `pg_catalog` is non-null (`pg_get_viewdef` wraps many columns in one); a cast to any other type (a domain, whose constraint can reject, or a custom type) or of an expression whose own type is outside `pg_catalog` is nullable. This needs the column `type` (`format_type`, schema qualified outside `pg_catalog`); a column without one is treated as non-built-in, so a cast of it is nullable. A cast drops provenance (`source` and `via`).
- Subqueries in `FROM`, `LATERAL`, and `WITH` (including recursive: the self reference is nullable) are traced with the same rules.

## Content mapper (TypeScript 7.1)

The package is a TypeScript 7.1 content mapper (microsoft/typescript-go#4712) for one `.pgrst-index` file per project (design v4 §4.1). The `typescript.contentMapper` field of `package.json` tells `tsc` to run `node bin/content-mapper.cjs` (`dynamicConfig: true`, so `openProject` returns the identity and the watch set).

```jsonc
// tsconfig.json; run `tsc --runExternalCode`
{
  "contentMappers": [
    {
      "package": "@supabase/postgrest-mapper",
      "extensions": [".pgrst-index"],
      "options": { "postgrest": "16.8", "schema": { "source": "supabase-local" } },
    },
  ],
}
```

`createContentMapperServer({ input, output, logger, generator })` is the whole server: JSON-RPC 2.0 with `Content-Length` framing over any pair of streams (`bin/content-mapper.cjs` passes stdio). It answers `initialize`, `openProject`, `transform` and `closeProject` (and `shutdown` / `exit`), turns every bad request into a JSON-RPC error, and logs only through the injected logger (`createStreamLogger(process.stderr, process.env)`: verbose when `TS_CONTENT_MAPPER_DEBUG` is set, like `tsc`'s own tracing).

- **Options** are shape-checked by `validateOptions` (`postgrest`, `schema`, optional `defaultSchema`, `scan`, `unplanned` (`'loose'` by default, `'error'` makes an unplanned select literal a type error), `unresolved`: calls to accept (see Coverage), `importFrom`: the module the generated declarations import `Json` and `JsonIn` from, `@supabase/postgrest-js` by default, `@supabase/supabase-js` for a project that depends on it, which `init` writes), `overrides`: the TypeScript file that declares what the database cannot prove (see Column overrides); problems are returned as `optionDiagnostics` and `tsc` reports them at the value in `tsconfig.json`. With invalid options the generator is not called and the index file transforms to an empty module.
- **Discovery and coverage.** Names are resolved without a type checker through named, renamed and namespace imports, re-exports and barrels, tsconfig `paths` and `baseUrl`, package `exports` and `#imports` (project sources and linked workspace packages are read; a file below `node_modules` is not), `as const` object members, consts annotated with a string literal and templates whose substitutions resolve to finitely many strings (at most 256 combinations). `.join()` and concatenation stay unresolved. A column list (`.select(['id', 'name'] as const)`, an array literal or a `const` holding one) is not a select string: it names plain columns, is read from the relation's `Row` and has no entry, so it plans as the bare `*` and is not an `unresolved-select`. Every call the scanner finds and does not plan is classified with `file:line:column`: `unresolved-select`, `unresolved-relation`, `unresolved-function`, `unresolved-operand` and `discarded-widening` (a filter on an embed's column, or a `limit`/`range`/`order` with `referencedTable`, whose result a statement drops) fail the run: the declarations are still written, and the CLI exits 1 (the content mapper reports a diagnostic per finding). `unconnected-select`, `speculative-select` (a select paired with every candidate chain of its file, counted apart), `escaped-builder` (a builder that is returned, passed, stored or exported) and `unresolved-schema` are only reported as warnings. `<receiver>.from` of another library (`storage`, `Readable`, `Array`, `Buffer`, `KeyObject`, ...) is not a relation. A call that is dynamic on purpose is accepted per file and kind with `"unresolved": [{ "file": "src/dynamic.ts", "kind": "unresolved-select", "reason": "..." }]` (`file` is project-relative with `/`); an acceptance that matches nothing is reported.
- **The generator** (`ProjectGenerator`) does all the work of `openProject`: `({ configFileName, projectHandle, options, compilerOptions }) => { identity, watchedFiles, text, diagnostics, optionDiagnostics, warnings? }`: the server logs each warning on stderr (`[postgrest-mapper] warning ...`). `transform` returns the stored `text` for the project's index file, with no span mappings: `tsc` reports the virtual module's diagnostics at the top of the index file. A generator is shared by all projects and owns every cache that should outlive `closeProject`; the server only keeps the last result per project handle and drops it on `closeProject`.
- **Index file**: the first file transformed in a project is its index file; any other file with the extension gets diagnostic 2001 and an empty module.
- `bin/content-mapper.cjs` runs the real generator (`createProjectGenerator`, see "Project generator" below). `stubGenerator` stays exported as a protocol fixture: it declares one `SupabaseSelects` entry (`'r|public|stub|*'`). `POSTGREST_PLANNER_WASM` makes the process use another build of the planner wasm; it exists for this package's own tests, which pin the planner they were written against.

## Schema acquisition

`src/schema/` acquires everything the planner and the mapper need about a database (design v3 §4.2). It is a library: typed functions with every effect injected (`exec`, database `connect`, `fs`, `logger`), so a CLI, the content mapper or tests drive it the same way.

```ts
const schema = await acquireSchema({ source: 'supabase-local', workdir: '.' })
// { dump, config, pgVersionNum, postgrestVersion, supplementary }
planner.load({ config: schema.config, schema: schema.dump /* , supplementary */ })
```

| Source           | How                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `supabase-local` | `supabase status -o json` for the database URL (or `dbUrl`); `docker exec supabase_rest_<project_id> postgrest --dump-config / --dump-schema / --version`. `project_id` comes from `projectId`, `supabase/config.toml`, or the one running stack.      |
| `postgrest`      | `docker run` of a pinned image (`DEFAULT_POSTGREST_IMAGE`, the planner's upstream release) with `PGRST_DB_URI` and `config` as `PGRST_*` variables, all in the child's environment. A loopback host in `dbUrl` is rewritten to `host.docker.internal`. |
| `snapshot`       | A committed JSON file. Nothing is executed or connected.                                                                                                                                                                                               |

The first two share one deadline (`timeoutMs` in the deps, `DEFAULT_ACQUIRE_TIMEOUT_MS` = 5 minutes, `Infinity` for none; a snapshot read is not bounded). Each child process gets what is left of it and is sent SIGTERM when it runs out (`docker run` forwards it to its container; `docker exec` does not stop the process it started inside the container), the `pg` connection gets the same budget as `statement_timeout` and `query_timeout`, and the call rejects with a `SchemaAcquisitionError` of code `'timeout'`. A custom `exec` receives `options.timeoutMs` and must reject with `ExecTimeoutError` after killing the child; one that ignores it is still abandoned when the deadline passes, and its connection is closed.

**Schema changes** (`pollIntervalMs`, an option of `supabase-local` and `postgrest` in the tsconfig entry, default `2000`; `0` or `false` turns it off): while a watch (`generate --watch`) or a content mapper server has a project open on a live source, the generator checks the database every interval for DDL, over one connection it keeps open (the database URL that acquisition resolved, `supabase status` included). The check is `schemaFingerprint`, one read-only query hashing the identity of the catalog rows PostgREST's schema cache is built from: it moves on `CREATE`, `ALTER`, `DROP` and `GRANT` and stays put under `ANALYZE`, `VACUUM`, `TRUNCATE` and `REFRESH MATERIALIZED VIEW`. The baseline is the fingerprint taken just before the schema is read; when a later one differs, or the baseline could not be taken (the first fingerprint then counts as a change), the poller writes it to `refresh.stamp` (only when the file holds something else, so two processes polling one project do not trade writes), which is listed in `watchedFiles`: the watch regenerates and `tsc` reopens the project, which acquires the schema again. The plan cache is kept. The fingerprint covers the whole database, so DDL in a schema PostgREST does not expose, or an extension upgrade, also regenerates. A probe that fails or takes longer than 10 seconds closes the connection, keeps the baseline, logs one warning (no URL) until a probe succeeds, and is retried at the next interval. There is one poller per schema; it stops when the last project using it is closed (`closeProject`), or when the generator closes. One-shot commands (`generate`, `generate --check`, `refresh`, `snapshot`, `generateDeclarations`) and a snapshot source never poll, and neither does a generator with `cacheDirectory: false`, which has no stamp to write. `pollIntervalMs` is not part of the identity of the output.

For the first two the supplementary catalog and `server_version_num` are read over `pg` (`connectPg`, or any `DbClient`) inside `BEGIN READ ONLY` ... `ROLLBACK` with an empty `search_path`; the connection must be a single session, not a pool.

**Snapshot** (`writeSnapshot`, `readSnapshot`, `checkSnapshot`): `{ format: 3, postgrest: { release, commit? }, pgVersionNum, config, supplementaryFormat: 1, supplementary, dump }`. Key order is fixed at the top level and sorted below it, so the same data is the same bytes. A snapshot of an older format (format 1 has no `updatable` fact per column, format 2 has one `insteadTriggers` flag for both statements) is refused with a request to re-acquire it, and a snapshot of the current format whose relations lack a write fact (`updatable`, `checkOption`, `insteadTriggers`, `insteadRules`, `insteadRulesBelow`, a column's `updatable`) or hold one of another shape is refused with the location of the fact. `checkSnapshot` returns `{ ok }` or `{ reason: 'missing' | 'invalid' | 'drift', differences }` and never writes. The config is redacted (`db-uri`, `jwt-secret` and any key naming a secret or `app.settings.*` are dropped; the planner ignores them), and every error and log line is scrubbed of connection-string passwords, `PGPASSWORD`, `PGRST_*` values and the password of the given URL. Errors are `SchemaAcquisitionError` with a `code`.

**Supplementary catalog** (`Supplementary`): the planner's format-1 document (`relations` with column ordinals, `composites`, `foreignKeys`, `functions`, plus `schemas`, `searchPathFunctions`, `types` and `casts`; a test keeps that part equal to the planner's fixture) plus mapper-only keys the planner ignores:

- per relation: `kind`, `viewDefinition` (`pg_get_viewdef`), `updatable` (`pg_relation_is_updatable`, triggers not counted), `checkOption` (a view created `WITH CHECK OPTION`), `insteadTriggers` (`{ insert, update }`: an enabled `INSTEAD OF` trigger for that statement; a disabled or replica-only one does not fire for a normal session), `insteadRules` (an `INSTEAD` rule other than `_RETURN` for `INSERT` or `UPDATE`, conditional or not), `insteadRulesBelow` (such a rule on a relation the view depends on, directly or through other views), and per column `type`, `notNull`, `hasDefault`, `identity`, `generated`;
- per function: `language`, `source` (`prosrc` of a `LANGUAGE sql` function), `argNames`, `argModes` (`in`, `inout` or `variadic` per input argument) and `strict` (`proisstrict`). `routineOverloads(supplementary)` turns them into one descriptor per overload (`RoutineOverload`: canonical `signature` as `regprocedure` spells it, arguments with name, type, mode and default, result columns, return type, volatility, strictness, language and the body of a `LANGUAGE sql` function);
- `enums`, and `jsonSchemaChecks` (every CHECK that mentions `json(b)_matches_schema`, with `convalidated`);
- `referencedEnums` and `referencedTypes`: the enums, and the domains and arrays on the way to them, that an exposed relation, composite type or function names from a schema the database does not expose (as a column, an argument or a result, directly, as an array element or through a domain). The printer gives them real TypeScript types from a global `SupabasePrivateTypes` dictionary (by schema and name) that the members refer to, instead of `unknown`; the schema is no member of `SupabaseDatabase`, so nothing of it is exposed. `schemaInputFingerprint(schema)` is the sha256 of the canonical snapshot text of an acquisition: the identity of the schema input of a generation, equal for an acquisition and for the snapshot read back from it.
- `referencedRelations`: relations outside the exposed schemas that an exposed view selects from, transitively (through `pg_rewrite` / `pg_depend`), so the tracer can follow a view into a private schema. A relation mentioned only inside a function body is not tracked (Postgres records no dependency for it), so the tracer sees it as unknown and its columns as nullable. `pg_catalog`, `information_schema` and `pg_toast` are never included.
- `userOperators`, `userFunctions`: `{schema, name}` of the operators and functions outside `pg_catalog` named like an operator or grouped aggregate the tracer proves something about, in any schema (the tracer reads the ones on a function's own path).
- `referencedForeignKeys`: `{schema, table, constraint, validated}` for the foreign keys of those `referencedRelations`. A view extends the key of its base table, so the printer reads the validity of a view's embed from the base table's key there. It does so only for a single-column key: the columns of a composite key can come from different rows of the base table (a self join), which no trace of one column shows.
- `inheritanceParents` and `referencedInheritanceParents`: `{schema, name}` of the tables of the exposed schemas, and of the `referencedRelations`, that have children by ordinary inheritance (`INHERITS`; a partitioned table's partitions are not listed, the key of the parent is enforced on them). A foreign key is not inherited, so a scan of such a table returns rows its key never checked. The planner withholds the proof of an embed whose key such a table owns (`inherited-source`), and the printer the proof of a view embed whose traced base table is one.

Planner-only sections: `schemas` (the schemas the catalog covers: `db-schemas` plus `db-extra-search-path`, both read from the config dump), `searchPathFunctions` (the functions of the covered schemas that are not exposed: a computed field is looked up along the request search path) and `types` (every user type of the covered schemas, used or not: a cast name resolves against them) and `casts` (every `pg_cast` row with a side outside `pg_catalog`: whether a cast from a user type runs a function, which decides if it can return NULL). Everything else covers exactly the exposed schemas (`db-schemas` of the config dump).

Pure builders turn it into the other components' inputs: `buildTraceCatalog` and `buildFunctionTraceInputs` for the tracer (a body is read along the search path of the request, or along the function's own `SET search_path` (`searchPath` of the function) up to the first schema that is not exposed, whose relations are unknown; a path with `$user` or a temporary schema is not traced, so the rows of that function keep every column nullable), and `buildJsonSchemaInput` for `jsonSchemaToTs`. The last is asynchronous (it parses constraint definitions with libpg_query) and reports only validated constraints that are plain conjunctions of `json(b)_matches_schema('<constant>', col)` terms, each optionally guarded by `col IS NULL OR` where `col` is the same plain column the call validates (a guard on an expression or another column makes the constraint ignored); several constraints on a column become an `allOf`, and everything else lands in `ignored` with its reason.

Limit of the function trace: PostgREST sets the `search_path` of a request (the request's schema, then `db-extra-search-path`) and then applies the settings of the API role, so an `ALTER ROLE <api role> SET search_path = ...` wins, and an unqualified name in a function body that has no `SET search_path` of its own can resolve to another relation than the one the trace reads. A function's own `SET search_path` overrides the role's, but Postgres still skips a schema of that path the calling role has no `USAGE` on, which the trace doesn't model; schema-qualified relation names in the body are the only lookup that doesn't depend on the path. The same role setting can make an unqualified operator or aggregate of a body with no `SET search_path` of its own resolve outside the nominal path (a schema the role's path puts first may define a `=` or an `array_agg` that wins over the builtin one). That is an accepted assumption: the tracer reads those names along the path the request sets, because withholding every comparison proof for the chance that a role path defines a shadowing operator would remove the proofs almost everywhere (the `extensions` schema of a Supabase database defines `=`). A function that sets its own `search_path`, or a view, is not exposed to it. A computed relationship that returns a table of another schema than the request's is not traced for the keys and the computed relationships below its rows: upstream resolves those by the request's schema and the table's name, so they keep the planner's answer (nullable).

## Project generator

The whole pipeline behind the content mapper, as a library (a CLI `generate` command will call the same functions):

```ts
const { text, identity, watchedFiles, diagnostics, warnings, optionDiagnostics, keys, cache } =
  await generateDeclarations({
    projectDir: '.', // or { configFileName: './tsconfig.json' }
    options: { postgrest: '16.8', schema: { source: 'supabase-local' }, defaultSchema: 'public' },
    deps: { logger }, // GeneratorDeps, all optional
  })
```

`createGenerator(deps)` returns `{ generate({ configFileName, options, holder? }), release(holder), close() }` (a `holder` that generates from a live source keeps that schema's poller running until it is released or generates for another schema; `close()` stops them all; `createProjectGenerator` holds by project handle and exposes `closeProject(handle)`) and keeps the planner host and the acquired schemas for as long as it lives; `createProjectGenerator(deps)` is the same behind the content mapper's `ProjectGenerator` contract. `deps`: `fs`, `schema` (acquisition deps), `env`, `cwd`, `wasmPath`, `createHost`, `createTracer`, `plannerStamp`, `cacheDirectory` (a function, or `false` for no disk cache), `logger`. Invalid options give `optionDiagnostics` and `export {}`; a missing snapshot or database URL is an option diagnostic at `schema.path` / `schema.dbUrlEnv`; other acquisition failures are diagnostic 2002, a planner that cannot start (a missing wasm, a wasm of another ABI than `PLANNER_ABI`) or a plan that did not come back (a timeout, a dead worker) 2003, a scan failure 2004 (a source file that could not be read or has syntax errors, a directory that could not be listed: the scan is incomplete, so the CLI writes nothing and the content mapper keeps serving the last complete text of the project), anything unexpected 2005, a planner that models another PostgREST line than `options.postgrest` or the server the schema came from 2006 (all with `start: 0, length: 0`, so `tsc` shows them at the top of the index file). `coverage` lists the calls that fail the run (unresolved select, relation, function or operand, discarded widening) and that `unresolved` does not accept: the module is complete for everything else, so it is still returned (the CLI writes it and exits 1; the content mapper adds a diagnostic per finding at the top of the index file). `warnings` are the problems that do not stop the module: a configured or schema release of another patch than the planner's (named by where it was read: the local stack, the image of a database-URL source, which dumped the schema and need not be the server you deploy, or a snapshot), the scan's reported-only findings (`<file>:<line>:<column> <kind>: <reason>`, accepted calls included) and the planner's own warnings about the schema (a relation left out of `Row` because its `select=*` has no result shape). A call the planner returned no result form for prints as an `error` entry that carries the planner's degraded notes (`media-handler:<schema>.<function>`).

**Release policy** (design v3 §4.4, `compareReleases` / `judgeReleases`): `options.postgrest` and the release the schema was acquired from are each held against the release the planner reports (`info().postgrest.version`; a missing patch is `.0`). Another `<major>.<minor>` line is a 2006 diagnostic and an empty module, because the planner's answers say nothing about that server; another patch is a warning. A cache hit starts no planner, so the release the planner reported when it filled the cache (`plannerRelease`) is what it is held against.

Steps of one `generate`:

1. **Files**: `resolveProjectFiles` reads the tsconfig (`files`, `include`, `exclude`, `extends`, followed through relative paths and packages; JSONC) and keeps the TypeScript/JavaScript sources, or the files matching `options.scan`.
2. **Scan** the files for builder chains (`scanFiles`) and **derive keys** (`planKeysOf`). A key is `${kind}|${schema}|${relation}|${select}` where `kind` is `r` for reads and `w` for mutations followed by `.select()`, and `select` is the string as written, not normalised, exactly what the consumer's lookup builds. The planner request carries `normalizeSelect(select)` (whitespace removed outside double quotes), which is what postgrest-js sends. A bare `*` select has no entry (the consumer derives it from `SupabaseDatabase`). A chain that may live in several schemas gets a key per candidate schema; a relation missing from one of them is not an error. Pairs the scanner could not connect to a chain are planned speculatively and printed only when they plan; a select a helper applies to an rpc builder is paired with each function the file names, with the call variants (method and key set) observed for that function or, when none was, a `POST` with no keys. An RPC chain's key is `f|${schema}|${function}|${select}` (a bare `*` too: it dispatches the call) and carries neither the key set nor the method: those are the `calls` of the entry. An operand's key is the select's key plus `|${operand}`; an `.order()` column's key is `order|${operand key}`, which starts with `order|` where every other key starts with its kind (`r|`, `w|`, `f|`), so an order column never collides with a filter operand, whatever the column is named. The column of an order through a single literal `referencedTable` (or `foreignTable` when `referencedTable` is absent) is the embed's: its key is `order@${table}|${operand key}`, `table` being the embed path as written (`messages.channels` for a nested one). It can't be a root order key, which starts with `order|`. Both are planned too, with one id each in `keys` and in the cache: `call|${schema}|${function}|${select}|${JSON keys}|${method}` per call, `op|${operand key}` per relation operand and `rpcop|${operand key}|${JSON keys}|${method}` per call of an RPC operand.
3. **Schema**: acquired per `options.schema` (a snapshot is re-read on every run and watched; live sources are memoised per process and acquired again when `refresh.stamp` of the project's cache directory changes, which `refresh` does and, while a watch or a content mapper server runs, the schema change poller does when the database moved (see "Schema changes" above); the stamp is listed in `watchedFiles`). The schema id is the hash of the acquired schema.
4. **Plan** the keys the cache lacks with `planMany` (`GET` with `Accept-Profile` for `r`; `POST` with body `{}`, `Content-Profile` and `Prefer: return=representation` for `w`; an RPC call is `POST /rpc/fn` with the key set as a JSON body or, for `GET` and `HEAD`, as query parameters; an operand is the select plus `operand=is.null`; an order column is the select plus `order=<column>.asc` and `<column>=is.null`, so the planner checks the order's grammar and the column resolves; an embed's order column is the same with both parameters under the table, `<table>.order=<column>.asc` and `<table>.<column>=is.null`, and a related-order column of the embed (`channels(id)`) has no filter). An order column named like a query parameter the planner reads itself (`select`, `order`, `limit`, `offset`, `columns`, `on_conflict`, `and`, `or`, `not`) has no `<column>=is.null` either, which the planner would read as that parameter (`order=is.null` fails to parse as an order): its entry is the order-only verdict, which never rejects a column name, so the column is unchecked. A filter keeps its own. A planner failure becomes an `{ error }` entry (`CODE: message`, then `Hint: ...`), except a failure of a speculative pair, or a missing relation when the chain could be in several schemas, which are dropped. `HOST_*` failures are never cached, and neither is a run that has one, whether a key's plan or the `select=*` of a relation: the output reports it as 2003 and a later run plans it again.
5. **Print** `printSelects` + `printDatabase`, spliced by `printModule`.

`identity` is the hash of the schema id, the sorted `(key, entry digest)` pairs (what the planner answered, `null` for a plan that did not come back, not just the keys asked), `GENERATOR_REVISION`, the planner build, the options, and the emitted `text` and `diagnostics` (the database context and the emission decisions change the output without changing a key's entry): it changes when anything the text depends on changes, and only then. `watchedFiles` are the scanned files, the snapshot, and every tsconfig of the project's `extends` chain (the entry one included).

**Entries** (`printSelects`): a planned key is `{ row, sources, embeds }`: `row` has every source-backed leaf as the type of its column (the type the project declares for it, if any; the column's own nullability stays, and a view column traced to a base column takes the base column's type; `min` / `max` of a plain column return a value of the column, so they take it too), to-many embeds are arrays, a nullable embed is `| null`, spreads are merged into the parent per `outputs`; `sources` maps each output name to its column fact; `embeds` maps the dotted embed path to `{ path, outputs, join, cardinality }`, plus `rels` (the relation each path segment embeds, one name or a union per segment) where an alias makes it differ from `path`: a `referencedTable` names an embed by either.

```ts
'r|public|users|username, messages(id, channels(id))': {
  row: { username: string; messages: { id: number; channels: { id: number } }[] }
  sources: { username: 'username' }
  embeds: {
    messages: { path: ['messages']; outputs: [['messages']]; join: 'left'; cardinality: 'many' }
    'messages.channels': { path: ['messages', 'channels']; outputs: [['messages', 'channels']]; join: 'left'; cardinality: 'one' }
  }
}
```

A rejected key is `{ error: "PGRST200: Could not find a relationship ..." }`, which the consumer shows as the builder's error.

**Cache**: `<projectDir>/node_modules/.cache/postgrest-mapper/postgrest-mapper-<first 32 hex of the schema id>.json`, one file per schema: `{ format, generator, planner, plannerRelease, schema, context: { plans, traces, jsonSchemas, diagnostics }, entries: { [id]: { shape, degraded } | { call: { form, shape, rpc, returns, filters, degraded } } | { error, code } } }`. A run whose keys are all cached (`cache: 'hit'`) starts no planner and loads no schema; with some keys cached the run is `'partial'` and plans the rest. A stale, unreadable or differently-versioned file is a miss.

**RPC entries** (`printRpcEntry`): `{ calls: [...] }`, one call per (key set, method) the project sends, sorted. A function with one overload is dispatched by its signature, not by key set: the consumer takes the call whose `required` keys the argument object always sends and whose `allowed` keys include everything it may send, so the plan is the call of the required keys and the call of all the allowed ones (merged into one signature call per method when they agree), whatever the number of optional keys, plus a literal key set that falls outside that range. An overloaded function keeps one call per key set: the literal keys of the `args` object, plus every strict subset that drops only keys some overload takes as optional; an `args` that is not an object literal is planned per overload (required keys plus every subset of up to 6 optional ones). Overloads are the planner's to resolve: an ambiguous key set (`PGRST203`) or one no function takes (`PGRST202`) is a call `{ keys, method, error }`; a failure of a subset the project does not send is dropped. A function no candidate schema defines gets no entry (the consumer reports it). A POST to a function whose only overload is a lone unnamed `json`/`jsonb` parameter (the planner's body overload, which takes any object body; a second overload, even an unnamed one with a default value, could take a key set first) is one signature call with `required: never` and `allowed: string`, printed after the named calls: the consumer matches it for every key set of that method, so `{}` or a typed body needs no per-key-set plan. A call is `{ keys, method, form, row, source }` plus, for a projected select, `sources` and `embeds`: `form` is `'rows'` (a table, a composite or a scalar returned as a set), `'single-row'` or `'single-scalar'`; `row` comes from the plan's `shape`, and for a scalar from the function's return type (`routine.returnType`, which the planner reports untyped): `T | null` for one value, `T | null` per element of a set (a scalar set can hold NULL, and no function body is traced to prove otherwise), `null` for `void`. The root fields of a function's rows are nullable (`reason: 'function-rows'`) and typed by the column's own type, not its JSON Schema. `source` is the select-`*` plan of the same call (`never` for a scalar).

```ts
'f|public|function_returning_set_of_rows|username, messages(id)': {
  calls: [
    {
      keys: never
      method: 'POST'
      form: 'rows'
      row: { username: string | null; messages: { id: number }[] }
      source: { row: { ... }; sources: { ... } }
      sources: { username: 'username' }
      embeds: {
        messages: { path: ['messages']; outputs: [['messages']]; join: 'left'; cardinality: 'many' }
      }
    },
  ]
}
```

**Operands** (`printOperands`, `interface SupabaseOperands`): the key of every filter operand and every order column the scanner reports that is not a plain column of the row (the consumer reads those from the builder's row), planned as `select=<select>&<operand>=is.null` and typed from the planner's `filters`: `{ type, embed? }` (`type` is the type of the column the filter reaches, through views, or, when the project declares the column's `read` (see Column overrides), what a select of it returns: the declared `value` and nullability, so a filter takes the type the row has; `PgrstJson` / `PgrstJsonText` of it for a JSON path; `embed` is the embed path of the column), `{ type: unknown; embed: [...]; kind: 'embed' }` for a tested embed (`.not('channels', 'is', null)`; the builders accept only null tests on a name with `kind: 'embed'`), `{ error }` when the planner rejects the request. An order column's entry only says whether the planner accepts it, as an order: `{ ok: true }` or `{ error }` (a dotted path, an embed absent from the select, a to-many embed). Its column is not typed, and a root order column that names an embed's column is not checked for existence. The column of an embed's order (`order@${table}|` key) is: the planner rejects a table that is not an embedded resource of the select (PGRST108, which the server answers with too) and the `is.null` filter on `<table>.<column>` resolves the column. A column the catalog does not describe is not rejected, for an order of the root or of an embed: a computed field resolves (`blurb_message`), and the system columns (`ctid`, `xmin`, `xmax`, `cmin`, `cmax`, `tableoid`) and a computed field that returns a set (`function f returns a set`) stay `{ ok: true }`, as does a name that is an embed of the select: the filter then resolves to that embed, which says nothing about whether PostgreSQL can order by it. An RPC's entry is `{ calls: [{ keys, method, type, embed? } | { keys, method, error }] }` (`ok: true` in place of `type` for an order column), one per call of the chain. An operand through a `referencedTable` option has no entry: its key is never looked up. The operand of the rows of a function, of a computed field, and a JSON path over an `OUT` column or a column of the rows of a function resolve through the same leaf descriptors as the item of a select does, so they are typed as a select types them (the type the trace of the body found, or what the project declares of the column or of the function). A column neither the planner nor the select can resolve is `unknown`.

```ts
'r|public|messages|id, channels(id, slug)|channels.slug': { type: string; embed: ['channels'] }
```

## Planner host and database declarations

The acquire, plan, print pipeline for the `SupabaseDatabase` global (design v5 §5.1), run by `createGenerator` (see above). Pure and typed; I/O is injected.

```ts
const host = createPlannerHost() // { wasmPath?, loadTimeoutMs = 20000, planTimeoutMs = 2000, logger? }
await host.load(acquired)
await host.close()
```

**`createPlannerHost`** (`src/host/`) runs `@supabase/postgrest-planner` in a `worker_threads` worker, because the wasm runtime cannot be interrupted. Calls are serialised. A `load` over 20 s or a `plan` over 2 s terminates the worker; the next call starts a new one and reloads the cache from the inputs the host kept. `load(acquired)`, `plan(request)` and `planMany(requests)` never throw for planner failures: the result is the planner's own `PlannerError` value, or one with a `HOST_ERROR` code (`HOST_TIMEOUT`, `HOST_WORKER_FAILED` for a crash or a missing wasm, `HOST_NOT_LOADED`, `HOST_CLOSED`; `isHostFailure(result)` tells them from the planner's verdicts). `info()` returns the planner's build (`{ abi, ghc, postgrest: { version, tag, commit } }`) or a failure value. Every worker checks the wasm's ABI against `PLANNER_ABI` when it starts, so a wasm of another ABI fails `info`, `load` and `plan` with `HOST_WORKER_FAILED` and a message naming both ABIs. `wasmPath` defaults to the planner package's copy.

**The generator** (`src/generate/`) loads the schema into the host, plans `GET /<relation>?select=*` for every exposed relation (the printed `ResultShape` is `Row`), traces views for nullability, converts JSON Schema CHECKs, and calls the printer. Relations outside the PostgREST schema cache (partitions) are left out with an `info` note in the logger's debug trail; a planner that cannot start or load the schema is diagnostic 2003 with an empty module.

**Printer** (`src/printer/`): `printDatabase` returns the members of `interface SupabaseDatabase` per exposed schema, `printModule` wraps them in the declaration file (`Json` / `JsonIn`, `declare global`, `SupabasePgrstStatus`). `selects` and `operands` are the extension point for the select index: complete `interface SupabaseSelects { ... }` / `interface SupabaseOperands { ... }` text spliced verbatim into the same `declare global`.

- Every source column value is the catalog type of the column (the `Derived` type: its JSON Schema when a validated CHECK gives one, else the type of its Postgres type), the column's own nullability outside it. A view column traced to a base column uses the base column's type and the traced nullability. A declaration of `supabase.overrides.ts` replaces the catalog type, and a global in the consumer's program cannot: the declarations and the check file read the same catalog type.
- `Insert` requires a column only when it is `NOT NULL` with no default and no identity; generated columns, `GENERATED ALWAYS` identities and the columns of a view that are not a plain reference to a column of an updatable table (`pg_column_is_updatable`) are left out of `Insert` and `Update`, unless an `INSTEAD OF` trigger takes that statement: the trigger receives the whole row, so a computed column of the view is writable in the statement it takes. Views get `Insert` / `Update` when `pg_relation_is_updatable` says so or an `INSTEAD OF` trigger takes the statement (every column optional). A statement a trigger takes proves nothing from the view's query: the trigger receives `NEW` and answers with the row it returns, so each of its columns is typed by its own type and takes `null`, in `Insert` and `Update` and in the row the write answers with (`WriteRow`, and the `w|` entries of `SupabaseSelects`). One entry serves every mutation of the relation, so a view that a trigger takes `INSERT` or `UPDATE` of answers every mutation that way. A declaration of `nullable: false` for `insert` or `update` of such a column still applies, and the view keeps what its query proves for reads.
- `FactColumns`: plain columns that are not `json(b)`, composite or row types. `Relationships` come from the PostgREST schema dump (many-to-one and one-to-one children).
- Functions: `Args` / `Returns` with overloads as a union; arguments with a default are optional; trigger functions are left out.
- Type mapping (`tsTypeOf`, `src/printer/pg-types.ts`): `bool` is `boolean`; `int2` `int4` `int8` `float4` `float8` `numeric` are `number`; `text`, `varchar`, `bpchar`, `uuid`, `bytea`, the date and time types, `citext` and `vector` are `string`; `json` / `jsonb` are `Json` (`JsonIn` in function arguments); `void` is `undefined`; enums are label unions, composites objects with nullable attributes, a relation used as a type (a column, argument or return of a table's row type) a composite value with every attribute nullable (PostgreSQL enforces a table's constraints on its rows, not on standalone composite values, so it is not the table's `Row`), domains resolve to their base type; arrays append `[]` (non-null elements, one dimension: see Limits below); the elements of a set-returning scalar function are `T | null`; string literals (enum labels, names, planner messages) are escaped by one shared escaper (`src/printer/literal.ts`), so line breaks, U+2028 / U+2029, control characters and lone surrogates stay on one line and read back exact; anything else (ranges, `tsvector`, `inet`, ...) is `unknown`.

**Limits.** Array elements are typed non-null and one-dimensional: an `int4[]` column is `number[]`. PostgreSQL has no element-level `NOT NULL` and doesn't enforce the declared dimensions, so the same column can hold `{1,NULL}` or `{{1,2},{3,4}}`, and the catalog can't prove either away. When a column does hold null elements or nested arrays, state the row of the call with `.cast<T>()`: a declaration of `supabase.overrides.ts` must fit the type the database gives the column (see Column overrides), and `(number | null)[]` does not fit `number[]`.

## Column overrides

What the planner proves stays proven. What the database cannot prove (the shape of a `jsonb` column, a text column that holds one of a few words, the null of a view column no constraint speaks for) is stated by the project in a file the mapper reads, validates and lists apart from the proofs. Nothing is validated at runtime: a declaration is a claim about the data, and the type is the honest wire type under that claim.

```jsonc
// tsconfig.json, in the options of the content mapper entry (the CLI and the content mapper read the same option)
{ "overrides": "src/supabase.overrides.ts" }
```

The option is relative to the tsconfig. Without it the mapper looks for `supabase.overrides.ts` next to the tsconfig: no such file means no declarations, no check file and no manifest, and the file is watched either way, so creating it regenerates. A file the option names must exist (`3001` otherwise).

```ts
// src/supabase.overrides.ts: `Overrides` is the only export the mapper reads
export type Overrides = {
  columns: {
    'public.services.app_config': {
      read: { value: { region: 'eu' | 'us'; retries?: number }; nullable: false }
      insert: { value: { region: 'eu' | 'us'; retries?: number } }
      reason: 'the dashboard is the only writer, and it always sets a region'
    }
    'public.orders.note': {
      read: { value: 'gift' | 'rush' }
      update: { required: true }
      reason: 'the API enforces it'
    }
  }
}
```

- **The file** is read with the TypeScript parser and no type checker. A key is `'schema.relation.column'`, with a dot or a backslash inside a name escaped by a backslash (`public."a.b".c` is `'public.a\\.b.c'`, where a backslash in a TypeScript string is written twice, and `public.a.b.c` names no column); a dimension is `read` (`Row` and the rows of every planned select), `insert` or `update`. Per dimension: `value` (any type expression; the mapper never evaluates it), `nullable` (`false` removes the null the database cannot prove away; `true` only restates a nullable column and is listed as redundant) and, for `insert` and `update`, `required` (whether the key must be in the payload). `reason` is required, a literal, and is what the manifest lists. `nullable`, `required` and `reason` must be literals; a `value` may be any type, including one imported or declared in the same file. `embeds` and `functions` are the other two kinds of declaration (see Embed overrides and Function overrides).
- **Emission by reference.** The generated declarations do not copy a `value`: they refer to it, `import('./supabase.overrides.js').Overrides['columns']['public.services.app_config']['read']['value']` (NodeNext, relative to the generated file when it is written with `--out`, absolute for the content mapper). `Database[...]['Row' | 'Insert' | 'Update']` and the planned select rows are printed from one source of effective types. `nullable: false` removes only the null of the column: widening by filters and outer embeds, JSON path nulls, and the null a `min` or `max` has over no rows, still apply on top. A JSON shape that a `read` declares is walked by `->` and `->>` paths of a planned select; it does not constrain `Insert` or `Update`, which have their own dimension.
- **Writes to a view.** A `read` declaration is about what a read returns. A view that takes writes and does not enforce its own query (the views whose `WHERE` the tracer does not trust for a written row, see Writable views above) can hand a write back a row its query rejects, so the response of a mutation on it is typed without the `read` declarations of its columns: the Database lists `WriteRow` for such a view where it differs from `Row`, the planned write entries (`w|...`) are printed without them, JSON paths included, and the write builder reads its row and its bare `*` from it. A write to a table, or to a view that enforces its query, keeps them.
- **Validation** reports the code below, at the position of the declaration in the overrides file, and the generation fails without writing: a declaration that does not hold never reaches the types, nor does any other of the file (the printed module has none of its declarations while one has an error, and the content mapper serves that module, not an earlier one: an earlier module imports the live overrides file, which no longer says what it indexed).

| Code | Condition                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3001 | the overrides file cannot be read                                                                                                                                                                                                 |
| 3002 | a syntax error, no `Overrides` type, or a member that is not of the agreed form (a `nullable`, `required` or `reason` that is not a literal; a field a dimension does not have)                                                   |
| 3004 | the schema, relation or column does not exist (or the API does not serve it)                                                                                                                                                      |
| 3005 | `reason` is missing or empty                                                                                                                                                                                                      |
| 3006 | a write to a generated, `GENERATED ALWAYS` or non-updatable view column that no `INSTEAD OF` trigger takes, or `insert` / `update` on a relation without that statement                                                                                              |
| 3007 | `required: false` on a key the database requires in an insert (`NOT NULL`, no default)                                                                                                                                            |
| 3008 | conflicting claims: `nullable: true` on a column the database proves non-null, `nullable: false` on a view column, a field of the rows of a function or the result of a scalar function whose query makes it NULL whatever the data holds (`CASE ... ELSE NULL`, a `CASE` with no `ELSE`, a `NULL` constant, the nullable side of an outer join, a set-operation arm or a grouping set that adds one, or a strict operator over one of these), or the same column, dimension or section declared twice                                                                                            |
| 3009 | a `value` on the `read` of a database enum, which a read returns with every label                                                                                                                                                 |
| 3010 | warning: the declaration says what the database already says, or nothing at all: a `value` spelled as the type the database gives the place, a `nullable: true` that restates a nullable one (listed `redundant` in the manifest) |
| 3011 | an embed declaration names a relationship PostgREST does not offer between its `origin` and `target` through `via`                                                                                                                |
| 3012 | an embed declaration on a to-many relationship: its embed is an array that is never null                                                                                                                                          |
| 3013 | a `requires` path no planned select has: no `!inner` embed of that `target` through that `via` below the embed                                                                                                                    |
| 3014 | a `queries` entry that is not a planned select with an embed over the relationship                                                                                                                                                |
| 3015 | a function declaration whose key names no overload the API serves (the message lists the ones it does)                                                                                                                            |
| 3016 | an argument, or a column of the result, the overload does not have (or an `args` declaration of a computed field or relationship, which has none)                                                                                 |
| 3017 | `returns` in a form the result does not have: `fields` on a scalar, `value` or `nullable` on a table or a composite                                                                                                               |
| 3018 | an `args.variants` entry that names an argument the overload does not have, or leaves out a required one that another entry lists                                                                                                 |
| 3019 | a result declared for a function that returns `void`                                                                                                                                                                              |

`3003` is not issued: it refused a `functions` section before the file had one.

### Embed overrides

A to-one embed is nullable when the planner cannot prove the related row exists: a view on either side, a nullable key, a foreign key that is not validated, a descendant an `!inner` join needs. The data may say otherwise. An embed declaration is about a **relationship**, not a query: the foreign key (or computed relationship) `via` from `origin` to `target`. It applies to every planned select that embeds that relationship, so one declaration cannot be true for one consumer and false for another, and there are no claims for a single caller.

```ts
export type Overrides = {
  embeds: [
    {
      origin: 'public.posts'
      via: 'posts_editor_id_fkey'
      target: 'public.authors'
      nullable: false
      reason: 'the editors were backfilled: every post has one, whatever the NOT VALID foreign key promises'
    },
    {
      // an `!inner` descendant is a join that drops the parent row without it: list it, or the embed keeps its null
      origin: 'public.messages'
      via: 'messages_channel_id_fkey'
      target: 'public.channels'
      nullable: false
      reason: 'a channel always has its details row'
      requires: [{ via: 'channel_details_id_fkey'; target: 'public.channel_details' }]
      queries: ['r|public|messages|id, channel:channels(id, details:channel_details!inner(id))']
    },
    {
      // a computed relationship is named by the signature of its function: the `!inner` join below `organizations`
      // drops a project whose organization has no subscription row, and the declaration says there is none
      origin: 'public.projects'
      via: 'projects_organization_id_fkey'
      target: 'public.organizations'
      nullable: false
      reason: 'every organization has a subscription row'
      requires: [
        {
          via: 'public.billing_subscriptions(public.organizations)'
          target: 'public.billing_subscriptions'
        },
      ]
    },
  ]
}
```

- **Vocabulary.** `origin` and `target` are `'schema.relation'` (a view is a relation; a dot or a backslash inside a name is escaped by a backslash, as in a column key), `via` is the foreign key constraint or, for a computed relationship, the signature of its function (see below), `nullable: false` is the only claim (`nullable: true` is `3002`; a declaration without it declares nothing and is a `3010` warning), `reason` is required. `requires` lists the `!inner` descendants of the embed the declaration vouches for, each with its own `requires` (a chain of `!inner` joins is listed down to its end). `queries` narrows the declaration to some planned selects, by key (`r|public|<table>|<select>`, the select as written). The tuple is the only form: a declaration is a literal object, and two with the same relationship are `3008`.
- **What it removes.** The null the data decides: a view origin or target, a nullable key column, a foreign key that is not validated, an unproven `!inner` descendant, a one-to-one from the referenced side. **It never removes a null something else makes**: a filter on a dotted path (`.eq('channels.slug', ...)`), an embedded `limit` or `range`, the null of an outer embed the inner one hangs from, a mutation's embed, an embed spread into a nullable parent, a row of a function the trace of its body does not prove (see Limits). Those still apply on top, as nullability does for a column. Every embed over the relationship that stays null for such a reason is left alone, and if the declaration changes none of them it is reported (`3010`).
- **Computed relationships.** A computed relationship is written as the signature of its function, the way a function declaration names an overload: `public.billing_subscriptions(public.organizations)`, the function and the relation it takes the row of (a name that needs quotes keeps them, as the catalog writes it: `public."OrgPlans"(public.organizations)`), which is the `origin` of the relationship; `target` is the relation the function returns. The signature is the `via` of a declaration or of a `requires` entry, and the same rules hold for it. As the embed a declaration is about, the computed relationship must return a set of at most one row (`ROWS 1`): its embed is then an object that is null when the function returns no row, which is the data's to say. A function that returns a single composite (not a set) always yields one, a composite of NULLs when nothing matches: its embed is never null, only its fields are, and a declaration about it is `redundant` (`3010`). One that returns a set is to-many, `3012`. As a `requires` descendant, a computed relationship that returns a set is the existence the declaration vouches for, as a to-many foreign key is: the `!inner` join drops the parent row without a match, and the declaration says there is one. A signature no relationship has is `3004` as the embed, and one that relates other relations than the two named is `3011`, as for a constraint; in `requires` it is `3013`, checked against the planned selects like a constraint.
- **To-many is an error** (`3012`): the embed is an array, never null. A relationship that runs both ways between a relation and itself (a one-to-one on the same table) is `3011`: PostgREST needs a column hint to tell the directions apart, and a declaration has none. A self-referential many-to-one is fine: the declaration is about the to-one direction, whose identity (origin, `via`, target) the one-to-many twin shares.
- **Identity.** A declaration is the triple (`origin`, `via`, `target`). Two foreign keys between the same relations, a table and itself included (`lab_main_fkey` and `lab_parent_fkey`), are two declarations: `via` says which, and the other embed keeps its null. One key that runs both ways (a parent and its children) is one identity: the declaration is about the to-one direction, at every depth, and the to-many twin is untouched. The same constraint read through a view names the view as `origin` or `target`, so it is another declaration (a `via` that relates other relations than the two named is `3011`, with the pair it does relate in the message).
- **Warnings** (`3010`, found once the printer ran, `redundant` in the manifest when the planner proves every embed it reaches): the declaration is not used by any planned select, says what the planner already proves, or changes no embed.
- **Limits.** Spreads (`...rel(col)`) are untouched: a spread's nullability is its parent's. An embed of the rows of a function (an rpc, or a computed relationship that returns a set) follows a declaration only where the trace of the function's body shows its rows are the rows of the relationship's table with the key column passed through and no NULL added by the query (an outer join, a set operation); below a body that is not traced, or whose trace does not show that of the key column, it keeps its null. An embed below a to-many parent follows a declaration like any other, and one below an embedded `limit` or filter stays as the planner types it. No `value`: an embed has no type to declare, so the check file asserts nothing for it. `requires` and `queries` are checked against the planned selects, so a declaration is validated when a select exists for it (`3013`, `3014`).

- **The check file**, `supabase.overrides.check.ts` next to the overrides file, asserts each declared `value` against the type the database gives the column (a function's result, column of a result or argument: the type of the catalog), one assertion per claim: a string union must extend `string`; the value of a JSON column must be a JSON document (properties, optionality, unions and arrays are inspected; a nested `any`, function or class instance is refused, and so is a nested `unknown` in an insert or an update, which store the value; in a read a nested `unknown` is accepted, for every JSON value is one, so `{ [key: string]: unknown }` says no more than the database does; an interface without an index signature is accepted; a value nested past twelve levels cannot be inspected, so it is refused). A violation is a `tsc` error in the program that includes the file, whose message names the declaration. **Add the file to the `include` of the project's tsconfig**: a declaration the program does not check is not reported. It is a `.ts` file on purpose: declaration files are skipped by `skipLibCheck`. The content mapper checks the same assertions inside its own module, where the errors surface at the index file.
- **The manifest**, `supabase.overrides.manifest.json`, is deterministic and small: the generator revision, the `schemaInputFingerprint` of the schema the declarations were validated against, the fingerprint of the overrides file, the proofs (`columns`: the view columns the tracer proved non-null; `embeds`: the to-one embeds the generation proved present, by relationship; `routines`: the overloads whose scalar result is proven never NULL, by signature; each with its basis), the claims (`kind: 'column'`: key, dimension, the fields declared, reason, `redundant`, and where each was applied: the relations and planned selects it changed; `kind: 'embed'`: the relationship, `requires` and `queries` as written, reason, `redundant`, and `applied`: each select and embed path it made present; `kind: 'function'`: the overload by signature, the dimension (`returns` or `args`), what it declares, reason, `redundant`, and `applied`: the `Returns` or `Args` of the database member and the planned selects it changed), and coverage counts (the relations, proofs, claims, redundant claims and applications, the calls the scanner classified by kind (`speculative-select`, `unconnected-select`, ...), and the speculative pairings that were planned). It is a sidecar outside the TypeScript program: nothing imports it.
- **Staleness.** `generate --check` fails when the declarations, the check file or the manifest would change (the overrides file edited, the schema changed, the generator revision changed), and `generate` and `refresh` write the three together. When the overrides file is deleted, or the `overrides` option names another file, the check file and manifest of the old one are stale too: `--check` fails on them and `generate` and `refresh` remove them, but only a file the generator provably wrote (the header of a check file, the shape of a manifest) for an overrides file that no longer exists, next to the tsconfig, next to the overrides file looked for, or next to a check file the project includes (where a moved overrides file left its own). A file that merely looks like one, and the sidecars of an overrides file that is still there, are left alone. The fingerprint of the overrides file is part of the identity of a run, so the content mapper and `--watch` pick an edit up. Stale declarations are not harmless: a removed key leaves `any` behind under `skipLibCheck`, which is why the check is part of `--check`.

### Function overrides

A function result is `T | null` unless the tracer proved the function never returns NULL, and its arguments are the types of the catalog. What the signature cannot say (the shape of a json document, a column of a `RETURNS TABLE` that is never null, an argument that only takes a few words, the key sets a call may carry) is stated by the project in the same file. A declaration is about one **overload**, named the way the catalog names it: `schema.name(argument types)`, with no space after a comma, a composite argument as `schema.relation`, and a name that needs quotes quoted (`public."OrgPlans"(public.organizations)`). `find_posts(text)` and `find_posts(bigint,public.post_status)` are two declarations, and a key that names no overload the API serves is `3015`, with the ones it does serve in the message.

```ts
export type Overrides = {
  functions: {
    // a scalar that is never null
    'public.author_post_count(bigint)': {
      returns: { nullable: false }
      reason: 'a count is a number'
    }
    // a json document with a known shape
    'public.settings(text)': {
      returns: { value: { theme: 'light' | 'dark'; seats: number } }
      reason: 'the dashboard is the only writer'
    }
    // the columns of a RETURNS TABLE, an OUT list or a SETOF composite, by name
    'public.plan_of(text)': {
      returns: { fields: { plan: { value: 'free' | 'pro'; nullable: false } } }
      reason: 'a plan is a column with a check constraint the function does not keep'
    }
    // the arguments: a narrower type, and the combinations a call may carry
    'public.find_accounts(text,text,text)': {
      args: {
        fields: { owner: { value: 'ada' | 'bob' } }
        variants: [['search', 'in_plan'], []]
      }
      reason: 'a plan is only searched together with a word'
    }
  }
}
```

- **Vocabulary.** A result that is one value (a scalar, an array, an anonymous `record`, or each element of a set of them) takes `nullable` and `value`: a type for the scalar or the json document, or a declared object shape for the `record`. A result that has columns (`RETURNS TABLE`, `OUT` parameters, `SETOF` a composite type) takes `fields`, one entry per column with its own `value` and `nullable`; the other form is `3017`. `args` takes `fields`, one entry per argument with a `value` (it must stay assignable to the catalog type, which the check file asserts), and `variants`, a list of the keys a call carries of the arguments the list names. `nullable: true` is accepted as an acknowledgement that a call or column can be null (a `3010` warning where it says what the generator already says, `3008` where the generator proves the call never returns NULL). `reason` is required for the whole signature; `nullable`, `variants` and `reason` are literals and a `value` is any type, emitted by reference like a column's.
- **What a `returns` claim removes.** The null the data decides, never one the call adds. `nullable: false` on a scalar vouches for the call as a whole, including the NULL a SQL function gives when it finds no row. On a column it removes the null of the column, not the null of a row a function can return as a whole (a function returning one composite, not a set, keeps it: the claim is a `3010` warning). A claim the proof already makes (a scalar the tracer found never NULL) is `3010` and `redundant` in the manifest: a claim never weakens a proof, and a column the tracer proves non-null stays so.
- **Propagation.** One source prints it everywhere the function result is typed: `Database[schema]['Functions'][name]['Returns']` and `['Args']`, the data of a planned call, its `.select()` projection, and the rows of a computed relationship or a set-returning embed (`users(username, get_messages(id, message))`). A scalar function read as a field of a table (`select('id, excerpt')`) takes the `value` and `nullable: false` of its `returns`, and so does a `->` or `->>` of it; a `min`/`max` of it takes its `value`, and keeps the null an aggregate over no rows has. A `->`, `->>` or `min`/`max` of a column of the rows of a function walks the value the claims give the column (the function's, then the stored column's); a column the trace of the function's body could not tie to a stored column is walked only when its `value` is declared, as the catalog has no type for it. A claim of a column of the function wins over a claim of the stored column it comes from, per dimension: its `value` is the type, and the null goes when either says `nullable: false`; a field whose null the body's query makes (the column of the nullable side of an outer join, a `NULL` constant) is not declarable, and `nullable: false` on it is refused (3008). A claim of an exposed view column reaches a function that returns the rows of that view only when the trace of its body read the column through that view and returned it unchanged: a body that reads the table below the view, or another view over it, returns rows the view's query need not hold for, and gets only what the claims of the stored column say. A view column that is an expression of a stored column is reached the same way, with its `value` and its `nullable: false`: the trace of the body is repeated with every column of the views it read assumed non-null, and the column loses the null only when that makes it non-null, so the null a view column has of its own goes with the claim and the null the query adds (an outer join, a set operation) stays. The claim of a stored column does not reach it that way: that still needs the stored column's null to be the only one. A function that computes the column keeps its null.
- **Variants.** The arguments a variant list names (the union of its keys) are the ones it is about. Each variant is one member of the union of `Args`: the keys it lists are required, the other arguments it is about are `never`, and the arguments no variant names are what the catalog says (`variants: [['search', 'in_plan'], []]` takes both or neither, and leaves the rest of the arguments free). An empty variant is the call that carries none of them. A call that fits no member is refused by the type checker. A variant cannot leave out an argument the overload requires and another variant lists, and cannot name one the overload does not have (`3018`). A list of every combination restricts nothing and is a `3010` warning. Without `variants` any subset of the optional arguments is a call. A function whose one parameter is unnamed and json or jsonb takes the request body, which is not an argument a declaration can name: a `value` or a variant key `''` for it is refused (`3016`, `3018`), and nothing of that declaration is applied.
- **Limits.** A function that returns `void` takes no result declaration (`3019`). A function can be named only when the API serves it: as a call, or as a computed field or relationship of a relation (its one argument that has no default is the row type), named or not (`create function excerpt(posts)`). The second kind is not a call, so it has no `Args` and an `args` declaration of it is `3016`.

## CLI

`postgrest-mapper` (`bin/postgrest-mapper.cjs`) is a thin front end: it parses arguments, builds the injected dependencies, calls a library operation and presents its structured result. `runCli(argv, { stdout, stderr, fs?, env?, cwd?, deps?, signal?, watch?, mtime?, debounceMs?, version? })` (`src/cli/`) is the whole program and resolves to the exit code (0 success, 1 failure, 2 usage error), so it runs in-process in tests.

The operations are library functions (`src/operations/`, exported from the package) with injected I/O (`deps`: `fs`-like `OperationFs`, `exec`, `schema` options including `timeoutMs`, `createHost`, `logger`; `watch`, `mtime` and `clock` for the watch loop) and structured results; they throw `OperationError` (`code`: `config-unreadable`, `config-invalid`, `no-mapper-entry`, `edit-failed`, `planner-unavailable`, `invalid-input`) for what is not a diagnostic:

- `generate(deps, input?) -> GenerateResult` (`text`, `diagnostics` with file, line and column, `warnings`, `watchedFiles`, `cache`, `identity`), `write(deps, { out, ...input }) -> WriteResult` (`+ out, changed`), `check(deps, { out, ...input }) -> CheckResult` (`status`: `up-to-date`, `missing`, `stale`, `failed`; `drift`).
- `watch(deps, input, { debounceMs?, signal?, onEvent }) -> Promise<void>` runs `write` again when a dependency changes (`WatchEvent`: `run` with the `WriteResult`, or `error`), through `watchLoop`.
- `refresh(deps, { out?, ...input }) -> RefreshResult` clears the cache and touches the refresh stamp, then regenerates.
- `init(deps, { project?, out?, snapshot?, generate?, scripts? }) -> InitResult` (`changes`: the files created or edited; `producer`: which of the content mapper and the generated file supplies the declarations, and why; `snapshot`, `generate` and `scripts`: what each step did, or why it was skipped), `snapshot(deps, input) -> SnapshotResult`.

```sh
postgrest-mapper generate --project tsconfig.json --out src/supabase.types.d.ts [--check | --watch]
postgrest-mapper print --project tsconfig.json
postgrest-mapper refresh --project tsconfig.json [--out src/supabase.types.d.ts]
postgrest-mapper init --project tsconfig.json [--out src/supabase.types.d.ts] [--skip-snapshot] [--skip-generate] [--skip-scripts]
postgrest-mapper snapshot --out supabase/postgrest-schema.json [--check] [--workdir dir] [--schema-source postgrest --db-url-env NAME]
```

- The mapper options come from the tsconfig's `contentMappers` entry for `.pgrst-index`; `--schema-source`, `--snapshot` and `--db-url-env` replace the matching part of its `schema` option. Diagnostics print as `file:line:col code message` (option problems at the value in the tsconfig) and exit 1; nothing is written then.
- `generate --check` never writes and prints the first differing lines when the file is stale. `--watch` regenerates (debounced) when a scanned file, the snapshot or the tsconfig changes, and stops on SIGINT. It watches the directories of those files without recursing, so a file in a new directory is picked up at the next run. A file edited while a generation was running, before its directory was watched, is caught by its modification time and regenerates.
- `init` sets a project up: it adds the `contentMappers` entry for `.pgrst-index` (the PostgREST line is the planner's; `schema.source` is `supabase-local` when a `supabase/config.toml` is found upwards from the project, a snapshot at `supabase/postgrest-schema.json` otherwise: write it with `snapshot`) and, in `content-mapper` mode only, creates the index stub `src/supabase.pgrst-index` (whether or not the entry is new) and adds it to the tsconfig's `include` (or `files`). When the project depends on `@supabase/supabase-js`, the entry gets `importFrom: "@supabase/supabase-js"`. It edits the text in place, so comments and formatting stay (a new property is inserted in the style of the neighbouring ones); a second run changes nothing and never overwrites the index file. Exactly one producer of the global declarations is visible to the project, chosen from the `typescript` package that resolves from the project (through `node_modules` upwards):
  - TypeScript 7.1 or later: the content mapper is the producer. No declaration file is included in the tsconfig or generated, because the index file and a generated file would declare the same globals and disagree after a schema change (TS2717). A declaration file that already exists (from an earlier `init`, or a project that moved to 7.1) is reported, with its `include` or `types` entry, as something to delete: `init` never deletes it. The only script it adds is `postgrest:snapshot`: there is no watch to run and no file to check, because every `tsc --runExternalCode` run reads the schema again.
  - Older TypeScript, no TypeScript found, or a `deno.json(c)` beside the tsconfig (Deno has no content mappers): the generated file is the producer. It goes to `include` (or `files`) and, for Deno, to `compilerOptions.types` of the `deno.json(c)`, and the `contentMappers` entry only holds the options the CLI reads (older compilers ignore it). `init` then leaves a working setup: with `supabase-local` it writes `supabase/postgrest-schema.json` from the running stack (the tsconfig keeps the live source, so development polls the database), generates the declaration file once, and adds the scripts that are missing to the nearest `package.json` (existing ones are never rewritten, its indentation is kept, paths are relative to it, `--project` is added only for a tsconfig that is not `tsconfig.json` beside it): `postgrest:watch` (`generate --watch`), `postgrest:check` (`generate --check --snapshot supabase/postgrest-schema.json`: CI reads the committed snapshot and needs no database) and `postgrest:snapshot` (`snapshot --out supabase/postgrest-schema.json`, with `--workdir` when the `supabase/config.toml` is not beside the `package.json`; run it after each migration and commit the file). With a snapshot source only the first two exist, both `generate ... --check`/`--watch` on the configured snapshot.

  `InitResult.producer` names the mode (`content-mapper` or `generated-file`), why, and the `stale` declaration file to delete. A step that cannot run (the stack is down, there is no snapshot yet, no `package.json`) is reported as skipped, never as a failure, and `init` says `already set up` only when nothing changed and no snapshot or generate step was skipped (otherwise it prints the reasons and the next steps); `--skip-snapshot`, `--skip-generate` and `--skip-scripts` switch a step off. The scripts call the `postgrest-mapper` binary, so the package has to be a dependency of the project: `pnpm add -D @supabase/postgrest-mapper`, then `pnpm exec postgrest-mapper init`. `init` has no switch between the producers. To use the generated file on TypeScript 7.1 (CI, or an editor that can't enable external code), move the `contentMappers` entry to a tsconfig only the CLI reads (TypeScript 7.1 refuses the entry without `--runExternalCode`, TS18068), for example a `tsconfig.pgrst.json` extending `tsconfig.json`; delete the index file and its `include` (or `files`) entry, run `generate --project tsconfig.pgrst.json --out <file.d.ts>` and include that file: with both producers present, TypeScript reports TS2717. From then on every command that reads the entry (`generate`, with `--watch` or `--check`, `refresh`, and the package scripts that run them) takes `--project tsconfig.pgrst.json`, and the `unplanned` option is edited in that file's entry: `tsconfig.json` no longer has one.

- `refresh` removes `node_modules/.cache/postgrest-mapper` of the project, touches `refresh.stamp` there and regenerates. A live schema is acquired once per process, but the stamp is one of the generated module's dependencies: a watch or a content mapper server running elsewhere sees it change and acquires the schema again. After a migration `refresh` is no longer needed while one of them runs (they poll the database and write the stamp themselves); it stays for the plan cache, for a poll that is turned off, and for one-shot use.
- The CLI threads no schema options of its own, so there is no `--timeout` flag; `deps.schema.timeoutMs` reaches `generate`, `write`, `check`, `watch`, `refresh` and `snapshot` through the operations' `deps`.
- Limits of `init`: it reads the `include` and `files` a tsconfig inherits, not an inherited `exclude`, so a base `exclude` that covers the index or the generated file still hides it (remove the file from that `exclude`). The scripts put a path with other characters than letters, digits and `@%+=:,./-` in double quotes, where a `$` or a backtick is still expanded by the shell: edit those scripts by hand. In content-mapper mode there is no `postgrest:check`: CI runs `tsc --runExternalCode`, which reads the schema the entry names, so a `supabase-local` entry needs the stack in CI.

## Node

Compiled to CommonJS like the planner. `oxc-parser` and `@supabase/pg-parser` load ESM (the latter through its wasm loader), so the CJS build relies on `require(esm)` (Node `^20.19.0 || >=22.12.0`). Jest cannot do that itself: `test/support/oxc-parser.cjs` and `test/support/pg-parser.cjs` map the imports to Node's real `require`.

## Development

```sh
pnpm nx build postgrest-mapper
pnpm nx test postgrest-mapper
```

`test/method-drift.test.ts` reads the postgrest-js builder sources and fails when the scanner's method lists drift from the builders' column-taking methods.
