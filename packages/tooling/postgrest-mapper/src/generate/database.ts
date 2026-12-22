import type { PlanResult, ShapeField } from '@supabase/postgrest-planner'
import { isHostFailure } from '../host'
import type { PlannerHost } from '../host'
import { jsonSchemaToTs } from '../jsonschema'
import { columnKey, relationKey } from '../keys'
import type { PrintDiagnostic } from '../printer'
import { intercepted, STATEMENTS, triggerTraceKey, writeTraceKey } from '../printer/column-facts'
import {
  anyOfEnforcements,
  buildFunctionTraceInputs,
  buildJsonSchemaInput,
  buildTraceCatalog,
  buildViewTraceInput,
  createWriteTargets,
  exposedSchemas,
  extraSearchPath,
  routineOverload,
  unenforcedCatalog,
  wireFieldsOf,
  writeEnforcement,
} from '../schema'
import type { AcquiredSchema, SchemaLogger, WriteEnforcement } from '../schema'
import { readTables } from '../schema/relationships'
import type {
  ProofResult,
  TraceCatalog,
  TraceInput,
  TracedColumn,
  TracedFunction,
  Tracer,
} from '../tracer'

export interface PlanDatabaseOptions {
  acquired: AcquiredSchema
  /** Already holds `acquired` (the caller loaded it) */
  host: PlannerHost
  tracer: Tracer
  /** Defaults to silence */
  logger?: Pick<SchemaLogger, 'debug' | 'warn'>
}

/**
 * What `printDatabase` is fed and the selects printer reads: everything the planner and the tracer contribute. Plain
 * data, so it can be cached on disk (see `cache.ts`) while the printed text is always recomputed.
 */
export interface DatabasePlanContext {
  /** The output columns of `select=*` per `relationKey(schema, relation)` */
  plans: Map<string, readonly ShapeField[]>
  /** Tracer verdicts per `relationKey(schema, view)`, then per column */
  traces: Map<string, Map<string, TracedColumn>>
  /**
   * The single-query `LANGUAGE sql` functions the tracer read, by the signature of the overload
   * (`RoutineOverload.signature`, design v5 §4.3). A function whose body could not be traced is not here: its rows keep the conservative reading
   */
  functions: Map<string, TracedFunction>
  /**
   * What the tracer proved about the scalar result of each `LANGUAGE sql` function that returns one, by the signature
   * of the overload (`RoutineOverload.signature`): a result proven never NULL, or why it is not. An overload that is
   * not here was not tried (another language, or no body to read)
   */
  routineProofs: Map<string, ProofResult>
  /** `schema.table.column` to the TypeScript type of its `pg_jsonschema` CHECK constraints */
  jsonSchemas: Map<string, string>
  /** What was noticed while computing it */
  diagnostics: PrintDiagnostic[]
}

/** `DatabasePlanContext` plus the relations it could not plan. */
export interface DatabaseInputs extends DatabasePlanContext {
  /**
   * The relations whose `select=*` the host could not plan (a timeout, a crashed worker). They are missing from
   * `plans` for that reason only, so the context is incomplete and a caller must not keep it
   */
  failures: string[]
}

/**
 * The columns of `traced` whose NULLs are all a stored column's own (`TracedColumn.storedNull`): the body traced again
 * with every table column NOT NULL still finds them non-null, so no NULL is the query's. A column the second trace
 * leaves nullable (a NULL-extended outer join, a set operation arm) keeps its verdict. A column that was nullable
 * proves no foreign key match in that trace (`CatalogColumn.assumedNotNull`): the assumption is not a fact of the data.
 */
async function storedNulls(
  tracer: Tracer,
  input: TraceInput,
  traced: readonly TracedColumn[]
): Promise<(TracedColumn | undefined)[]> {
  if (!traced.some((c) => c.nullable && c.source)) return []
  const assumed = await tracer.trace({
    ...input,
    catalog: {
      ...input.catalog,
      relations: input.catalog.relations.map((r) =>
        r.kind === 'table'
          ? {
              ...r,
              columns: r.columns.map((c) => ({ ...c, notNull: true, assumedNotNull: !c.notNull })),
            }
          : r
      ),
    },
  })
  return traced.map((c, i) =>
    c.nullable && c.source && assumed.columns[i]?.nullable === false
      ? { ...c, storedNull: true }
      : undefined
  )
}

/**
 * The columns of `traced` whose NULLs are all the NULLs of the view column the body read them through
 * (`TracedColumn.viewNull`): the body traced again with every column of a traced view NOT NULL still finds them
 * non-null, so no NULL is the query's. What the view says of its column is the claim about that column to answer: the
 * view's own NULLs, not a NULL the body adds (an outer join, a set operation).
 */
async function viewNulls(
  tracer: Tracer,
  input: TraceInput,
  traced: readonly TracedColumn[],
  views: ReadonlyMap<string, ReadonlyMap<string, TracedColumn>>
): Promise<(TracedColumn | undefined)[]> {
  if (!traced.some((c) => c.nullable && c.via)) return []
  const assumed = await tracer.trace({
    ...input,
    catalog: {
      ...input.catalog,
      relations: input.catalog.relations.map((r) => {
        const columns = r.kind === 'view' ? views.get(relationKey(r.schema, r.name)) : undefined
        return columns
          ? {
              ...r,
              traced: r.columns.map((c) => {
                const source = columns.get(c.name)?.source
                return { nullable: false, ...(source ? { source } : {}) }
              }),
            }
          : r
      }),
    },
  })
  return traced.map((c, i) =>
    c.nullable && c.via && assumed.columns[i]?.nullable === false
      ? { ...c, viewNull: true }
      : undefined
  )
}

/** Upstream's code for a relation outside the schema cache (a partition, or one the role cannot see). */
const NOT_IN_SCHEMA_CACHE = 'PGRST205'

function grammarOf(pgVersionNum: number): 15 | 16 | 17 {
  const major = Math.floor(pgVersionNum / 10000)
  return major === 15 || major === 16 ? major : 17
}

/**
 * Plans `select=*` of every exposed relation on a host that already holds `acquired` (design v5 §5.1), traces the
 * views and converts the JSON Schema CHECKs: the part of the pipeline that needs the planner. Planner and tracer
 * failures degrade to diagnostics, never exceptions.
 */
export async function planDatabase(options: PlanDatabaseOptions): Promise<DatabaseInputs> {
  const { acquired, host, tracer, logger } = options
  const { supplementary } = acquired
  const diagnostics: PrintDiagnostic[] = []
  const note = (severity: PrintDiagnostic['severity'], message: string): void => {
    diagnostics.push({ severity, message })
    if (severity !== 'info') logger?.warn(message)
    else logger?.debug(message)
  }

  // ---- Row: the output of `select=*`
  const relations = [...supplementary.relations].sort((a, b) =>
    relationKey(a.schema, a.name) < relationKey(b.schema, b.name) ? -1 : 1
  )
  const results: PlanResult[] = await host.planMany(
    relations.map((r) => ({
      method: 'GET',
      url: `/${encodeURIComponent(r.name)}?select=*`,
      headers: { 'Accept-Profile': r.schema },
    }))
  )
  const plans = new Map<string, readonly ShapeField[]>()
  const failures: string[] = []
  relations.forEach((r, i) => {
    const key = relationKey(r.schema, r.name)
    const name = `${r.schema}.${r.name}`
    const result = results[i]!
    if (!result.ok) {
      if (result.error.code === NOT_IN_SCHEMA_CACHE) {
        note('info', `${name} is not in the PostgREST schema cache: left out`)
      } else {
        if (isHostFailure(result)) failures.push(name)
        note(
          'warning',
          `could not plan select=* of ${name}: ${result.error.code ?? ''} ${result.error.message ?? ''}`.trim()
        )
      }
      return
    }
    if (!result.shape) {
      note('warning', `the plan of select=* of ${name} has no result shape: left out`)
      return
    }
    plans.set(key, result.shape.fields)
  })

  // ---- view nullability (design v5 §6.2)
  const catalog = buildTraceCatalog(supplementary)
  // the relations with an INSTEAD OF trigger or an INSTEAD rule that takes a statement of their own, exposed or not: a trace
  // reaches the ones of schemas that are not. A table's rule takes the statement of the table itself
  const intercepting = new Set(
    [...relations, ...supplementary.referencedRelations]
      .filter(
        (r) =>
          r.insteadTriggers.insert ||
          r.insteadTriggers.update ||
          STATEMENTS.some((statement) => r.insteadRules[statement])
      )
      .map((r) => relationKey(r.schema, r.name))
  )
  const traces = new Map<string, Map<string, TracedColumn>>()
  // the views of schemas that are not exposed are traced too: the columns a write passes through them are read from the traces
  for (const r of [
    ...relations.filter((r) => plans.has(relationKey(r.schema, r.name))),
    ...supplementary.referencedRelations,
  ]) {
    // a materialized view is not traced: its stored rows can predate constraints of its base tables (its columns stay
    // nullable and keep their own key, so no base-table JSON Schema applies)
    const key = relationKey(r.schema, r.name)
    if (r.kind !== 'v' || !r.viewDefinition) continue
    const input = buildViewTraceInput({ ...r, viewDefinition: r.viewDefinition }, catalog)
    const traced = await tracer.trace(input)
    if (traced.error)
      note(
        'info',
        `${r.schema}.${r.name}: view not fully traced, columns stay nullable: ${traced.error}`
      )
    traces.set(
      key,
      new Map(input.columns.map((name, i) => [name, traced.columns[i] ?? { nullable: true }]))
    )
  }

  // ---- the row a write answers with and the one it takes: PostgreSQL enforces the predicates of a view along the chain
  // a statement is rewritten through only where a CHECK OPTION reaches, and a rule or a trigger takes it out of the chain
  // (`writeEnforcement`, one walk for each of the INSERT and the UPDATE, and for a DELETE only where a rule takes it: no
  // check option applies to a DELETE, so one PostgreSQL carries out itself answers with the rows the view read); the
  // predicates of the views a statement bypasses do not hold of the row, so each view is traced again with exactly those
  // views unenforced (`predicatesUnenforced`), and only when there is any. A view has two answers, and each one takes the
  // walks of the statements it answers: `WriteRow` those no INSTEAD OF trigger or INSTEAD rule takes, which PostgreSQL
  // carries out by itself, and `TriggerRow` those one takes. The latter is the row the trigger or the rule returns, which
  // the views below it say nothing of, so the view is traced once more with the relations that intercept a statement
  // opaque. A relation that does of its own has none: its own columns are the ones returned, each NULL
  const withInterceptorsOpaque = (catalog: TraceCatalog): TraceCatalog => ({
    ...catalog,
    relations: catalog.relations.map((c) =>
      intercepting.has(relationKey(c.schema, c.name)) ? { ...c, kind: 'other' as const } : c
    ),
  })
  const columnsOf = async (input: TraceInput): Promise<Map<string, TracedColumn>> => {
    const traced = await tracer.trace(input)
    return new Map(input.columns.map((name, i) => [name, traced.columns[i] ?? { nullable: true }]))
  }
  const byKey = new Map(
    [...relations, ...supplementary.referencedRelations].map((r) => [
      relationKey(r.schema, r.name),
      r,
    ])
  )
  const targetOf = await createWriteTargets()
  for (const r of relations) {
    const key = relationKey(r.schema, r.name)
    if (r.kind !== 'v' || !r.viewDefinition || !plans.has(key)) continue
    const walks = { written: [] as WriteEnforcement[], triggered: [] as WriteEnforcement[] }
    for (const statement of STATEMENTS) {
      const taken = intercepted(r, statement)
      // a statement the view does not take has no row to answer with, and a DELETE PostgreSQL carries out itself answers
      // with the rows the view read
      if (!taken && (statement === 'delete' || !r.updatable[statement])) continue
      const walk = await writeEnforcement(r, byKey, targetOf, statement)
      ;(taken ? walks.triggered : walks.written).push(walk)
    }
    const view = { ...r, viewDefinition: r.viewDefinition }
    const written = anyOfEnforcements(walks.written)
    if (written.bypass) {
      traces.set(
        writeTraceKey(key),
        await columnsOf(
          buildViewTraceInput(
            view,
            unenforcedCatalog(catalog, written.unenforced),
            written.unenforced.has(key)
          )
        )
      )
    }
    // the statement a trigger or a rule below takes: the chain reaches its view, so the walk bypasses it
    if (walks.triggered.length === 0 || intercepting.has(key)) continue
    const taken = anyOfEnforcements(walks.triggered)
    traces.set(
      triggerTraceKey(key),
      await columnsOf(
        buildViewTraceInput(
          view,
          withInterceptorsOpaque(unenforcedCatalog(catalog, taken.unenforced)),
          taken.unenforced.has(key)
        )
      )
    )
  }

  // ---- function rows (design v5 §4.3): the body of a single-query SQL function, traced like a view
  const functions = new Map<string, TracedFunction>()
  const routineProofs = new Map<string, ProofResult>()
  for (const f of buildFunctionTraceInputs(supplementary, {
    searchPath: extraSearchPath(acquired.config),
    exposedSchemas: exposedSchemas(acquired.config),
    plannedTables: readTables(acquired.dump),
  })) {
    const fn = f.function
    // a value has no rows to read: it is proven instead
    if (f.output.wire.form === 'value') {
      if (f.output.declared.kind !== 'void') {
        const overload = routineOverload(fn, f.input.overloaded === true)
        routineProofs.set(
          overload.signature,
          await tracer.proveRoutineResultNonNull(overload, f.output, f.input.catalog)
        )
      }
      continue
    }
    const traced = await tracer.trace(f.input)
    if (traced.error) {
      // most functions are not a single query (plpgsql, DML): no diagnostic, their rows simply stay nullable
      logger?.debug(
        `${f.schema}.${f.name}(${f.argTypes.join(', ')}): body not traced, its rows stay nullable: ${traced.error}`
      )
      continue
    }
    const fields = wireFieldsOf(f.output) ?? []
    const stored = await storedNulls(tracer, f.input, traced.columns)
    const viewed = await viewNulls(tracer, f.input, traced.columns, traces)
    functions.set(fn.signature, {
      signature: fn.signature,
      setof: fn.returns.setof,
      snapshot: fn.volatility === 'i' || fn.volatility === 's',
      adaptation: traced.adaptation,
      columns: fields.map((field, i) => ({
        ordinal: field.ordinal,
        name: field.name,
        column: {
          ...(stored[i] ?? traced.columns[i] ?? { nullable: true }),
          ...(viewed[i] ? { viewNull: true as const } : {}),
        },
      })),
    })
  }

  // ---- JSON columns (design v5 §6.1)
  const jsonSchemas = new Map<string, string>()
  const json = await buildJsonSchemaInput(supplementary, {
    pgVersion: grammarOf(acquired.pgVersionNum),
  })
  for (const c of json.columns) {
    jsonSchemas.set(
      columnKey({ schema: c.schema, relation: c.table, column: c.column }),
      jsonSchemaToTs(c.jsonSchema, { jsonType: 'Json' })
    )
  }
  for (const i of json.ignored) {
    note('info', `${i.schema}.${i.table}: constraint ${i.constraint} ignored: ${i.reason}`)
  }

  return { plans, traces, functions, routineProofs, jsonSchemas, diagnostics, failures }
}
