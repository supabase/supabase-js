-- Controls of the fifth conformance round of the routine descriptor. Object prefix `s83_`.

-- ---- a negative numeric scale (PostgreSQL 15): `format_type` prints `numeric(10,-2)`, which is the type `numeric`
-- a composite whose attribute has it, returned by a set-returning function: `Returns` and the planned call read one type
CREATE TYPE public.s83_money AS (amount pg_catalog.numeric(10,-2));

CREATE FUNCTION public.s83_money_rows() RETURNS SETOF public.s83_money
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 12300::pg_catalog.numeric(10,-2)
$$;

-- a domain over it, as the operand of `count`: PostgreSQL reads the domain as `numeric`. No `count(numeric)` of an exposed
-- schema exists (`personal.count(bigint)` of migration 39 takes no numeric), so the builtin aggregate counts
CREATE DOMAIN public.s83_amt AS pg_catalog.numeric(10,-2);
CREATE TABLE public.s83_amounts (id integer PRIMARY KEY, amount public.s83_amt);
INSERT INTO public.s83_amounts VALUES (1, 1200);

CREATE FUNCTION public.s83_amount_count() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = personal, pg_catalog AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT count(t.amount)::pg_catalog.text FROM public.s83_amounts t
$$;

-- ---- a LIMIT in a view, and an input that a LIMIT leaves empty
-- the view returns no row, so the one row that is returned is `x`
CREATE VIEW public.s83_no_rows AS SELECT NULL::pg_catalog.text AS v LIMIT 0;

CREATE FUNCTION public.s83_limited_view() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT q.v FROM public.s83_no_rows q
$$;

-- the arm makes its NULL of an input that has no row
CREATE FUNCTION public.s83_limited_input() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text FROM (SELECT 1 LIMIT 0) q
$$;

-- the controls: no LIMIT, so the NULL is returned
CREATE VIEW public.s83_one_row AS SELECT NULL::pg_catalog.text AS v;

CREATE FUNCTION public.s83_unlimited_view() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT q.v FROM public.s83_one_row q
$$;

CREATE FUNCTION public.s83_unlimited_input() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text FROM (SELECT 1) q
$$;

-- ---- an expression that is the row type itself, of one attribute: the NULL datum is a row whose attribute is NULL
CREATE FUNCTION public.s83_null_box() RETURNS SETOF public.s82_plain_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s82_plain_wrap
$$;

GRANT SELECT ON public.s83_amounts, public.s83_no_rows, public.s83_one_row
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s83_money_rows(), public.s83_amount_count(),
  public.s83_limited_view(), public.s83_limited_input(),
  public.s83_unlimited_view(), public.s83_unlimited_input(),
  public.s83_null_box()
  TO anon, authenticated, service_role;
