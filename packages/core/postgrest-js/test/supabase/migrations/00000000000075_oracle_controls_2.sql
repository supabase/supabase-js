-- More controls for the NULL tracer, each with the rows PostgreSQL returns, so the oracle of the redesign has the cases the
-- review of the first controls named: a scalar result of the set shape, a lateral subquery of an outer join without the
-- filter that recovers it, two instances of one CTE, the NULLs two sides of a FULL JOIN or two INTERSECT arms cannot have
-- together, and the rows a query returns when a scalar result is empty, a scalar subquery has no row, or two set-returning
-- functions are unequal in length. Object prefix `s75_`. The row type is the one of migration 71.

-- ---- a set of scalars is not a table of one column
-- `RETURNS TABLE (x integer)` has an output column and is traced as the rows of a query (`s73_table_all_rows`); `SETOF
-- integer` is one scalar per element, and goes the way of a scalar function. The same ordered body: the second element
-- is NULL
CREATE FUNCTION public.s75_setof_all_rows() RETURNS SETOF integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.x FROM (VALUES (1), (NULL::pg_catalog.int4)) v(x) ORDER BY v.x NULLS LAST
$$;

-- the controls: a set that holds no element has no NULL one, and a scalar that finds no row is NULL
CREATE FUNCTION public.s75_setof_empty() RETURNS SETOF integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.x FROM (VALUES (1)) v(x) WHERE v.x > 1
$$;

CREATE FUNCTION public.s75_scalar_empty() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.x FROM (VALUES (1)) v(x) WHERE v.x > 1
$$;

-- ---- a lateral subquery reads the join it came through
-- migration 72 has this query with the filter that says `r` matched, and its only row is `(1, Ada)`. Without the filter the
-- row of `l.n = 2` is a row of NULLs: `s.p` is the NULL of the join
CREATE FUNCTION public.s75_lateral_whole_row_all() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.p
  FROM (VALUES (1), (2)) l(n)
  LEFT JOIN (VALUES (1, '(1,Ada)'::public.s71_person)) r(id, p) ON r.id = l.n
  CROSS JOIN LATERAL (SELECT r.p) s
$$;

-- ---- two instances of one CTE are two outer joins' worth of NULLs
-- `j` is a left join, `j.id` is NULL where it found no row. The filter recovers it for the alias `a`, which is the only
-- one it says anything about: `b` is every row of `j`, and its `id` is NULL for `n = 2`
CREATE FUNCTION public.s75_cte_two_aliases() RETURNS TABLE (id_a integer, id_b integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, l.n
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = l.n
  )
  SELECT a.id, b.id
  FROM j a CROSS JOIN j b
  WHERE a.id IS NOT NULL
$$;

-- the control: the filter on the alias that is read, and that alias alone
CREATE FUNCTION public.s75_cte_one_alias() RETURNS TABLE (id_a integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, l.n
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = l.n
  )
  SELECT a.id
  FROM j a CROSS JOIN j b
  WHERE a.id IS NOT NULL
$$;

-- ---- either side of a FULL JOIN can miss, and not both in one row
-- the rows are `(1, NULL)`, `(2, 2)` and `(NULL, 3)`: `l.id` and `r.id` are never NULL together, so the COALESCE is a value
CREATE FUNCTION public.s75_coalesce_full_join() RETURNS TABLE (id integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(l.id, r.id)
  FROM (VALUES (1), (2)) l(id)
  FULL JOIN (VALUES (2), (3)) r(id) ON l.id = r.id
$$;

-- the control: a key that can be NULL on the left. Its row matches nothing, so both sides are NULL in that row: `(NULL, NULL)`
CREATE FUNCTION public.s75_coalesce_full_join_nullable_key() RETURNS TABLE (id integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(l.id, r.id)
  FROM (VALUES (1), (NULL::pg_catalog.int4)) l(id)
  FULL JOIN (VALUES (2)) r(id) ON l.id = r.id
$$;

-- ---- an INTERSECT keeps a tuple both arms hold, not a column each has
-- `a` is NULL in a row of each arm, but the rows are `(NULL, 1)` and `(NULL, 2)`: they are no common tuple. The only row of
-- the intersection is `(7, 0)`
CREATE FUNCTION public.s75_intersect_tuples() RETURNS TABLE (a integer, b integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT x.a, x.b FROM (VALUES (NULL::pg_catalog.int4, 1), (7, 0)) x(a, b)
  INTERSECT
  SELECT y.a, y.b FROM (VALUES (NULL::pg_catalog.int4, 2), (7, 0)) y(a, b)
$$;

-- the control: the NULL tuple is in both arms
CREATE FUNCTION public.s75_intersect_common_null_tuple() RETURNS TABLE (a integer, b integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT x.a, x.b FROM (VALUES (NULL::pg_catalog.int4, 1), (7, 0)) x(a, b)
  INTERSECT
  SELECT y.a, y.b FROM (VALUES (NULL::pg_catalog.int4, 1), (8, 0)) y(a, b)
$$;

-- ---- the rows of a scalar subquery
-- no row is NULL; two rows are an error (21000), not a row of the function
CREATE FUNCTION public.s75_subquery_no_row() RETURNS TABLE (n integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (SELECT v.x FROM (VALUES (1)) v(x) WHERE v.x > 1)
$$;

CREATE FUNCTION public.s75_subquery_two_rows() RETURNS TABLE (n integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (SELECT v.x FROM (VALUES (1), (2)) v(x))
$$;

-- ---- the NULL a set-returning function pads its output with
-- the one that ends first has NULL for the rows of the longer: `(1, 1)`, `(2, 2)`, `(NULL, 3)`
CREATE FUNCTION public.s75_unequal_srfs() RETURNS TABLE (a integer, b integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.generate_series(1, 2), pg_catalog.generate_series(1, 3)
$$;

-- the control: two of one length pad nothing
CREATE FUNCTION public.s75_equal_srfs() RETURNS TABLE (a integer, b integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.generate_series(1, 3), pg_catalog.generate_series(4, 6)
$$;

GRANT EXECUTE ON FUNCTION
  public.s75_setof_all_rows(), public.s75_setof_empty(), public.s75_scalar_empty(),
  public.s75_lateral_whole_row_all(),
  public.s75_cte_two_aliases(), public.s75_cte_one_alias(),
  public.s75_coalesce_full_join(), public.s75_coalesce_full_join_nullable_key(),
  public.s75_intersect_tuples(), public.s75_intersect_common_null_tuple(),
  public.s75_subquery_no_row(), public.s75_subquery_two_rows(),
  public.s75_unequal_srfs(), public.s75_equal_srfs()
  TO anon, authenticated, service_role;
