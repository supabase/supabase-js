/**
 * What a family hands the harness for one case: the schema, the data of three fills and one `LANGUAGE sql` function
 * whose body is the query under test. The harness reads the output column types from a view of the body, declares
 * every column `nullable: false`, runs the mapper and compares its verdicts with what PostgreSQL returns.
 */
export interface Plan {
  /** The statements that make the schema, in order */
  ddl: string[]
  /** The function's `SET search_path` */
  path: string
  /** Per fill, the statements that empty the tables and fill them */
  fills: string[][]
  /** The function's parameters, with schema-qualified types */
  params: { name: string; type: string }[]
  strict: boolean
  /** The body: parameters as written (`fn`), or as typed NULLs where there is no function to name them (`view`) */
  body: (mode: 'fn' | 'view') => string
  /** Per output column, which candidate of the type it is declared with in `RETURNS TABLE` (0: the type of the query) */
  declare: number[]
  /** The argument lists of the calls made per fill */
  args: string[][]
  features: Set<string>
  /** A SELECT with GROUPING SETS, ROLLUP or CUBE: an opaque boundary, never proven and never refused */
  grouping: boolean
  /** What deduplicates findings of an output column: its expression and the shape of the query (default: the body) */
  shape?: (column: string) => string
  /**
   * Replay of a saved counterexample: the output columns as the database reported them and the type each was declared
   * with, so that the function is created as it was, not read back from a view and declared again
   */
  exact?: { columns: { name: string; type: string }[]; declared: string[] }
}

export interface Family<S> {
  name: string
  arb: import('fast-check').Arbitrary<S>
  render(spec: S, schema: string): Plan
  /** Every feature the renderer can report, for the coverage table */
  features: readonly string[]
  /** The search path index of a spec, for the findings */
  describe?(spec: S): string
}
