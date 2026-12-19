/** The types `pg_catalog` ships, as the planner spells them (`isBuiltinType` of its `Planner/PgType.hs`). */
// prettier-ignore
export const BUILTIN_TYPES = new Set([
  'bool', 'bytea', 'char', 'name', 'int8', 'int2', 'int4', 'text', 'oid', 'tid', 'xid', 'cid', 'json', 'xml', 'jsonb',
  'jsonpath', 'float4', 'float8', 'money', 'macaddr', 'macaddr8', 'inet', 'cidr', 'bpchar', 'varchar', 'date', 'time',
  'timestamp', 'timestamptz', 'interval', 'timetz', 'bit', 'varbit', 'numeric', 'uuid', 'pg_lsn', 'tsvector', 'tsquery',
  'gtsvector', 'txid_snapshot', 'pg_snapshot', 'point', 'lseg', 'path', 'box', 'polygon', 'line', 'circle',
  'int2vector', 'oidvector', 'record', 'void', 'regproc', 'regprocedure', 'regoper', 'regoperator', 'regclass',
  'regtype', 'regrole', 'regnamespace', 'regconfig', 'regdictionary', 'regcollation', 'int4range', 'numrange',
  'tsrange', 'tstzrange', 'daterange', 'int8range', 'int4multirange', 'nummultirange', 'tsmultirange',
  'tstzmultirange', 'datemultirange', 'int8multirange',
])

/**
 * The listed types no ordinary non-null value of which a call can pass: their input function always raises and nothing
 * else produces one (`gtsvector` is the internal key of a GiST index; the other internal representations of `pg_catalog`,
 * `pg_node_tree`, `pg_ndistinct`, `pg_dependencies`, `pg_mcv_list`, `pg_ddl_command` and the BRIN summaries, are not
 * listed). An array of one is the empty array.
 */
export const NO_ORDINARY_VALUE_TYPES: ReadonlySet<string> = new Set(['gtsvector'])

/**
 * Whether a key column of this type is compared by the equality its type alone names: a `pg_catalog` type that is not an
 * array (a domain, enum, composite, extension type such as `citext`, or a type the catalog does not say, may compare by
 * an operator class of its own). Every proof that a foreign key finds its row takes the two columns' identical type and
 * this: the tracer's `alwaysMatches` and the printer's restoration of the embed of a function's rows.
 */
export const isKeyType = (t: { schema: string; name: string; dims: number }): boolean =>
  t.schema === 'pg_catalog' && t.dims === 0 && BUILTIN_TYPES.has(t.name)
