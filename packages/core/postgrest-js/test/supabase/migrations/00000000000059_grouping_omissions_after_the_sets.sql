-- What a NULL made after the grouping is, and which expressions a grouping tells apart, as PostgreSQL does it: a COALESCE
-- with a CASE fallback over a column a ROLLUP omits, a nested COALESCE against a flat one, a CASE over the columns of
-- the sets, the result type of a COALESCE and a CASE, the array type of a domain spelled `_name`, an INTERSECT with an arm
-- that a conversion function maps NULL to a value for, the shapes that carry no facts of the sets, and a named column
-- projection of a matched LEFT JOIN.
-- The rows of this migration are the ids 10150-10199: 10150-10152 (s59_items).
-- `public.s59_other` is a domain of its own, next to `public.s57_tag` (migration 57), whose array type `_s57_tag` is the
-- array of the domain. `s59_status_of_bytea` is a conversion function that is called for NULL, and maps it to a value.

CREATE DOMAIN public.s59_other AS text;

CREATE TABLE public.s59_items (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  status public.user_status,
  name text,
  tag public.s57_tag
);
INSERT INTO public.s59_items (id, account_id, status, name, tag) VALUES
  (10150, 1, 'ONLINE', 'a', 'x'), (10151, 1, NULL, NULL, 'y'), (10152, 2, 'OFFLINE', 'c', 'z');

-- `public.bytea` is the enum migration 57 defines: this implicit cast to `user_status` is a function that returns a value
-- for NULL, as a cast function may (it is not STRICT)
CREATE FUNCTION public.s59_status_of_bytea(public.bytea) RETURNS public.user_status
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 'ONLINE'::public.user_status $$;
CREATE CAST (public.bytea AS public.user_status) WITH FUNCTION public.s59_status_of_bytea(public.bytea) AS IMPLICIT;

-- ---- a NULL made after the grouping is no NULL of a set
-- the grand total has no `id`, and the CASE gives it `0` exactly there: four rows, none NULL
CREATE FUNCTION public.s59_coalesce_case_fallback() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT s.id FROM public.s59_items s GROUP BY ROLLUP (s.id))
  SELECT coalesce(id, CASE WHEN id IS NULL THEN 0::bigint END) AS k FROM g
$$;

-- the control: a NULL fallback leaves the grand total NULL
CREATE FUNCTION public.s59_coalesce_null_fallback() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT s.id FROM public.s59_items s GROUP BY ROLLUP (s.id))
  SELECT coalesce(id, NULL::bigint) AS k FROM g
$$;

-- ---- a nested COALESCE reads as the flat one
-- the set `(a)` has the NULL group of `a` (the two rows with a status), and `b` and `c` are omitted from it: five rows, one NULL
CREATE FUNCTION public.s59_flat_coalesce_lone() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a), (b, c)))
  SELECT coalesce(a, c, b) AS label FROM g
$$;

-- the same, nested: the same five rows, the same NULL
CREATE FUNCTION public.s59_nested_coalesce_lone() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a), (b, c)))
  SELECT coalesce(coalesce(a, c), b) AS label FROM g
$$;

-- the control: every set keeps `c`, which has a value in every row
CREATE FUNCTION public.s59_nested_coalesce_covered() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c FROM labels GROUP BY GROUPING SETS ((a, c), (b, c)))
  SELECT coalesce(coalesce(a, c), b) AS label FROM g
$$;

-- ---- a CASE over the columns of the sets is NULL where every result is omitted
-- the grand total of the ROLLUP omits both columns, and `n` is 3 there: seven rows, four NULL (the set `(id)` has no
-- `account_id` for its rows, and the grand total no `id`)
CREATE FUNCTION public.s59_case_over_rollup() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s59_items s GROUP BY ROLLUP (s.id, s.account_id)
  )
  SELECT CASE WHEN n > 1 THEN id ELSE account_id END AS k FROM g
$$;

-- the control: a result with a value in every set, which the condition never leaves (`n` is 3 at most)
CREATE FUNCTION public.s59_case_over_rollup_covered() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s59_items s GROUP BY ROLLUP (s.id, s.account_id)
  )
  SELECT CASE WHEN n > 5 THEN id ELSE 0::bigint END AS k FROM g
$$;

-- the control: the sets omit different columns, and the CASE takes the one that its set keeps: five rows, none NULL
CREATE FUNCTION public.s59_case_disjoint_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id FROM public.s59_items s GROUP BY GROUPING SETS ((s.id), (s.account_id))
  )
  SELECT CASE WHEN id IS NOT NULL THEN id ELSE account_id END AS k FROM g
$$;

-- ---- the result type of a COALESCE and of a CASE tells two expressions apart
-- `coalesce(id::numeric, 0)` is numeric and the selected one float8: the item is another expression, and `k` is NULL in the
-- set that leaves it out: six rows, three NULL
CREATE FUNCTION public.s59_coalesce_other_result() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(t.id::numeric::float8, 0) AS k, count(*) AS n
  FROM public.s59_items t GROUP BY coalesce(t.id::numeric, 0), ROLLUP (coalesce(t.id::numeric::float8, 0))
$$;

CREATE FUNCTION public.s59_case_other_result() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN t.id > 0 THEN t.id::numeric::float8 ELSE 0 END AS k, count(*) AS n
  FROM public.s59_items t
  GROUP BY CASE WHEN t.id > 0 THEN t.id::numeric ELSE 0 END, ROLLUP (CASE WHEN t.id > 0 THEN t.id::numeric::float8 ELSE 0 END)
$$;

-- the control: one expression, written twice
CREATE FUNCTION public.s59_coalesce_same_result() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(t.id::numeric::float8, 0) AS k, count(*) AS n
  FROM public.s59_items t GROUP BY coalesce(t.id::numeric::float8, 0), ROLLUP (coalesce(t.id::numeric::float8, 0))
$$;

-- ---- the array type of a domain is the array of the domain, spelled `_name` too
-- `_s57_tag` is `s57_tag[]`: the cast is the identity, and `missing` is in every set
CREATE FUNCTION public.s59_array_agg_domain_array_name() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(i.tag) AS x FROM public.s59_items i GROUP BY i.account_id)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::public._s57_tag IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the array of another domain is another type
CREATE FUNCTION public.s59_array_agg_other_domain_array() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(i.tag) AS x FROM public.s59_items i GROUP BY i.account_id)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::public._s59_other IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- an INTERSECT imports the NULL of an arm only across a conversion that keeps NULL
-- the cast function returns `ONLINE` for NULL: the arm is `ONLINE`, and so is the only row
CREATE FUNCTION public.s59_intersect_converting_null() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.bytea AS k INTERSECT SELECT s.status FROM public.s59_items s
$$;

-- the control: the arms are of one type, and the row without a name is the NULL of both
CREATE FUNCTION public.s59_intersect_text_null() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::text AS k INTERSECT SELECT s.name FROM public.s59_items s
$$;

-- ---- the shapes that carry no facts of the sets: a UNION ALL and a lateral VALUES row
-- the sets omit different columns, so a row has one of the two, and the arm of constants has both: six rows, none NULL
CREATE FUNCTION public.s59_union_disjoint_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s59_items s GROUP BY GROUPING SETS ((s.id), (s.account_id))
  )
  SELECT coalesce(u.id, u.account_id) AS k
  FROM (SELECT id, account_id FROM g UNION ALL SELECT 1::bigint, 1::bigint) u
$$;

CREATE FUNCTION public.s59_lateral_values_disjoint_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s59_items s GROUP BY GROUPING SETS ((s.id), (s.account_id))
  )
  SELECT coalesce(u.id, u.account_id) AS k
  FROM g CROSS JOIN LATERAL (VALUES (g.id, g.account_id)) u(id, account_id)
$$;

-- ---- a named column projection of a LEFT JOIN that a filter proves matched keeps the proof, as `g.*` does
-- every `s59_items` row has one match in each of the rows of the set `(a, b)`, whose `c` is NULL, and one in its own row of
-- the set `(c)`: nine rows, a label in each
CREATE FUNCTION public.s59_named_projection_matched() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c))),
  j AS MATERIALIZED (
    SELECT g.a, g.b, g.c, g.n FROM public.s59_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL
  )
  SELECT coalesce(a, b, c) AS label FROM j WHERE n IS NOT NULL
$$;

-- the same through a view that projects the columns by name
CREATE VIEW public.s59_matched AS
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c)))
  SELECT g.a, g.b, g.c, g.n FROM public.s59_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL;

CREATE FUNCTION public.s59_view_projection_matched() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a, b, c) AS label FROM public.s59_matched WHERE n IS NOT NULL
$$;

-- the control: `a` alone keeps the NULL of the sets that omit it, matched or not: six of the nine rows
CREATE FUNCTION public.s59_named_projection_lone() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c))),
  j AS MATERIALIZED (
    SELECT g.a, g.b, g.c, g.n FROM public.s59_items i LEFT JOIN g ON g.c = i.id::text OR g.c IS NULL
  )
  SELECT a AS label FROM j WHERE n IS NOT NULL
$$;

-- the control: no filter says the join matched, and the row of `s59_items` without a status matches nothing (the condition
-- needs one): three rows, the one that matched nothing has no label
CREATE FUNCTION public.s59_named_projection_unmatched() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a,
           CASE WHEN s.status IS NOT NULL THEN 'some'::text END AS b,
           s.id::text AS c
    FROM public.s59_items s
  ),
  g AS MATERIALIZED (SELECT a, b, c, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), (c))),
  j AS MATERIALIZED (
    SELECT g.a, g.b, g.c, g.n FROM public.s59_items i LEFT JOIN g ON g.c = i.id::text AND i.status IS NOT NULL
  )
  SELECT coalesce(a, b, c) AS label FROM j
$$;

GRANT SELECT ON public.s59_items, public.s59_matched TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s59_coalesce_case_fallback(), public.s59_coalesce_null_fallback(),
  public.s59_flat_coalesce_lone(), public.s59_nested_coalesce_lone(), public.s59_nested_coalesce_covered(),
  public.s59_case_over_rollup(), public.s59_case_over_rollup_covered(), public.s59_case_disjoint_sets(),
  public.s59_coalesce_other_result(), public.s59_case_other_result(), public.s59_coalesce_same_result(),
  public.s59_array_agg_domain_array_name(), public.s59_array_agg_other_domain_array(),
  public.s59_intersect_converting_null(), public.s59_intersect_text_null(),
  public.s59_union_disjoint_sets(), public.s59_lateral_values_disjoint_sets(),
  public.s59_named_projection_matched(), public.s59_view_projection_matched(),
  public.s59_named_projection_lone(), public.s59_named_projection_unmatched()
TO anon, authenticated, service_role;
