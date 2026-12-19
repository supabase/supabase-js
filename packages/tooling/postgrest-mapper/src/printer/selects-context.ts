import type { ShapeField } from '@supabase/postgrest-planner'
import { columnKey, relationKey } from '../keys'
import type { Supplementary } from '../schema'
import type { TracedColumn, TracedFunction } from '../tracer'
import { triggerViewsOf, writeTraceKey } from './column-facts'
import { PrintedOverrides } from './overrides'
import { catalogTypeFacts, rememberDomain, rowTypeOf, type TypeContext } from './pg-types'
import { buildRoutineDescriptors, type RoutineDescriptors } from './routines'

/** What the selects printer reads about the database: the same inputs `printDatabase` is fed. */
export interface SelectsContextInput {
  supplementary: Supplementary
  /** The output columns of `select=*` per `relationKey(schema, relation)` (a relation without one is not in the schema cache) */
  plans: ReadonlyMap<string, readonly ShapeField[]>
  /** Tracer verdicts per `relationKey(schema, view)`, then per column name */
  traces: ReadonlyMap<string, ReadonlyMap<string, TracedColumn>>
  /** The traced single-query SQL functions by overload signature (`RoutineOverload.signature`). Default: none */
  functions?: ReadonlyMap<string, TracedFunction>
  /** The routine descriptors of `supplementary` (`buildRoutineDescriptors`), when the caller has them already. Default: built here */
  routines?: RoutineDescriptors
  /** `schema.table.column` to the TypeScript type of its `pg_jsonschema` CHECK constraints */
  jsonSchemas: ReadonlyMap<string, string>
  /** Where the generated module imports `Json` and `JsonIn` from. Default `@supabase/postgrest-js` */
  importFrom?: string
  /** What the overrides file declares about columns. Default: nothing */
  overrides?: PrintedOverrides
}

/** What a foreign key is looked up by: its table and its constraint name */
export const foreignKeyKey = (schema: string, table: string, constraint: string): string =>
  JSON.stringify([schema, table, constraint])

/** The database as the selects printer sees it. Built once per generation. */
export interface SelectsContext {
  /** Type mapping context identical to the one `printDatabase` uses, so a column prints the same type everywhere */
  types: TypeContext
  /** The map behind `types.domains`, which entries extend while they print */
  domains: Map<string, string>
  plans: ReadonlyMap<string, readonly ShapeField[]>
  traces: ReadonlyMap<string, ReadonlyMap<string, TracedColumn>>
  functions: ReadonlyMap<string, TracedFunction>
  /** What every overload of every function is: its `Functions` entry and its planned calls print from it */
  routines: RoutineDescriptors
  /** `relationKey(schema, name)` of the ordinary and partitioned tables (not views, materialized or foreign tables) */
  tables: ReadonlySet<string>
  /** `columnKey` of the columns of the ordinary and partitioned tables the catalog lists to their `format_type` */
  columnTypes: ReadonlyMap<string, string>
  /** `foreignKeyKey` of the validated foreign keys of the tables the catalog lists, the referenced ones included */
  validatedForeignKeys: ReadonlySet<string>
  /**
   * `relationKey(schema, name)` of the views whose writes can answer with a row their query rejects: a view of the chain
   * a statement is rewritten through with a predicate that no CHECK OPTION reaches, or that a rule or a trigger takes the
   * statement at (`writeEnforcement`, for the statements no INSTEAD OF trigger takes), which is what a `writeTraceKey` trace
   * is for. What is declared of what such a view reads does not hold of the row a write to it returns
   */
  unenforcedViews: ReadonlySet<string>
  /**
   * `relationKey(schema, name)` of the views an INSTEAD OF trigger takes a write of (`triggerWritten`): a write answers
   * with the row the trigger returns, of which the view's query proves nothing
   */
  triggerViews: ReadonlySet<string>
  /** `relationKey(schema, name)` of the tables with children by ordinary inheritance, whose foreign keys the children lack */
  inheritanceParents: ReadonlySet<string>
  jsonSchemas: ReadonlyMap<string, string>
  /** The module the helper types (`PgrstJson`, `PgrstJsonText`) are imported from */
  importFrom: string
  /** The declarations the rows of the planned selects print from, the same ones `SupabaseDatabase` prints from */
  overrides: PrintedOverrides
}

/**
 * Mirrors the context `printDatabase` builds (`enums`, `privateEnums`, `composites`, `relations`, `domains`, `arrays`): a column's type must be
 * spelled the same in `SupabaseDatabase` and in a select entry. `domains` also grows while entries print, for a
 * domain that only a select item (a cast) mentions.
 */
export function createSelectsContext(input: SelectsContextInput): SelectsContext {
  const { supplementary } = input
  const relations = new Map<string, ReturnType<typeof rowTypeOf>>()
  for (const r of supplementary.relations) {
    const key = relationKey(r.schema, r.name)
    if (!input.plans.has(key)) continue
    relations.set(key, rowTypeOf(r.columns))
  }
  const { domains, arrays } = catalogTypeFacts([
    ...supplementary.types,
    ...supplementary.referencedTypes,
  ])
  for (const fields of input.plans.values()) {
    for (const f of fields) {
      if (f.pgType && f.baseType && f.baseType !== f.pgType)
        rememberDomain(domains, f.pgType, f.baseType)
    }
  }
  return {
    types: {
      enums: new Set(supplementary.enums.map((e) => relationKey(e.schema, e.name))),
      privateEnums: new Set(
        supplementary.referencedEnums.map((e) => relationKey(e.schema, e.name))
      ),
      composites: new Set(supplementary.composites.map((c) => relationKey(c.schema, c.name))),
      relations,
      domains,
      arrays,
    },
    domains,
    plans: input.plans,
    traces: input.traces,
    functions: input.functions ?? new Map(),
    routines: input.routines ?? buildRoutineDescriptors(supplementary),
    tables: new Set(
      supplementary.relations
        .filter((r) => r.kind === 'r' || r.kind === 'p')
        .map((r) => relationKey(r.schema, r.name))
    ),
    columnTypes: new Map(
      [...supplementary.relations, ...supplementary.referencedRelations]
        .filter((r) => r.kind === 'r' || r.kind === 'p')
        .flatMap((r) =>
          r.columns.map(
            (c) =>
              [columnKey({ schema: r.schema, relation: r.name, column: c.name }), c.type] as const
          )
        )
    ),
    unenforcedViews: new Set(
      supplementary.relations
        .map((r) => relationKey(r.schema, r.name))
        .filter((key) => input.traces.has(writeTraceKey(key)))
    ),
    triggerViews: triggerViewsOf(supplementary.relations),
    validatedForeignKeys: new Set(
      [...supplementary.foreignKeys, ...supplementary.referencedForeignKeys]
        .filter((k) => k.validated)
        .map((k) => foreignKeyKey(k.schema, k.table, k.constraint))
    ),
    inheritanceParents: new Set(
      [...supplementary.inheritanceParents, ...supplementary.referencedInheritanceParents].map(
        (t) => relationKey(t.schema, t.name)
      )
    ),
    jsonSchemas: input.jsonSchemas,
    importFrom: input.importFrom ?? '@supabase/postgrest-js',
    overrides: input.overrides ?? new PrintedOverrides('', []),
  }
}
