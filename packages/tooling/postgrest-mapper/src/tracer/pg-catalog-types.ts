/**
 * The type names `pg_catalog` owns, apart from the ones the tracer reads (`BUILTIN_TYPES`). A bare type name is searched
 * in `pg_catalog` first, unless the search path lists the schema, so a name it has is its type wherever a schema after
 * it defines one of that name: the tracer then knows nothing of the type, and never reads the other schema's one for it.
 *
 * `pg_type.dat` of PostgreSQL 17 has these base types, pseudo-types and range types, each with the array type `_name`
 * the server makes for it. The row types of the catalogs and views (`pg_class`, `pg_stat_activity`, ...) are made by
 * `initdb` and all start with `pg_`, so that prefix stands for them. `test/tracer-pg-catalog-types.test.ts` fails where a
 * PostgreSQL server has a type of `pg_catalog` that this lacks.
 */
const OWNED = new Set([
  'aclitem', 'any', 'anyarray', 'anycompatible', 'anycompatiblearray', 'anycompatiblemultirange', 'anycompatiblenonarray',
  'anycompatiblerange', 'anyelement', 'anyenum', 'anymultirange', 'anynonarray', 'anyrange', 'bit', 'bool', 'box',
  'bpchar', 'bytea', 'char', 'cid', 'cidr', 'circle', 'cstring', 'date', 'datemultirange', 'daterange', 'event_trigger',
  'fdw_handler', 'float4', 'float8', 'gtsvector', 'index_am_handler', 'inet', 'int2', 'int2vector', 'int4',
  'int4multirange', 'int4range', 'int8', 'int8multirange', 'int8range', 'internal', 'interval', 'json', 'jsonb',
  'jsonpath', 'language_handler', 'line', 'lseg', 'macaddr', 'macaddr8', 'money', 'name', 'numeric', 'nummultirange',
  'numrange', 'oid', 'oidvector', 'path', 'point', 'polygon', 'record', 'refcursor', 'regclass', 'regcollation',
  'regconfig', 'regdictionary', 'regnamespace', 'regoper', 'regoperator', 'regproc', 'regprocedure', 'regrole',
  'regtype', 'table_am_handler', 'text', 'tid', 'time', 'timestamp', 'timestamptz', 'timetz', 'trigger', 'tsm_handler',
  'tsmultirange', 'tsquery', 'tsrange', 'tstzmultirange', 'tstzrange', 'tsvector', 'txid_snapshot', 'unknown', 'uuid',
  'varbit', 'varchar', 'void', 'xid', 'xid8', 'xml',
]) // prettier-ignore

/** Whether `pg_catalog` has a type of this bare name, or the array type of one (`_name`) */
export function pgCatalogOwns(name: string): boolean {
  return /^_?pg_/.test(name) || OWNED.has(name.startsWith('_') ? name.slice(1) : name)
}
