import type { ShapeField } from '@supabase/postgrest-planner'
import type { Supplementary } from '../schema'
import type { TracedColumn, TracedFunction } from '../tracer'
import type { PrintedOverrides } from './overrides'
import type { RoutineDescriptors } from './routines'

export interface PrintDiagnostic {
  severity: 'info' | 'warning' | 'error'
  message: string
}

/** Everything `printDatabase` needs, already computed: the printer reads no database and runs no planner. */
export interface PrintDatabaseInput {
  supplementary: Supplementary
  /** `postgrest --dump-schema` text: the relationships come from it */
  dump: string
  /** Schemas to print even when nothing in them was found (`db-schemas`) */
  schemas?: readonly string[]
  /**
   * The output columns of `GET /<relation>?select=*` per `relationKey(schema, relation)`, in plan order. A relation without an
   * entry (not in the PostgREST schema cache: a partition, a failed plan) is not printed.
   */
  plans: ReadonlyMap<string, readonly ShapeField[]>
  /** Tracer verdicts per `relationKey(schema, view)`, then per column name. A view without an entry has every column nullable */
  traces: ReadonlyMap<string, ReadonlyMap<string, TracedColumn>>
  /** The traced single-query SQL functions per `relationKey(schema, name)`, one per overload: what `Returns` is claimed through. Default: none */
  functions?: ReadonlyMap<string, readonly TracedFunction[]>
  /** The routine descriptors of `supplementary` (`buildRoutineDescriptors`), when the caller has them already. Default: built here */
  routines?: RoutineDescriptors
  /** `schema.table.column` to the TypeScript type of its `pg_jsonschema` CHECK constraints */
  jsonSchemas: ReadonlyMap<string, string>
  /** What the overrides file declares about columns. Default: nothing */
  overrides?: PrintedOverrides
}

export interface PrintModuleInput {
  /** What `printDatabase` returns */
  database: string
  /**
   * Extension point of the next slice: complete `interface SupabaseSelects { ... }` text, indented for
   * `declare global { ... }`, emitted verbatim after the database interface.
   */
  selects?: string
  /**
   * Complete `interface SupabasePrivateTypes { ... }` text (`printPrivateTypes`): the enums of schemas that are not
   * exposed, which the members of `SupabaseDatabase` name
   */
  privateTypes?: string
  /** Same, for `interface SupabaseOperands { ... }` */
  operands?: string
  /** Module every SDK type import of the generated text names. Default `@supabase/postgrest-js` */
  importFrom?: string
  /** PostgREST release line (`16.8`): decides `SupabasePgrstStatus['features']`. Absent: every feature is on */
  postgrestVersion?: string
  /** `SupabasePgrstStatus['unplanned']`. Default `loose` (design v5 §4.4) */
  unplanned?: 'loose' | 'error'
}
