-- Controls of the eighth conformance round of the routine descriptor. Object prefix `s86_`.

-- ---- a column of a VALUES list whose conversion loses its NULL evidence must not strengthen the other column's
-- the labels returned are `a` and `b`: the fallback joins only the row whose label is NULL, so no label is NULL
CREATE FUNCTION public.s86_values_lost() RETURNS TABLE (label pg_catalog.text, duration pg_catalog.interval)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label), q.duration
  FROM (
    VALUES
      ('a'::public.s74_t10, NULL::pg_catalog.interval),
      (NULL::pg_catalog.text, '1 day'::public.s84_dur)
  ) q(label, duration)
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the same with a plain text column
CREATE FUNCTION public.s86_values_lost_text() RETURNS TABLE (label pg_catalog.text, duration pg_catalog.interval)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label), q.duration
  FROM (
    VALUES
      ('a'::pg_catalog.text, NULL::pg_catalog.interval),
      (NULL::pg_catalog.text, '1 day'::public.s84_dur)
  ) q(label, duration)
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the same through a set operation: the arms make their NULLs in different rows
CREATE FUNCTION public.s86_union_lost() RETURNS TABLE (label pg_catalog.text, duration pg_catalog.interval)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label), q.duration
  FROM (
    SELECT 'a'::public.s74_t10 AS label, NULL::pg_catalog.interval AS duration
    UNION ALL
    SELECT NULL::pg_catalog.text, '1 day'::public.s84_dur
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- ---- a stored column with interval fields, under a CASE with no ELSE, converted to text
-- every returned value is a day span, which is not NULL
CREATE TABLE public.s86_day_spans (d interval day NOT NULL);
INSERT INTO public.s86_day_spans VALUES (interval '2 days');

CREATE FUNCTION public.s86_day_span_text() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN true THEN d END)::pg_catalog.text FROM public.s86_day_spans
$$;

-- ---- a whole datum of a domain chain over `s74_item`, where the NULL is not in a row that is returned
-- the WHERE removes the only datum: no row is returned
CREATE FUNCTION public.s86_whole_where_false() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s74_item WHERE false
$$;

-- the CASE has no ELSE, and each row takes the branch that is not NULL: the two rows returned are `(1,1,x)` and `(2,1,y)`
CREATE FUNCTION public.s86_whole_case_values() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN q.present THEN q.item
    WHEN NOT q.present THEN '(2,1,y)'::public.s74_item
  END
  FROM (
    VALUES
      (true, '(1,1,x)'::public.s74_item),
      (false, NULL::public.s74_item)
  ) q(present, item)
$$;

-- the control: the NULL datum is returned, and every attribute of its row is NULL
CREATE FUNCTION public.s86_whole_null() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s74_item
$$;

-- ---- a view of a schema that is not exposed, which no exposed relation reads: the catalog does not list it
CREATE SCHEMA s86_hidden;
CREATE VIEW s86_hidden.empty_input AS
  SELECT 1 AS n LIMIT 0;

-- the one value returned is `x`
CREATE FUNCTION public.s86_view_hidden() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM s86_hidden.empty_input
$$;

-- an independent arm of the UNION survives beside the view: the values returned are `x` and NULL
CREATE FUNCTION public.s86_view_hidden_survivor() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM s86_hidden.empty_input
  UNION ALL
  SELECT NULL::pg_catalog.text
$$;

-- ---- a function in FROM returns no row: the one value returned is `x`
CREATE FUNCTION public.s86_series_empty() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM pg_catalog.generate_series(1, 0)
$$;

GRANT SELECT ON public.s86_day_spans TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s86_values_lost(), public.s86_values_lost_text(), public.s86_union_lost(),
  public.s86_day_span_text(),
  public.s86_whole_where_false(), public.s86_whole_case_values(), public.s86_whole_null(),
  public.s86_view_hidden(), public.s86_view_hidden_survivor(), public.s86_series_empty()
  TO anon, authenticated, service_role;
