-- GROUPING SETS, ROLLUP and CUBE are an opaque boundary: every column of the SELECT is nullable, with no proof and no refusal,
-- whatever its expression. A plain GROUP BY keeps its proofs. A USING column whose two sides differ in type is the value of
-- a conversion, which can turn a NULL into a value. A parameter has the type the catalog declares, and a value of a type
-- the tracer does not read still reaches the declared type of the output as a conversion. A settled literal and a numeric
-- array have the type they have in a UNION. The functions read the table of migration 61 (`s61_items`, ids 10160-10162)
-- and make no rows of their own. Object prefix `s68_`.

-- ---- the boundary: a ROLLUP over a NOT NULL column, a single set, and a CASE with no ELSE under a ROLLUP
-- the grand total row has no `account_id`, and a count is never NULL: both are nullable here, and both are declarable
CREATE FUNCTION public.s68_rollup_not_null() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY ROLLUP (i.account_id)
$$;

CREATE FUNCTION public.s68_single_set() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY GROUPING SETS ((i.account_id))
$$;

-- the CASE has no ELSE, so it is NULL for the accounts it does not name: a NULL the query makes, which the boundary does not tell of
CREATE FUNCTION public.s68_case_under_rollup() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.account_id = 1 THEN 1 END AS k, count(*) AS n
  FROM public.s61_items i GROUP BY ROLLUP (i.account_id)
$$;

-- the controls: a plain GROUP BY proves the grouped column and the count, and a CASE with no ELSE over it is NULL
CREATE FUNCTION public.s68_plain_group_by() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY i.account_id
$$;

CREATE FUNCTION public.s68_plain_case_without_else() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.account_id = 1 THEN 1 END AS k, count(*) AS n
  FROM public.s61_items i GROUP BY i.account_id
$$;

-- ---- a USING column of two types is the value of a conversion
-- `public.bytea` is the enum of migration 57, and `s59_status_of_bytea` (its implicit cast to `public.user_status`, which
-- is called for NULL as well and returns `ONLINE`) that of migration 59. USING builds its condition from the types of the
-- two inputs, so it needs an equality operator for the pair, and a search path that lists the schema of the operator.
CREATE FUNCTION public.s68_bytea_equals_status(public.bytea, public.user_status) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT $1::text OPERATOR(pg_catalog.=) $2::text $$;
CREATE OPERATOR public.= (
  LEFTARG = public.bytea, RIGHTARG = public.user_status, FUNCTION = public.s68_bytea_equals_status
);

-- the first LEFT JOIN finds no row for the item without a status: its `id` and `marker` are NULL. The merged `marker` is
-- the cast of the left one to `user_status`, `ONLINE` for that NULL, so the filter keeps the row, and `id` is NULL in it
CREATE FUNCTION public.s68_using_converted_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.id AS k
  FROM public.s61_items i
  LEFT JOIN (SELECT m.id, 'a'::public.bytea AS marker FROM public.s61_items m WHERE m.status IS NOT NULL) r ON r.id = i.id
  LEFT JOIN (VALUES ('ONLINE'::public.user_status)) d(marker) USING (marker)
  WHERE marker IS NOT NULL
$$;

-- the control: both sides are `user_status`, the merged `marker` is the left one, and a marker that is not NULL is one the
-- first join matched
CREATE FUNCTION public.s68_using_same_type_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.id AS k
  FROM public.s61_items i
  LEFT JOIN (SELECT m.id, 'ONLINE'::public.user_status AS marker FROM public.s61_items m WHERE m.status IS NOT NULL) r ON r.id = i.id
  LEFT JOIN (VALUES ('ONLINE'::public.user_status)) d(marker) USING (marker)
  WHERE marker IS NOT NULL
$$;

-- ---- a parameter has the type the catalog declares
-- the first row is NULL, and the parameters are of the type of the rows, so nothing converts: the column has a NULL
CREATE FUNCTION public.s68_values_null_and_int_param(n integer DEFAULT NULL) RETURNS TABLE (k integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.k FROM (VALUES (NULL::integer), ($1)) v(k)
$$;

-- the same over a type that a cast function converts: `$1` and `m` are `public.bytea`, the type of the NULL row. Without
-- their type the rows would meet a conversion that may give the NULL a value
CREATE FUNCTION public.s68_values_null_and_user_params(m public.bytea DEFAULT NULL) RETURNS TABLE (k public.bytea)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.k FROM (VALUES (NULL::public.bytea), ($1), (m)) v(k)
$$;

-- ---- a value converted to the type of the output is the value of the conversion
-- the CASE has no ELSE, so it is NULL when the parameter is, and `s59_status_of_bytea` gives that NULL `ONLINE`: no row of
-- the output has a NULL
CREATE FUNCTION public.s68_case_param_to_status(m public.bytea DEFAULT NULL) RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN $1 IS NOT NULL THEN $1 END AS k
$$;

-- the same for a value whose type the tracer does not read (a call of a function of the schema): the conversion to the
-- output type may be one that is called for NULL, which it is here, and the control converts to its own type
CREATE FUNCTION public.s68_marker_of(bigint) RETURNS public.bytea
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 'a'::public.bytea $$;

CREATE FUNCTION public.s68_call_case_to_status() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.id = 1 THEN public.s68_marker_of(i.id) END AS k FROM public.s61_items i
$$;

CREATE FUNCTION public.s68_call_case_to_marker() RETURNS TABLE (k public.bytea)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.id = 1 THEN public.s68_marker_of(i.id) END AS k FROM public.s61_items i
$$;

-- ---- a UNION has the type its arms are converted to
-- the CTE's NULL is `text` once the SELECT settles it, and `varchar` and `text` meet in `text`: the first arm is NULL
CREATE FUNCTION public.s68_union_settled_literal() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH a(k) AS MATERIALIZED (SELECT NULL)
  SELECT k FROM a
  UNION ALL SELECT 'a'::pg_catalog.varchar
  UNION ALL SELECT 'b'::pg_catalog.text
$$;

-- `integer[]` and `bigint[]` meet in `bigint[]`, which converts the NULL array to a NULL array
CREATE FUNCTION public.s68_union_array_widening() RETURNS TABLE (k bigint[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4[] AS k
  UNION ALL SELECT '{}'::pg_catalog.int8[]
  UNION ALL SELECT '{}'::pg_catalog.int8[]
$$;

GRANT EXECUTE ON FUNCTION
  public.s68_rollup_not_null(), public.s68_single_set(), public.s68_case_under_rollup(),
  public.s68_plain_group_by(), public.s68_plain_case_without_else(),
  public.s68_using_converted_marker(), public.s68_using_same_type_marker(),
  public.s68_values_null_and_int_param(integer), public.s68_values_null_and_user_params(public.bytea),
  public.s68_case_param_to_status(public.bytea), public.s68_marker_of(bigint),
  public.s68_call_case_to_status(), public.s68_call_case_to_marker(),
  public.s68_union_settled_literal(), public.s68_union_array_widening()
TO anon, authenticated, service_role;
