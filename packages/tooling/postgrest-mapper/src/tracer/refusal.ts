/**
 * The refusal certifier: the only producer of a NULL the query itself makes (`TracedColumn.queryNull`), which no
 * declaration that the value is never NULL can be true of, and so the only reason a declaration is refused.
 *
 * The tracer's proofs are an upper bound on the causes of a NULL: a column it cannot prove non-null is only "may be NULL".
 * A refusal needs the opposite, a NULL that some call returns whatever the data holds, and wrongly refusing a valid
 * declaration drops the whole overrides file (an unrelated refusal suppresses it all). So a certificate is given only
 * for a statement the grammar below recognises as a whole, read the way the consumer reads it, and for no other: an
 * unsupported construct anywhere in the statement, or a consumer the rows are not read by, gives none. A NULL the
 * certifier does not see is a missed refusal, documented; it never changes a proof.
 *
 * The grammar, over literals alone, so that the rows the statement returns are known and none of them can fail:
 *  - a leaf is a SELECT without FROM, or a VALUES list of at least one row, of cells: an integer constant, a string
 *    constant cast to `text`, `NULL::int4` or `NULL::text`, and, in a VALUES list, a bare NULL beside a cell of a type;
 *  - the only types are `pg_catalog.int4` and `pg_catalog.text`, each cast spelled so that the tracer's name resolution
 *    finds exactly that type, and a column of a leaf is of one type;
 *  - `UNION ALL` of such statements whose columns have the same types, keeping every row of both arms;
 *  - a projection of one fully described derived input (a derived table or a non-recursive CTE read once, with an alias
 *    that names its columns): its columns are references by name to the input's, each found exactly once, or a star;
 *  - ORDER BY over integer columns of the output (an ordinal, an output name, or the input column an output column is),
 *    only where the consumer reads every row, which a sort cannot change;
 *  - and nothing else: no stored relation, view, join, predicate, grouping, window, set-returning function, subquery,
 *    DISTINCT, LIMIT, OFFSET, locking, other set operation, CASE, COALESCE, or any other cast. Each is no certificate.
 * What the consumer reads: a set (`SETOF`, `TABLE`, a view) every row, where a NULL of any row is the call's; a scalar and a
 * single composite one row, so exactly one certified row. The declared type of each column must be the very type of the
 * cell (a conversion to another type, a domain especially, can raise where the value is NULL).
 * One whole composite is the other certificate: a lone `NULL::schema.composite` of a type the catalog positively lists as a
 * row type, read by the function as the whole datum of exactly that type (`certifyNullDatum`), which the caller expands.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

/** A type as `format_type` spells it (the tracer's `ExactType`) */
export interface CertifiedType {
  schema: string
  name: string
  modifier: string
  dims: number
}

/** What the certifier asks of the tracer: its name resolution and the catalog it reads types with */
export interface RefusalEnv {
  /** The exact type a cast target names, `undefined` where the target does not say which type it is */
  typeOf(typeName: Node): CertifiedType | undefined
  /** The exact type of a spelling as `format_type` prints it (a declared column, a catalog column) */
  declared(type: string | undefined): CertifiedType | undefined
  /**
   * The attribute types, as `format_type` spells them, of the type when the catalog positively lists it as the row type of a
   * relation (a table, a view or a composite type) and no domain: `undefined` for any other type
   */
  composite(type: CertifiedType): readonly (string | undefined)[] | undefined
}

/** The reason a certified NULL is told with: what makes the value NULL */
const REASON = 'NULL constant'

type Scalar = 'int4' | 'text'

interface Rows {
  /** The type of each column */
  types: Scalar[]
  /** Per row, whether each of its columns is NULL: the rows the statement returns */
  nulls: boolean[][]
  /** The name each column can be referred to by, `undefined` for one no name is read of */
  names: (string | undefined)[]
  /** For a projection: the input it reads, and which of its columns each column is (an ORDER BY may name them) */
  input?: { alias: string; names: (string | undefined)[]; map: number[] }
}

interface Cte {
  name: string
  rows: Rows
  used: boolean
}

/** The fields of a statement that mean nothing as they come from the parser */
const DEFAULTS: Record<string, unknown> = {
  groupDistinct: false,
  limitOption: 'LIMIT_OPTION_DEFAULT',
  op: 'SETOP_NONE',
  all: false,
}

/** Whether `stmt` has no field but `allowed` and the defaults */
function plain(stmt: Node, allowed: readonly string[]): boolean {
  return (
    stmt !== null &&
    typeof stmt === 'object' &&
    Object.entries(stmt).every(
      ([key, value]) => allowed.includes(key) || (key in DEFAULTS && DEFAULTS[key] === value)
    )
  )
}

const hasOnly = (node: Node, keys: readonly string[]): boolean =>
  node !== null && typeof node === 'object' && Object.keys(node).every((k) => keys.includes(k))

/** The type of a cast target when it is exactly `pg_catalog.int4` or `pg_catalog.text`, as a plain name */
function scalarOf(typeName: Node, env: RefusalEnv): Scalar | undefined {
  if (!typeName || typeName.setof || typeName.pct_type) return undefined
  if (typeName.arrayBounds?.length || typeName.typmods?.length) return undefined
  const type = env.typeOf(typeName)
  if (type?.schema !== 'pg_catalog' || type.dims !== 0 || type.modifier !== '') return undefined
  return type.name === 'int4' || type.name === 'text' ? type.name : undefined
}

/** One cell of a leaf: whether it is NULL, and its type, `undefined` for a bare NULL */
function cell(
  node: Node,
  env: RefusalEnv,
  bare: boolean
): { null: boolean; type?: Scalar } | undefined {
  const kind = Object.keys(node ?? {})[0]
  if (kind === 'A_Const') {
    const constant = node.A_Const
    if (constant.isnull === true) return bare ? { null: true } : undefined
    return constant.ival !== undefined ? { null: false, type: 'int4' } : undefined
  }
  if (kind !== 'TypeCast') return undefined
  const constant = node.TypeCast.arg?.A_Const
  const type = scalarOf(node.TypeCast.typeName, env)
  if (!constant || type === undefined) return undefined
  if (constant.isnull === true) return { null: true, type }
  // a constant that no input function reads, so that no cell can raise
  if (type === 'int4' && constant.ival !== undefined) return { null: false, type }
  if (type === 'text' && constant.sval !== undefined) return { null: false, type }
  return undefined
}

/** The rows of cells, each column of one type that the cells that have one agree on */
function cells(rows: ({ null: boolean; type?: Scalar }[] | undefined)[]): Rows | undefined {
  const width = rows[0]?.length
  if (width === undefined || width === 0) return undefined
  const types: Scalar[] = []
  for (let c = 0; c < width; c++) {
    let type: Scalar | undefined
    for (const row of rows) {
      const found = row?.[c]?.type
      if (row?.length !== width) return undefined
      if (found === undefined) continue
      if (type !== undefined && type !== found) return undefined
      type = found
    }
    // a column no cell has a type of is resolved by what reads it, which the certifier does not follow
    if (type === undefined) return undefined
    types.push(type)
  }
  return {
    types,
    nulls: rows.map((row) => row!.map((c) => c.null)),
    names: types.map(() => undefined),
  }
}

/** A SELECT without FROM of cells */
function select(stmt: Node, env: RefusalEnv): Rows | undefined {
  if (!plain(stmt, ['targetList'])) return undefined
  const row: { null: boolean; type?: Scalar }[] = []
  const names: (string | undefined)[] = []
  for (const target of stmt.targetList ?? []) {
    const rt = target?.ResTarget
    if (!hasOnly(rt, ['name', 'val', 'location'])) return undefined
    const found = cell(rt.val, env, false)
    if (!found) return undefined
    row.push(found)
    names.push(rt.name || undefined)
  }
  const rows = cells([row])
  return rows && { ...rows, names }
}

/** A VALUES list of cells */
function values(stmt: Node, env: RefusalEnv): Rows | undefined {
  if (!plain(stmt, ['valuesLists'])) return undefined
  const lists: ({ null: boolean; type?: Scalar }[] | undefined)[] = []
  for (const list of stmt.valuesLists ?? []) {
    if (!hasOnly(list?.List, ['items'])) return undefined
    const row: { null: boolean; type?: Scalar }[] = []
    for (const item of list.List.items ?? []) {
      const found = cell(item, env, true)
      if (!found) return undefined
      row.push(found)
    }
    lists.push(row)
  }
  const rows = cells(lists)
  return rows && { ...rows, names: rows.types.map((_, i) => `column${i + 1}`) }
}

/** `UNION ALL`: every row of both arms, whose columns have the same types */
function union(stmt: Node, env: RefusalEnv, cte: Cte | undefined): Rows | undefined {
  if (!plain(stmt, ['op', 'all', 'larg', 'rarg']) || stmt.op !== 'SETOP_UNION' || stmt.all !== true)
    return undefined
  const left = read(stmt.larg, env, cte)
  const right = read(stmt.rarg, env, cte)
  if (!left || !right || left.types.length !== right.types.length) return undefined
  if (left.types.some((t, i) => t !== right.types[i])) return undefined
  return { types: left.types, nulls: [...left.nulls, ...right.nulls], names: left.names }
}

/** The columns of an input as an alias names them: its own names where the alias names fewer columns */
function named(rows: Rows, alias: Node): Rows | undefined {
  const given: unknown[] = (alias?.colnames ?? []).map((n: Node) => n?.String?.sval)
  if (given.length > rows.types.length || given.some((n) => typeof n !== 'string')) return undefined
  return { ...rows, names: rows.names.map((n, i) => (given[i] as string | undefined) ?? n) }
}

/** The one input of a projection: a derived table, or the CTE, with the name it is qualified by */
function input(
  item: Node,
  env: RefusalEnv,
  cte: Cte | undefined
): { alias: string; rows: Rows } | undefined {
  const derived = item?.RangeSubselect
  if (derived) {
    if (!hasOnly(derived, ['lateral', 'subquery', 'alias']) || derived.lateral === true)
      return undefined
    const alias = derived.alias?.aliasname
    const inner = derived.subquery?.SelectStmt
    if (typeof alias !== 'string' || alias === '' || !inner) return undefined
    const rows = read(inner, env, cte)
    const described = rows && named(rows, derived.alias)
    return described && { alias, rows: described }
  }
  const relation = item?.RangeVar
  if (!relation || !cte || cte.used) return undefined
  const keys = [
    'catalogname',
    'schemaname',
    'relname',
    'inh',
    'relpersistence',
    'alias',
    'location',
  ]
  if (!hasOnly(relation, keys) || relation.catalogname || relation.schemaname) return undefined
  if (relation.relname !== cte.name) return undefined
  const described = named(cte.rows, relation.alias)
  if (!described) return undefined
  cte.used = true
  return { alias: relation.alias?.aliasname || cte.name, rows: described }
}

const only = (names: readonly (string | undefined)[], name: string): number | undefined => {
  const found = names.flatMap((n, i) => (n === name ? [i] : []))
  return found.length === 1 ? found[0] : undefined
}

/** A SELECT of references to the columns of one fully described input */
function projection(stmt: Node, env: RefusalEnv, cte: Cte | undefined): Rows | undefined {
  if (!plain(stmt, ['targetList', 'fromClause']) || stmt.fromClause?.length !== 1) return undefined
  const from = input(stmt.fromClause[0], env, cte)
  if (!from) return undefined
  const { alias, rows } = from
  const map: number[] = []
  const names: (string | undefined)[] = []
  for (const target of stmt.targetList ?? []) {
    const rt = target?.ResTarget
    if (!hasOnly(rt, ['name', 'val', 'location'])) return undefined
    const fields: Node[] | undefined = rt.val?.ColumnRef?.fields
    if (!fields || fields.length === 0 || fields.length > 2) return undefined
    const parts = fields.map((f) => f?.String?.sval as string | undefined)
    // a qualified reference is the input's own, whatever else the name could be
    if (fields.length === 2 && parts[0] !== alias) return undefined
    if (fields.at(-1)?.A_Star !== undefined) {
      if (rt.name || (fields.length === 2 && parts[0] === undefined)) return undefined
      rows.types.forEach((_, i) => {
        map.push(i)
        names.push(rows.names[i])
      })
      continue
    }
    const column = parts.at(-1)
    const found = column === undefined ? undefined : only(rows.names, column)
    if (found === undefined) return undefined
    map.push(found)
    names.push(rt.name || column)
  }
  return {
    types: map.map((j) => rows.types[j]!),
    nulls: rows.nulls.map((row) => map.map((j) => row[j]!)),
    names,
    input: { alias, names: rows.names, map },
  }
}

/** The rows of a statement of the grammar, without its ORDER BY and WITH */
function read(stmt: Node, env: RefusalEnv, cte: Cte | undefined): Rows | undefined {
  if (stmt?.op === 'SETOP_UNION') return union(stmt, env, cte)
  if (stmt?.valuesLists) return values(stmt, env)
  return stmt?.fromClause ? projection(stmt, env, cte) : select(stmt, env)
}

/** The one CTE a statement may have: non-recursive, with its rows read from a statement of the grammar */
function withClause(clause: Node, env: RefusalEnv): Cte | undefined {
  if (!hasOnly(clause, ['ctes', 'recursive', 'location']) || clause.recursive === true)
    return undefined
  if (clause.ctes?.length !== 1) return undefined
  const entry = clause.ctes[0]?.CommonTableExpr
  const keys = [
    'ctename',
    'aliascolnames',
    'ctematerialized',
    'ctequery',
    'location',
    'cterecursive',
    'cterefcount',
  ]
  if (!hasOnly(entry, keys) || entry.cterecursive === true) return undefined
  const query = entry.ctequery?.SelectStmt
  const rows = query && read(query, env, undefined)
  const described = rows && named(rows, { colnames: entry.aliascolnames })
  return described && typeof entry.ctename === 'string'
    ? { name: entry.ctename, rows: described, used: false }
    : undefined
}

/** Whether an ORDER BY item is a plain sort of one integer column of the output, which cannot change the rows read */
function sortsIntegers(item: Node, rows: Rows): boolean {
  const sort = item?.SortBy
  const keys = ['node', 'sortby_dir', 'sortby_nulls', 'location']
  if (!hasOnly(sort, keys) || sort.sortby_dir === 'SORTBY_USING') return false
  const key = sort.node
  let column: number | undefined
  if (key?.A_Const?.ival !== undefined) {
    const ordinal = key.A_Const.ival.ival ?? 0
    column = ordinal >= 1 && ordinal <= rows.types.length ? ordinal - 1 : undefined
  } else {
    const fields: Node[] | undefined = key?.ColumnRef?.fields
    const parts = (fields ?? []).map((f) => f?.String?.sval as string | undefined)
    if (parts.length === 0 || parts.length > 2 || parts.some((p) => p === undefined)) return false
    const name = parts.at(-1)!
    // an output name is read first, an input column of the projection otherwise
    column = parts.length === 1 ? only(rows.names, name) : undefined
    const found = rows.input
    if (column === undefined && found && (parts.length === 1 ? !rows.names.includes(name) : true)) {
      if (parts.length === 2 && parts[0] !== found.alias) return false
      const source = only(found.names, name)
      const emitted = source === undefined ? -1 : found.map.indexOf(source)
      column = emitted >= 0 ? emitted : undefined
    }
  }
  return column !== undefined && rows.types[column] === 'int4'
}

/**
 * What a statement the grammar recognises makes NULL for the consumer that reads `all` of its rows or the `one` it
 * returns: per column, why some row the consumer reads is NULL there (`undefined` where none is). `declared` are the
 * types the columns are converted to, each of which must be the very type of its cell. `undefined` where the statement is
 * outside the grammar or is not read as the grammar needs.
 */
export function certifyRows(
  select: Node,
  env: RefusalEnv,
  consumer: { all: boolean; declared?: readonly (CertifiedType | undefined)[] }
): (string | undefined)[] | undefined {
  const { sortClause, withClause: clause, ...body } = select ?? {}
  const cte = clause === undefined ? undefined : withClause(clause, env)
  if (clause !== undefined && !cte) return undefined
  const rows = read(body, env, cte)
  if (!rows || (cte && !cte.used)) return undefined
  if (sortClause !== undefined) {
    if (!consumer.all || !(sortClause as Node[]).every((item) => sortsIntegers(item, rows)))
      return undefined
  }
  if (!consumer.all && rows.nulls.length !== 1) return undefined
  const { declared } = consumer
  if (declared !== undefined) {
    if (declared.length !== rows.types.length) return undefined
    const same = rows.types.every((type, i) => {
      const d = declared[i]
      return d?.schema === 'pg_catalog' && d.name === type && d.dims === 0 && d.modifier === ''
    })
    if (!same) return undefined
  }
  return rows.types.map((_, c) => (rows.nulls.some((row) => row[c]) ? REASON : undefined))
}

/**
 * What the function reads as one whole datum: a lone `NULL::schema.composite`, a NULL of a type the catalog positively lists as
 * the row type of a relation (a domain over one is no such type), and the function converts to exactly that type (`composite`,
 * the row type the one expression is converted to) or, for one that declares its attributes as columns, returns as its
 * columns of the very types of the attributes. The caller expands a NULL datum to a NULL in each of its `width` columns,
 * which are the attributes. `undefined` where the statement is anything else.
 */
export function certifyNullDatum(
  select: Node,
  env: RefusalEnv,
  target: { composite?: string; types?: readonly string[]; width: number }
): string | undefined {
  if (!plain(select, ['targetList']) || select.targetList?.length !== 1) return undefined
  const rt = select.targetList[0]?.ResTarget
  if (!hasOnly(rt, ['name', 'val', 'location'])) return undefined
  const cast = rt.val?.TypeCast
  const typeName = cast?.typeName
  if (!cast || cast.arg?.A_Const?.isnull !== true) return undefined
  if (
    typeName.setof ||
    typeName.pct_type ||
    typeName.arrayBounds?.length ||
    typeName.typmods?.length
  )
    return undefined
  const type = env.typeOf(typeName)
  if (!type || type.dims !== 0 || type.modifier !== '') return undefined
  const attributes = env.composite(type)
  if (!attributes || attributes.length === 0 || attributes.length !== target.width) return undefined
  const same = (a: CertifiedType | undefined, b: CertifiedType | undefined): boolean =>
    a !== undefined &&
    b !== undefined &&
    a.schema === b.schema &&
    a.name === b.name &&
    a.dims === b.dims &&
    a.modifier === b.modifier
  if (target.composite !== undefined) {
    return same(env.declared(target.composite), type) ? REASON : undefined
  }
  const { types } = target
  if (!types || types.length !== attributes.length) return undefined
  return types.every((t, i) => same(env.declared(t), env.declared(attributes[i])))
    ? REASON
    : undefined
}
