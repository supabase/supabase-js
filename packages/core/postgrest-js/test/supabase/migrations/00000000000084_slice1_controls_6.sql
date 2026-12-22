-- Controls of the sixth conformance round of the routine descriptor. Object prefix `s84_`.

-- ---- an interval field modifier: `format_type` prints the base of a domain over `interval day to second` with the fields
-- PostgreSQL reads the domain as `interval`. No `count(interval)` of an exposed schema exists in the database (the
-- catalog the test hands the tracer has one that returns NULL), so the builtin aggregate counts
CREATE DOMAIN public.s84_dur AS interval day to second;
CREATE TABLE public.s84_durations (id integer PRIMARY KEY, duration public.s84_dur);
INSERT INTO public.s84_durations VALUES (1, '1 second');

CREATE FUNCTION public.s84_duration_count() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = personal, pg_catalog AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT count(t.duration)::pg_catalog.text FROM public.s84_durations t
$$;

-- ---- a one attribute row type, where the expression that is the row type itself is not NULL in a returned row
-- the CASE has no ELSE, and its one condition is true: the one row returned is `(ok)`
CREATE FUNCTION public.s84_case_true() RETURNS SETOF public.s82_plain_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN true THEN '(ok)'::public.s82_plain_wrap END
$$;

-- the NULL datum is removed by the LIMIT: no row is returned
CREATE FUNCTION public.s84_null_limit0() RETURNS SETOF public.s82_plain_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s82_plain_wrap LIMIT 0
$$;

-- ---- a set operation in a derived table
-- both arms are limited and leave no row, so the derived table is empty and the one row returned is `x`
CREATE FUNCTION public.s84_empty_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM ((SELECT 1 LIMIT 0) UNION ALL (SELECT 2 LIMIT 0)) q
$$;

-- the intersection has no row: its right arm has none
CREATE FUNCTION public.s84_intersect_limited() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  (SELECT NULL::pg_catalog.text INTERSECT (SELECT NULL::pg_catalog.text LIMIT 0))
$$;

-- the controls: no LIMIT, so the NULL is returned
CREATE FUNCTION public.s84_unlimited_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text FROM ((SELECT 1) UNION ALL (SELECT 2)) q
$$;

CREATE FUNCTION public.s84_intersect_unlimited() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  (SELECT NULL::pg_catalog.text INTERSECT SELECT NULL::pg_catalog.text)
$$;

-- an arm that survives on its own: the UNION has a limited arm and an unlimited one that is NULL
CREATE FUNCTION public.s84_union_survivor() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text
  UNION ALL
  (SELECT 'y'::pg_catalog.text LIMIT 0)
$$;

GRANT SELECT ON public.s84_durations TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s84_duration_count(),
  public.s84_case_true(), public.s84_null_limit0(),
  public.s84_empty_union(), public.s84_intersect_limited(),
  public.s84_unlimited_union(), public.s84_intersect_unlimited(), public.s84_union_survivor()
  TO anon, authenticated, service_role;
