/**
 * Everything the planner and the mapper need to know about a database, and where it comes from (design v3 §4.2).
 *
 * All I/O is injected (`SchemaDeps`), so the same functions run under the CLI, the content mapper and tests.
 */

import type {
  SupplementaryComposite,
  SupplementaryForeignKey as PlannerForeignKey,
  SupplementaryFunction as PlannerSupplementaryFunction,
  SupplementaryAggregate,
  SupplementaryCast,
  SupplementaryImplicitCast,
  SupplementaryType,
} from '@supabase/postgrest-planner'
import type { CatalogForeignKey } from '../tracer/types'

// ---------------------------------------------------------------------------------------------------------------
// Supplementary catalog
// ---------------------------------------------------------------------------------------------------------------

/** `supplementary.format` and the snapshot's `supplementaryFormat`. */
export const SUPPLEMENTARY_FORMAT = 1

/** `pg_class.relkind` of the relations the catalog describes. */
export type RelationKind = 'r' | 'v' | 'm' | 'p' | 'f'

export interface SupplementaryColumn {
  name: string
  attnum: number
  /** `format_type`, schema qualified for every type outside `pg_catalog` */
  type: string
  /** `pg_attribute.attnotnull` */
  notNull: boolean
  /** `pg_attribute.atthasdef`: a DEFAULT or a generated expression (an identity column has neither: see `identity`) */
  hasDefault: boolean
  identity: 'always' | 'by default' | null
  generated: 'stored' | 'virtual' | null
  /**
   * `pg_column_is_updatable` (triggers not counted, as for the relation's `updatable`): a column of a table, or one a
   * view passes through from a column of an updatable table. A view's computed column is not
   */
  updatable: boolean
}

export interface SupplementaryRelation {
  schema: string
  name: string
  kind: RelationKind
  /** `format_type` of the relation's row type: how a function taking a row of it spells the argument */
  rowType: string
  columns: SupplementaryColumn[]
  /** `pg_get_viewdef` of a view or materialized view, with every relation schema qualified */
  viewDefinition: string | null
  /**
   * `pg_relation_is_updatable`: which statements the relation accepts (views: automatically updatable), but for a statement
   * PostgreSQL refuses outright: a view whose only INSTEAD rule for it is conditional (no unconditional rule and no
   * INSTEAD OF trigger beside it) does not rewrite the statement to the table below, whatever the row holds
   */
  updatable: { insert: boolean; update: boolean; delete: boolean }
  /**
   * The view was created `WITH [LOCAL | CASCADED] CHECK OPTION` (`reloptions`): a write that its WHERE rejects fails.
   * `local` enforces the view's own predicate alone, `cascaded` those of every view below it as well
   */
  checkOption: 'local' | 'cascaded' | null
  /** The relation has an INSTEAD OF trigger for the statement that fires in a normal session (not a disabled or replica-only one): `updatable` does not count triggers */
  insteadTriggers: { insert: boolean; update: boolean }
  /**
   * A relation the view selects from, transitively, has such a trigger: the write to the view is rewritten to a write
   * to that relation, and the trigger takes it. What the view answers with is then the row the trigger returns, which
   * the queries of the views below say nothing of; the CHECK OPTION of the view itself is still checked against it.
   */
  insteadTriggersBelow: { insert: boolean; update: boolean }
  /**
   * The relation has an INSTEAD rule (other than `_RETURN`) for the statement that fires in a normal session (not a
   * disabled or replica-only one), conditional or not. A rule takes the statement before any view is rewritten, and
   * answers it with the RETURNING list it was written with, which says nothing of what the relation reads or stores. A
   * conditional rule counts: whether it takes a given row is not known. Not the only rule of a view for the statement when
   * the rule is conditional and no unconditional rule or INSTEAD OF trigger is beside it: PostgreSQL refuses the statement,
   * and nothing takes it
   */
  insteadRules: { insert: boolean; update: boolean; delete: boolean }
  /**
   * A relation the view selects from, through the views the statement to it is rewritten through, has such a rule: the
   * rule takes the statement, and the view answers with what it returns. For an INSERT or an UPDATE PostgreSQL then ignores
   * every check option of the query, the view's own too (an `INSTEAD OF` trigger below does not)
   */
  insteadRulesBelow: { insert: boolean; update: boolean; delete: boolean }
  /** `pg_class.relrowsecurity`: a policy can hide a row of the table from the role that reads it */
  rowSecurity: boolean
  /**
   * The foreign keys of a table that every row of it satisfies as a statement sees it: validated and not deferrable.
   * Empty for any other relation, and for a table with children by inheritance, whose scan also returns rows the key
   * was never checked on (a foreign key is not inherited).
   */
  enforcedKeys: CatalogForeignKey[]
}

/** An input argument of a routine: `inout` is `INOUT`, `variadic` the `VARIADIC` array (OUT columns are `outColumns`) */
export type RoutineArgMode = 'in' | 'inout' | 'variadic'

/** How a routine declares a column of its result: `OUT`, `INOUT` (also an input) or one of `RETURNS TABLE` */
export type RoutineOutMode = 'out' | 'inout' | 'table'

/** One declared output column of a routine, in the order of `pg_proc.proallargtypes` */
export interface RoutineOutColumn {
  name: string
  type: string
  /**
   * How the routine declares it (`pg_proc.proargmodes`). Absent from a snapshot taken before the mapper kept it: the mode
   * of such a column is not known
   */
  mode?: RoutineOutMode
}

export interface SupplementaryFunction {
  schema: string
  name: string
  /**
   * The identity of the overload as the server writes it, `p.oid::regprocedure::text` under an empty `search_path`:
   * `schema.name(argument types)`, quoted where the server quotes (a keyword among them)
   */
  signature: string
  argTypes: string[]
  /** `pg_proc.provolatile`: `i`, `s` or `v` */
  volatility: string
  /** `pg_proc.pronargdefaults`: how many of the trailing input arguments have a default */
  defaults: number
  returns: {
    kind: 'scalar' | 'composite'
    setof: boolean
    type: string
    /**
     * `pg_type.typtype` of the declared result type: `b` base, `d` domain (a chain of any length), `c` composite, `e` enum,
     * `p` pseudo (`void`, `record`, `anyelement`), `r` range, `m` multirange. Absent from a snapshot taken before the
     * mapper kept it
     */
    typtype?: string
  }
  outColumns: RoutineOutColumn[] | null
  /** `pg_language.lanname` */
  language: string
  /** `prosrc` of a `LANGUAGE sql` function (null for other languages and for `BEGIN ATOMIC` bodies) */
  source: string | null
  /** Names of the input arguments, aligned with `argTypes` (`''` for an unnamed one); null when none is named */
  argNames: string[] | null
  /** The mode of every input argument, aligned with `argTypes` (`pg_proc.proargmodes`; an OUT or TABLE column is no input) */
  argModes: RoutineArgMode[]
  /**
   * Whether the default of every input argument is the NULL constant (`NULL`, `NULL::integer`), aligned with `argTypes`;
   * false for an argument without a default. The catalog counts the defaults (`defaults`) and spells them as text
   * (`pg_get_function_arg_default`): a call that leaves out such an argument sends NULL
   */
  nullDefaults: boolean[]
  /** `pg_proc.proisstrict`: the function returns null without running when an argument is null */
  strict: boolean
  /**
   * How many other `pg_proc` entries of any kind (functions, procedures, aggregates, window functions, members of an
   * extension) have the schema and name of this function, whatever the filter that lists the exposed functions (mapper-only).
   * A call by that name may resolve to one of them, or be ambiguous between them. Absent from a snapshot taken before the
   * mapper kept it: only the siblings among the listed functions are known
   */
  siblings?: number
  /**
   * The value of the function's own `SET search_path` (`proconfig`), as PostgreSQL stores it: identifiers separated by
   * commas, quoted where needed. null when the function sets none and runs along the search path of the request.
   */
  searchPath: string | null
}

/** A schema-qualified operator or function name, for the definitions outside `pg_catalog` that may shadow a builtin one */
export interface SupplementaryName {
  schema: string
  name: string
}

/**
 * An operator outside `pg_catalog` (mapper-only). Of an `=` the operand types as `format_type` spells them, `left` and
 * `right`: absent for a polymorphic type, which fits any operand, and absent for an operator acquired before they were.
 */
export interface SupplementaryOperator extends SupplementaryName {
  left?: string
  right?: string
}

/** The planner's view of a function (a computed-field candidate): the mapper-only keys are not read for these. */
export type SupplementarySearchPathFunction = PlannerSupplementaryFunction

export type {
  SupplementaryAggregate,
  SupplementaryCast,
  SupplementaryImplicitCast,
  SupplementaryType,
}

export interface SupplementaryEnum {
  schema: string
  name: string
  /** In sort order */
  labels: string[]
}

/** A CHECK constraint that mentions `jsonb_matches_schema` or `json_matches_schema`. */
export interface SupplementaryJsonSchemaCheck {
  schema: string
  table: string
  constraint: string
  /** `pg_get_constraintdef`, for example `CHECK (extensions.jsonb_matches_schema('{...}'::json, data))` */
  definition: string
  /** Constrained columns (`conkey`) in order */
  columns: string[]
  /** `convalidated`: only a validated constraint proves anything about the rows already stored */
  validated: boolean
}

/**
 * A foreign key as the catalog lists it. `comparable` (every pair is compared by the `pg_catalog` equality of the columns'
 * one shared type, see `SUPPLEMENTARY_SQL`) is shared with the planner, whose load reads it with `validated` (a key
 * proves an embed only when both are `true`). `columns` and `referencedColumns` are mapper-only. A snapshot taken before
 * `comparable` was acquired has none, and proves nothing: absent evidence is the conservative one.
 */
export interface SupplementaryForeignKey extends PlannerForeignKey {
  columns?: string[]
  referencedColumns?: string[]
  comparable?: boolean
}

/**
 * Whether the foreign key proves that every row of its table finds the row it names, under the ordinary `=` that a join
 * of its columns uses: validated, and compared by the equality of its columns' one shared type. The planner reads the
 * same fact (its load keeps `validated` for such a key only) and alone decides whether the request side may use it at
 * all (`db-extra-search-path`, hoisted `search_path`): a printer asks `provesMatch` of the base key of a view embed the
 * planner has already allowed it to restore. A flag that is not exactly `true` is no evidence.
 */
export const provesMatch = (key: SupplementaryForeignKey): boolean =>
  key.validated === true && key.comparable === true

/**
 * The supplementary catalog: the planner's format-1 document plus keys only the mapper reads. The planner ignores
 * unknown keys at every level, so the whole document is passed to it unchanged.
 *
 * Planner-only sections (the printers do not read them): `schemas`, the schemas the catalog covers (the exposed ones
 * plus `db-extra-search-path`, `pg_catalog` excluded); `searchPathFunctions`, the functions of the covered schemas
 * that are not exposed (a computed field is looked up along the request's search path), plus the members of an
 * extension of any covered schema that take one row type or have OUT columns (`functions` leaves extension members
 * out); `types`, every user type (domain, enum, composite, range...) and array type of the covered schemas, used
 * or not, so a cast name resolves against the whole path; `casts`, every `pg_cast` row with a side outside `pg_catalog`, which tells the planner whether
 * a cast from a user type runs a function; `aggregates`, the aggregates named like a builtin one (`count`, `sum`, `avg`,
 * `min`, `max`) and `implicitCasts`, the implicit casts into the argument types of those and of the same-named
 * functions, which tell the planner whether a builtin aggregate is still the one PostgreSQL calls.
 *
 * Scope: `relations`, `composites`, `foreignKeys`, `functions` and `enums` cover exactly the exposed schemas
 * (`db-schemas`). `referencedRelations` adds the relations OUTSIDE them that an exposed view (transitively) selects
 * from, which is all the view tracer needs to follow a view into a private schema; `referencedForeignKeys` are the
 * foreign keys of those relations. `inheritanceParents` and `referencedInheritanceParents` list the tables of either set that
 * have children by ordinary inheritance (`INHERITS`, not partitions). A relation that only a function
 * body mentions is not tracked (Postgres records no dependency for a SQL function body), so the tracer treats it as
 * unknown and its columns as nullable. `pg_catalog`, `information_schema` and `pg_toast` are never included.
 */
export interface Supplementary {
  format: 1
  composites: SupplementaryComposite[]
  foreignKeys: SupplementaryForeignKey[]
  /** The foreign keys of `referencedRelations`: a view extends the key of a base table that is not exposed */
  referencedForeignKeys: SupplementaryForeignKey[]
  /** The tables of the exposed schemas with children by ordinary inheritance: a foreign key is not inherited */
  inheritanceParents: SupplementaryName[]
  /** The same for `referencedRelations`: a view's base table can be one */
  referencedInheritanceParents: SupplementaryName[]
  relations: SupplementaryRelation[]
  functions: SupplementaryFunction[]
  schemas: string[]
  searchPathFunctions: SupplementarySearchPathFunction[]
  types: SupplementaryType[]
  casts: SupplementaryCast[]
  aggregates: SupplementaryAggregate[]
  implicitCasts: SupplementaryImplicitCast[]
  referencedRelations: SupplementaryRelation[]
  /**
   * The operators outside `pg_catalog`, by schema and name (mapper-only): an unqualified operator of a function body may
   * resolve to one of them rather than the builtin operator.
   */
  userOperators: SupplementaryOperator[]
  /** The functions and aggregates outside `pg_catalog` named like an aggregate the tracer proves something about (mapper-only) */
  userFunctions: SupplementaryName[]
  enums: SupplementaryEnum[]
  /**
   * The enums an exposed relation or function refers to from a schema that is not exposed (mapper-only), directly, as
   * the element of an array or through a domain: `auth.action[]` as an argument of a public function. Their schema is
   * no part of the API, so they are never in `enums`; the printer keeps them in a private dictionary.
   */
  referencedEnums: SupplementaryEnum[]
  /**
   * The types an exposed relation or function reaches, where `types` does not list them (mapper-only): in a schema the
   * catalog does not cover, of every kind but an enum (`referencedEnums`), the end of a domain chain among them. A domain
   * of a covered schema is a root of the reach: its chain is followed whether an exposed object names it or not, so a
   * domain over a private citext, composite or range type resolves (a type the catalog does not list is unread).
   */
  referencedTypes: SupplementaryType[]
  /**
   * The names of the types of `pg_catalog` (`pg_type.typname`, array types as `_name`) (mapper-only): the tracer tells a
   * type `pg_catalog` owns from an application type of a lookalike name (`pg_tag`, `_void`) by this list, not by the
   * spelling.
   */
  catalogTypes: string[]
  jsonSchemaChecks: SupplementaryJsonSchemaCheck[]
}

// ---------------------------------------------------------------------------------------------------------------
// Acquisition
// ---------------------------------------------------------------------------------------------------------------

/** What `acquireSchema` returns: everything `loadPlanner(...).load(...)` and the mapper need. */
export interface AcquiredSchema {
  /** `postgrest --dump-schema` as canonical compact JSON text (keys sorted), the planner's `schema` input */
  dump: string
  /** `postgrest --dump-config` as an object, credentials removed (see `redactConfig`), the planner's `config` input */
  config: Record<string, unknown>
  /** `server_version_num` of the database, for example `170011` */
  pgVersionNum: number
  /** PostgREST release, for example `16.8` */
  postgrestVersion: string
  /** Build commit when the binary reports one */
  postgrestCommit?: string
  supplementary: Supplementary
}

export type SchemaSource =
  | {
      source: 'supabase-local'
      /** Directory holding `supabase/config.toml` (`supabase --workdir`). Defaults to the current directory. */
      workdir?: string
      /** The CLI's `project_id`: the PostgREST container is `supabase_rest_<projectId>`. Read from `config.toml` when omitted. */
      projectId?: string
      /** The CLI invocation. Defaults to `['supabase']`. */
      supabaseCommand?: string[]
      /** Skips `supabase status -o json` and uses this database URL for the supplementary catalog. */
      dbUrl?: string
    }
  | {
      source: 'postgrest'
      /** Database URL: reached from the host for the supplementary catalog and from the container for the dumps. */
      dbUrl: string
      /** Defaults to `DEFAULT_POSTGREST_IMAGE`. */
      image?: string
      /** Config keys as `PGRST_*` environment variables, for example `{ 'db-schemas': 'public,analytics' }`. */
      config?: Record<string, string>
      /** `docker run --network`. A loopback host in `dbUrl` is rewritten to `host.docker.internal` unless this is set. */
      network?: string
    }
  | {
      source: 'snapshot'
      path: string
    }

/** The upstream release the planner is built from (`planner_info`). */
export const DEFAULT_POSTGREST_IMAGE = 'public.ecr.aws/supabase/postgrest:v16.8'

export interface ExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export interface ExecOptions {
  /** Added to the environment of the child process (credentials travel here, never in `args`). */
  env?: Record<string, string>
  cwd?: string
  /** Kill the child process and reject with `ExecTimeoutError` when it has not exited after this many ms. */
  timeoutMs?: number
}

/** Runs a program to completion. Resolves for any exit code; rejects only when it cannot be started. */
export type ExecFn = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>

/** The queries `acquireSupplementary` needs, over ONE connection (it opens a transaction). */
export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>
}

export interface ConnectOptions {
  /** Upper bound for the connection attempt and for every statement (`statement_timeout`), in ms. */
  timeoutMs?: number
}

/** `SchemaDeps.timeoutMs` default: one deadline for the whole acquisition, pulling a PostgREST image included. */
export const DEFAULT_ACQUIRE_TIMEOUT_MS = 300_000

export interface DbConnection extends DbClient {
  close(): Promise<void>
}

export interface SchemaFs {
  readFile(path: string): Promise<string>
  writeFile(path: string, data: string): Promise<void>
  mkdir(path: string): Promise<void>
}

export interface SchemaLogger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
}

export interface SchemaDeps {
  /** Defaults to `nodeExec`. */
  exec?: ExecFn
  /** Opens a connection to a database URL. Defaults to `connectPg`. */
  connect?: (url: string, options?: ConnectOptions) => Promise<DbConnection>
  /** Defaults to `node:fs/promises`. */
  fs?: SchemaFs
  /**
   * Deadline of the whole acquisition from a live source, in ms (`DEFAULT_ACQUIRE_TIMEOUT_MS`; `Infinity` for none).
   * When it runs out the running child process is killed, the connection is closed and the call rejects with
   * `SchemaAcquisitionError` code `'timeout'`. A snapshot read is not bounded.
   */
  timeoutMs?: number
  /** Messages are scrubbed of credentials before they reach it. Defaults to silence. */
  logger?: SchemaLogger
  /**
   * Called by a live acquisition with the database URL it reads the supplementary catalog from, once it has it (for
   * `supabase-local` it comes from `supabase status`) and before the schema is dumped; the acquisition waits for it. The
   * URL carries credentials: whoever receives it must keep it out of logs, hashes and messages. Never part of
   * `AcquiredSchema`.
   */
  onResolvedDbUrl?(url: string): void | Promise<void>
}
