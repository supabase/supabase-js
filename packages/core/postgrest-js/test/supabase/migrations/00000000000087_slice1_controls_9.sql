-- Controls of the ninth conformance round of the routine descriptor. Object prefix `s87_`.

-- ---- a positional column of a derived table is the one of its position, whatever stands in front of it
-- `f(v)` renames the first column of `s74_chain_table()` and keeps the other (`tag`): `f.*` is two columns, so `q.tag`
-- is the second one, the tag of an item, and the NULL of the item without one is returned
CREATE FUNCTION public.s87_alias_width() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    SELECT f.*, 'ok'::pg_catalog.text
    FROM public.s74_chain_table() AS f(v)
  ) AS q(v, tag)
$$;

-- a composite expression expands to its attributes: `(NULL::public.s71_person).*` is `id` and `s71_label`, so `q.tag` is
-- the second one, the NULL
CREATE FUNCTION public.s87_star_composite() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    SELECT (NULL::public.s71_person).*, 'ok'::pg_catalog.text
  ) AS q(v, tag)
$$;

-- the same in a VALUES row
CREATE FUNCTION public.s87_values_star_composite() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    VALUES ((NULL::public.s71_person).*, 'ok'::pg_catalog.text)
  ) AS q(v, tag)
$$;

-- the same with the star of a relation of the FROM list, in a lateral VALUES row: `i.*` is `id`, `owner_id` and `tag`
CREATE FUNCTION public.s87_values_star_relation() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM public.s74_item i, LATERAL (VALUES (i.*, 'ok'::pg_catalog.text)) AS q(a, b, tag)
$$;

-- ---- a filter that reads a column whose type the tracer does not read, over the nullable side of an outer join
-- every label returned is `b`: the comparison removes the rows the join NULL-extended
CREATE FUNCTION public.s87_filter_interval() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT r.label
  FROM (VALUES (1)) l(n)
  LEFT JOIN (SELECT d, 'b'::pg_catalog.text AS label FROM public.s86_day_spans) r ON true
  WHERE r.d > '0 days'::pg_catalog.interval
$$;

-- the same without the domain chain
CREATE FUNCTION public.s87_filter_interval_direct() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM (VALUES (1)) l(n)
  LEFT JOIN (SELECT d, 'b'::pg_catalog.text AS label FROM public.s86_day_spans) r ON true
  WHERE r.d > '0 days'::pg_catalog.interval
$$;

-- the control: no filter, so the NULL of the join is returned where the table has no row
CREATE FUNCTION public.s87_filter_interval_none() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM (VALUES (1)) l(n)
  LEFT JOIN (SELECT d, 'b'::pg_catalog.text AS label FROM public.s86_day_spans) r ON true
$$;

-- the control: a filter that reads the other side of the join removes nothing of the NULL-extended rows
CREATE FUNCTION public.s87_filter_other_side() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM (VALUES (1)) l(n)
  LEFT JOIN (SELECT d, 'b'::pg_catalog.text AS label FROM public.s86_day_spans) r ON true
  WHERE l.n = 1
$$;

-- ---- a column whose evidence was lost before the arms met does not make another column's NULL unconditional
-- every output is `a` or `b`: the fallback joins only the row whose label is NULL
CREATE FUNCTION public.s87_union_partial_row() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    SELECT 'a'::public.s74_t10 AS label, (CASE WHEN true THEN d END)::pg_catalog.text AS aux
    FROM public.s86_day_spans
    UNION ALL
    SELECT NULL::pg_catalog.text, 'other'::pg_catalog.text
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the same in a VALUES list
CREATE FUNCTION public.s87_values_partial_row() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    VALUES
      ('a'::public.s74_t10, (CASE WHEN true THEN '1 day'::public.s84_dur END)::pg_catalog.text),
      (NULL::pg_catalog.text, 'other'::pg_catalog.text)
  ) q(label, aux)
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the same where the other column is the result of a function that gives NULL for a non-NULL input
CREATE FUNCTION public.s87_union_partial_row_func() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    SELECT 'a'::public.s74_t10 AS label, NULLIF(1, 1)::pg_catalog.text AS aux
    UNION ALL
    SELECT NULL::pg_catalog.text, 'other'::pg_catalog.text
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the control: the second arm is NULL in both columns, so the label and the aux are NULL in one row
CREATE FUNCTION public.s87_union_both_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, q.aux)
  FROM (
    SELECT 'a'::public.s74_t10 AS label, (CASE WHEN true THEN d END)::pg_catalog.text AS aux
    FROM public.s86_day_spans
    UNION ALL
    SELECT NULL::pg_catalog.text, NULL::pg_catalog.text
  ) q
$$;

-- ---- a CASE with no ELSE whose condition is a constant takes a branch whatever the data holds
-- the one value returned is `ok`
CREATE FUNCTION public.s87_case_const_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN true THEN 'ok'::public.s74_t10 END
$$;

CREATE FUNCTION public.s87_case_const_scalar() RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN true THEN 'ok'::public.s74_t10 END
$$;

-- the same without the domain
CREATE FUNCTION public.s87_case_const_text() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN true THEN 'ok'::pg_catalog.text END
$$;

-- the control: the condition reads the data, and the item whose tag is `x` takes no branch, so its row is NULL
CREATE FUNCTION public.s87_case_data_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.tag IS NULL THEN 'x'::public.s74_t10 END FROM public.s74_item i
$$;

CREATE FUNCTION public.s87_case_data_scalar() RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.tag IS NULL THEN 'x'::public.s74_t10 END FROM public.s74_item i ORDER BY i.id
$$;

-- ---- an input that returns no row contributes no NULL
CREATE FUNCTION public.s87_target_srf() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM (SELECT pg_catalog.generate_series(1, 0)) q
$$;

CREATE FUNCTION public.s87_where_false() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text WHERE false
$$;

-- a sample of no page
CREATE FUNCTION public.s87_tablesample() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM public.s86_day_spans TABLESAMPLE SYSTEM (0)
$$;

-- a materialized view with no row: the catalog lists it as a relation of another kind, whose columns are unread
CREATE MATERIALIZED VIEW public.s87_empty_mv AS
  SELECT 1 AS n WHERE false;

CREATE FUNCTION public.s87_matview() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM public.s87_empty_mv
$$;

-- an intersection of two arms that have no row in common
CREATE FUNCTION public.s87_intersect_empty() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM (SELECT 1 INTERSECT SELECT 2) q
$$;

-- the rows of the arms differ in the other column: the intersection has none
CREATE FUNCTION public.s87_intersect_tuples() RETURNS TABLE (v pg_catalog.text, n integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10, 0
  UNION ALL
  (
    SELECT NULL::pg_catalog.text, 1
    INTERSECT
    SELECT NULL::pg_catalog.text, 2
  )
$$;

-- the control: the rows of the arms are the same, so the intersection has the NULL row
CREATE FUNCTION public.s87_intersect_same_tuple() RETURNS TABLE (v pg_catalog.text, n integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10, 0
  UNION ALL
  (
    SELECT NULL::pg_catalog.text, 1
    INTERSECT
    SELECT NULL::pg_catalog.text, 1
  )
$$;

-- the control: an arm of the UNION that no empty input feeds returns its NULL beside the empty ones
CREATE FUNCTION public.s87_empty_survivor() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM (SELECT 1 INTERSECT SELECT 2) q
  UNION ALL
  SELECT NULL::pg_catalog.text WHERE false
  UNION ALL
  SELECT NULL::pg_catalog.text
$$;

-- ---- a scalar function returns the first row of its query
-- the first row is `x`: the ORDER BY puts the NULL last
CREATE FUNCTION public.s87_ordered_scalar() RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text
  ORDER BY 1 NULLS LAST
$$;

-- the control: the NULL of a scalar is its first row's
CREATE FUNCTION public.s87_scalar_null() RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.text
$$;

-- ---- an inner USING join equates the columns it merges, which rejects the rows an outer join NULL-extended
-- `r.v` is NULL for the row `2`, and `USING (v)` matches no row of `c` with it: the only row returned is `x`
CREATE FUNCTION public.s87_using_filter() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v
  FROM (VALUES (1), (2)) a(k)
  LEFT JOIN (VALUES (1, 'x'::pg_catalog.text)) r(k2, v) ON r.k2 = a.k
  JOIN (VALUES ('x'::pg_catalog.text)) c(v) USING (v)
$$;

-- the control: the merged column is the preserved side's, so the row `2` is returned with its NULL
CREATE FUNCTION public.s87_using_preserved() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.v
  FROM (VALUES (1), (2)) a(k)
  LEFT JOIN (VALUES (1, 'x'::pg_catalog.text)) r(k2, v) ON r.k2 = a.k
  JOIN (VALUES (1), (2)) c(k) USING (k)
$$;

-- ---- a function that returns one row type returns the first row of its query
CREATE TYPE public.s87_pair AS (v pg_catalog.text, n pg_catalog.int4);
-- the first row is `(x, 1)`: the second is not returned
CREATE FUNCTION public.s87_composite_first() RETURNS public.s87_pair
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::pg_catalog.text, 1
  UNION ALL
  SELECT NULL::pg_catalog.text, 2
  ORDER BY 2
$$;
-- every row of the query has the NULL, so the first one has it
CREATE FUNCTION public.s87_composite_null() RETURNS public.s87_pair
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.text, 1 $$;

GRANT SELECT ON public.s87_empty_mv TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s87_alias_width(), public.s87_star_composite(), public.s87_values_star_composite(),
  public.s87_values_star_relation(),
  public.s87_filter_interval(), public.s87_filter_interval_direct(), public.s87_filter_interval_none(),
  public.s87_filter_other_side(),
  public.s87_union_partial_row(), public.s87_values_partial_row(), public.s87_union_partial_row_func(),
  public.s87_union_both_null(),
  public.s87_case_const_table(), public.s87_case_const_scalar(), public.s87_case_const_text(),
  public.s87_case_data_table(), public.s87_case_data_scalar(),
  public.s87_target_srf(), public.s87_where_false(), public.s87_tablesample(), public.s87_matview(),
  public.s87_intersect_empty(), public.s87_intersect_tuples(), public.s87_intersect_same_tuple(),
  public.s87_empty_survivor(),
  public.s87_ordered_scalar(), public.s87_scalar_null(),
  public.s87_using_filter(), public.s87_using_preserved(), public.s87_composite_first(),
  public.s87_composite_null()
  TO anon, authenticated, service_role;
