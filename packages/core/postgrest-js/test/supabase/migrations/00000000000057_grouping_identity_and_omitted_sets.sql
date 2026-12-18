-- What a grouping item is compared with and what a NULL fact survives, as PostgreSQL does it: an aggregate over a type of
-- an application that has the name of a built-in one, the result type of an operator or a function that tells two
-- expressions apart, the cast that a function supplies around another, two spellings of one array type, the sets of a
-- GROUPING SETS that omit complementary columns, an INTERSECT with an arm of NULLs, a type of an application whose name
-- starts with `pg_`, and an aggregate over a domain.
-- The rows of this migration are the ids 10050-10099: 10050-10052 (s57_items).
-- `public.bytea` is the object without the prefix: a type of an application that has the name of a type of `pg_catalog`.
-- `public._void` is the domain migration 1 defines: it has the name of an array type that `pg_catalog` does not have.

CREATE TYPE public.bytea AS ENUM ('a', 'b');
CREATE CAST (public.bytea AS pg_catalog.text) WITH INOUT AS IMPLICIT;
CREATE DOMAIN public.pg_s57_tag AS text;
CREATE DOMAIN public.s57_tag AS text;

CREATE TABLE public.s57_items (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  tag public.s57_tag,
  status public.user_status
);
INSERT INTO public.s57_items (id, account_id, tag, status) VALUES
  (10050, 1, 'x', 'ONLINE'), (10051, 1, 'y', NULL), (10052, 2, 'z', 'OFFLINE');

-- ---- an aggregate over a type of an application is not the aggregate of the built-in type that has its name
-- `public.bytea` is an enum that converts to text implicitly and to the built-in bytea not at all: `string_agg` is the
-- text one, `x` is text, the cast of it to `pg_catalog.bytea` converts, and the grand total row has no `missing`
CREATE FUNCTION public.s57_string_agg_user_bytea() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg('a'::public.bytea, ',') AS x FROM public.s57_items)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::pg_catalog.bytea IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the built-in bytea one gives bytea, the cast to it is the identity, and `missing` is in every set
CREATE FUNCTION public.s57_string_agg_builtin_bytea() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (
    SELECT string_agg('a'::pg_catalog.bytea, ','::pg_catalog.bytea) AS x FROM public.s57_items
  )
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::pg_catalog.bytea IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the text overload gives text, so the cast to text is the identity
CREATE FUNCTION public.s57_string_agg_text() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg(i.tag::pg_catalog.text, ',') AS x FROM public.s57_items i)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::pg_catalog.text IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- the result types of two expressions tell them apart before their operands do
-- `id + 1` is bigint and `id::numeric + 1` is numeric: two expressions, and `k` is NULL in the grand total row
CREATE FUNCTION public.s57_arith_other_result() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id::numeric + 1 AS k, count(*) AS n
  FROM public.s57_items t GROUP BY t.id + 1, ROLLUP (t.id::numeric + 1)
$$;

-- the control: `t.id + 1.5` converts `t.id` to numeric itself, so it is `t.id::numeric + 1.5`: one expression
CREATE FUNCTION public.s57_arith_same_result() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id::numeric + 1.5 AS k, count(*) AS n
  FROM public.s57_items t GROUP BY t.id + 1.5, ROLLUP (t.id::numeric + 1.5)
$$;

-- ---- a function supplies the conversion that another expression writes
-- `sin` takes float8: `sin(t.id::numeric)` converts the numeric to float8 itself, as the cast of the selected expression
-- does, and `k` is in every set
CREATE FUNCTION public.s57_function_stacked_cast() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT sin(t.id::numeric::float8) AS k, count(*) AS n
  FROM public.s57_items t GROUP BY sin(t.id::numeric), ROLLUP (sin(t.id::numeric::float8))
$$;

-- the control: `t.id::float4` is converted to float8 another way, through float4: another expression
CREATE FUNCTION public.s57_function_other_hop() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT sin(t.id::numeric::float8) AS k, count(*) AS n
  FROM public.s57_items t GROUP BY sin(t.id::float4), ROLLUP (sin(t.id::numeric::float8))
$$;

-- ---- two spellings of one array type
-- `pg_catalog._int8` is `bigint[]`
CREATE FUNCTION public.s57_array_two_spellings() RETURNS TABLE (k bigint[], n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ARRAY[i.id]::bigint[] AS k, count(*) AS n
  FROM public.s57_items i GROUP BY ARRAY[i.id]::pg_catalog._int8, ROLLUP (ARRAY[i.id]::bigint[])
$$;

-- the control: `pg_catalog._int4` is another type
CREATE FUNCTION public.s57_array_other_type() RETURNS TABLE (k bigint[], n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ARRAY[i.id]::bigint[] AS k, count(*) AS n
  FROM public.s57_items i GROUP BY ARRAY[i.id]::pg_catalog._int4, ROLLUP (ARRAY[i.id]::bigint[])
$$;

-- ---- the sets of a grouping that omit complementary columns
-- the set `(a, b)` has exactly one of the complementary CASEs, the set `(c)` the identifier: every row has a label
CREATE FUNCTION public.s57_grouped_complementary_third() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(a, b, c) AS label FROM g
$$;

-- the same through a `*`
CREATE FUNCTION public.s57_grouped_complementary_third_star() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT labels.* FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(a, b, c) AS label FROM g
$$;

-- the control: the empty set omits all three, and its row has no label
CREATE FUNCTION public.s57_grouped_empty_set() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c), ()))
  SELECT coalesce(a, b, c) AS label FROM g
$$;

-- the control: each set omits the other CASE, and the rows of a set where the one it keeps has no value have no label
CREATE FUNCTION public.s57_grouped_disjoint_sets() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b FROM labels GROUP BY GROUPING SETS ((a), (b)))
  SELECT coalesce(a, b) AS label FROM g
$$;

-- ---- the sets of a grouping, read through what is no column of them
-- a cast that keeps NULL, an operator and a COALESCE of its own carry the sets of the column: five rows, each with a label
-- the cast of each column is the column, set by set
CREATE FUNCTION public.s57_grouped_cast() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(a::varchar, b::varchar, c::varchar) AS label FROM g
$$;

-- `a || ''` is NULL where `a` is, and `c || ''` where `c` is
CREATE FUNCTION public.s57_grouped_operator() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(a || '', b, c || '') AS label FROM g
$$;

-- the COALESCE of the pair has no value in the set `(c)`, and the identifier is there
CREATE FUNCTION public.s57_grouped_nested_coalesce() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(coalesce(a, b), c) AS label FROM g
$$;

-- what cannot carry the sets reads the columns as no more than possibly NULL: a CASE over them, a UNION of them, a join of
-- two uses of the SELECT, a LEFT JOIN that matched. Each has a label in every row.
-- the CASE has no value in the set `(c)`, and the identifier is there
CREATE FUNCTION public.s57_grouped_case() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(CASE WHEN a IS NULL THEN b ELSE a END, c) AS label FROM g
$$;

-- an arm of constants next to the rows of the sets
CREATE FUNCTION public.s57_grouped_union() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(u.x, u.y, u.z) AS label
  FROM (SELECT a AS x, b AS y, c AS z FROM g UNION ALL SELECT 'p'::text, 'q'::text, 'r'::text) u
$$;

-- two uses of the SELECT, paired by the identifier: a row of one use has the value the other lacks
CREATE FUNCTION public.s57_grouped_self_join() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(x.a, x.b, y.c) AS label FROM g x JOIN g y ON x.c IS NOT DISTINCT FROM y.c
$$;

-- every `s57_items` row has one in the rows of the set `(a, b)`, whose `c` is NULL
CREATE FUNCTION public.s57_grouped_left_join_matched() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT coalesce(g.a, g.b, g.c) AS label
  FROM public.s57_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL WHERE g.n IS NOT NULL
$$;

-- the matched join takes the NULL of its own and leaves the NULL of the sets
-- the rows of the sets that omit `a` have none, matched or not: six of the nine rows
CREATE FUNCTION public.s57_grouped_left_join_matched_lone() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT g.a AS label
  FROM public.s57_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL WHERE g.n IS NOT NULL
$$;

-- the control: a column no set omits, and no row of the matched join lacks it
CREATE FUNCTION public.s57_grouped_left_join_matched_count() RETURNS TABLE (total bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT g.n AS total
  FROM public.s57_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL WHERE g.n IS NOT NULL
$$;

-- the controls: the empty set omits all three columns, through the cast too
-- the grand total row has neither of them
CREATE FUNCTION public.s57_grouped_cast_empty_set() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s57_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, b), (c), ()))
  SELECT coalesce(a::varchar, b::varchar, c::varchar) AS label FROM g
$$;

-- ---- an INTERSECT keeps what one arm says is NULL in every row
-- the row of `s57_items` without a status is `(NULL, NULL)` in the second arm, and so the only row of the intersection
CREATE FUNCTION public.s57_intersect_always_null() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH u(a, b) AS MATERIALIZED (
    SELECT NULL::text, NULL::text
    INTERSECT
    SELECT CASE WHEN s.status IS NOT NULL THEN 'x'::text END, CASE WHEN s.status IS NOT NULL THEN 'y'::text END
    FROM public.s57_items s
  )
  SELECT coalesce(a, b) AS label FROM u
$$;

-- the control: neither arm is NULL in every row, and the rows have a value in one of the two columns
CREATE FUNCTION public.s57_intersect_conditional_arms() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH u(a, b) AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END, CASE WHEN s.status IS NULL THEN 'none'::text END
    FROM public.s57_items s
    INTERSECT
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END, CASE WHEN s.status IS NULL THEN 'none'::text END
    FROM public.s57_items s
  )
  SELECT coalesce(a, b) AS label FROM u
$$;

-- ---- a type of an application whose name starts with `pg_`, and an array name `pg_catalog` does not have
-- the path names `public` only: `pg_s57_tag` is not a type of `pg_catalog`, so the bare name is the domain of `public`,
-- the cast is the identity, and `missing` is in every set
CREATE FUNCTION public.s57_pg_prefixed_domain() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::public.pg_s57_tag))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::pg_s57_tag IS NULL), ROLLUP (x IS NULL)
$$;

-- the same under a ROLLUP alone: the cast is the identity, so the item is `missing` and the grand total row has none
CREATE FUNCTION public.s57_pg_prefixed_domain_rollup() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::public.pg_s57_tag))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY ROLLUP (x::pg_s57_tag IS NULL)
$$;

-- `void` has no array type: `_void` is the domain of `public` (migration 1), and the cast is the identity
CREATE FUNCTION public.s57_array_name_of_void() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::public._void))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::_void IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: `pg_catalog` has the array type `_int8`, so the bare name is `bigint[]`, the cast is the identity, and
-- `missing` is in every set
CREATE FUNCTION public.s57_array_name_owned() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s(x) AS MATERIALIZED (VALUES (ARRAY[1]::pg_catalog.int8[]))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::_int8 IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- the array an aggregate makes of a domain is the array of the domain
-- the cast is the identity, and `missing` is in every set
CREATE FUNCTION public.s57_array_agg_domain() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(i.tag) AS x FROM public.s57_items i GROUP BY i.account_id)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::public.s57_tag[] IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the array of the base type is another type
CREATE FUNCTION public.s57_array_agg_domain_base() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(i.tag) AS x FROM public.s57_items i GROUP BY i.account_id)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::pg_catalog.text[] IS NULL), ROLLUP (x IS NULL)
$$;

GRANT SELECT ON public.s57_items TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s57_string_agg_user_bytea(), public.s57_string_agg_builtin_bytea(), public.s57_string_agg_text(),
  public.s57_arith_other_result(), public.s57_arith_same_result(),
  public.s57_function_stacked_cast(), public.s57_function_other_hop(),
  public.s57_array_two_spellings(), public.s57_array_other_type(),
  public.s57_grouped_complementary_third(), public.s57_grouped_complementary_third_star(),
  public.s57_grouped_empty_set(), public.s57_grouped_disjoint_sets(),
  public.s57_grouped_cast(), public.s57_grouped_operator(), public.s57_grouped_nested_coalesce(),
  public.s57_grouped_case(), public.s57_grouped_union(), public.s57_grouped_self_join(),
  public.s57_grouped_left_join_matched(), public.s57_grouped_left_join_matched_lone(),
  public.s57_grouped_left_join_matched_count(), public.s57_grouped_cast_empty_set(),
  public.s57_intersect_always_null(), public.s57_intersect_conditional_arms(),
  public.s57_pg_prefixed_domain(), public.s57_pg_prefixed_domain_rollup(), public.s57_array_name_of_void(), public.s57_array_name_owned(),
  public.s57_array_agg_domain(), public.s57_array_agg_domain_base()
TO anon, authenticated, service_role;
