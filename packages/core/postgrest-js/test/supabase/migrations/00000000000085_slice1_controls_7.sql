-- Controls of the seventh conformance round of the routine descriptor. Object prefix `s85_`.

-- ---- an interval field is a modifier of the type, which PostgreSQL applies when a value is assigned to it
-- `interval day` clears the time of `01:00:00`: the row a function returns is not the stored one
CREATE TABLE public.s85_spans (id integer PRIMARY KEY, d interval NOT NULL);
INSERT INTO public.s85_spans VALUES (1, interval '1 hour');

CREATE TYPE public.s85_day_row AS (id integer, d interval day);
CREATE TYPE public.s85_plain_row AS (id integer, d interval);

CREATE FUNCTION public.s85_day_rows() RETURNS SETOF public.s85_day_row
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id, d FROM public.s85_spans
$$;

-- the control: the attribute is plain `interval`, and the stored value is returned as it is
CREATE FUNCTION public.s85_plain_rows() RETURNS SETOF public.s85_plain_row
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id, d FROM public.s85_spans
$$;

-- ---- a domain over an interval with fields, under a CASE with no ELSE, converted to text
-- the one value returned is `1 second`, which is not NULL
CREATE FUNCTION public.s85_dur_text() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN true THEN '1 second'::public.s84_dur END)::pg_catalog.text
$$;

-- ---- a whole datum of a domain chain over `s74_item`, where the NULL is not in a row that is returned
-- the LIMIT removes the only datum: no row is returned
CREATE FUNCTION public.s85_whole_null_limit0() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s74_item LIMIT 0
$$;

-- the CASE has no ELSE, and its one condition is true: the one row returned is `(1,1,x)`
CREATE FUNCTION public.s85_whole_case_true() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN true THEN '(1,1,x)'::public.s74_item END
$$;

-- the control: the NULL datum is returned, and every attribute of its row is NULL
CREATE FUNCTION public.s85_whole_null() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s74_item
$$;

-- ---- a CTE the tracer cannot read, and a view that is empty
-- both arms of the CTE are empty (the range function has no column alias list, which the tracer does not read): the
-- one row returned is `x`
CREATE FUNCTION public.s85_cte_unread() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH q AS (
    (SELECT * FROM pg_catalog.generate_series(1, 1) LIMIT 0)
    UNION ALL
    (SELECT 2 LIMIT 0)
  )
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM q
$$;

-- an independent arm of the UNION survives beside the CTE
CREATE FUNCTION public.s85_cte_unread_survivor() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH q AS (
    (SELECT * FROM pg_catalog.generate_series(1, 1) LIMIT 0)
    UNION ALL
    (SELECT 2 LIMIT 0)
  )
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM q
  UNION ALL
  SELECT NULL::pg_catalog.text
$$;

-- the view is empty by its LIMIT. The tracer reads this definition: the one it cannot read is a catalog the test hands it
CREATE VIEW public.s85_empty_view AS
  (SELECT * FROM pg_catalog.generate_series(1, 1) LIMIT 0)
  UNION ALL
  (SELECT 2 LIMIT 0);

CREATE FUNCTION public.s85_view_unread() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM public.s85_empty_view
$$;

GRANT SELECT ON public.s85_spans, public.s85_empty_view TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s85_day_rows(), public.s85_plain_rows(), public.s85_dur_text(),
  public.s85_whole_null_limit0(), public.s85_whole_case_true(), public.s85_whole_null(),
  public.s85_cte_unread(), public.s85_cte_unread_survivor(),
  public.s85_view_unread()
  TO anon, authenticated, service_role;
