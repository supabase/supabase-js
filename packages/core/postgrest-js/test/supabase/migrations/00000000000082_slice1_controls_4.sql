-- Controls of the fourth conformance round of the routine descriptor. Object prefix `s82_`.

-- ---- one expression the row type may be converted from: no attribute of it is the expression
-- an I/O cast, which the cast functions of `s70_boxed_status` leave out: PostgreSQL converts the one column to the whole
-- row type (`check_sql_fn_retval`), and the attribute is what that row holds
CREATE TYPE public.s82_wrap AS (k pg_catalog.text);
CREATE CAST (pg_catalog.text AS public.s82_wrap) WITH INOUT AS ASSIGNMENT;

CREATE FUNCTION public.s82_wrapped_text() RETURNS SETOF public.s82_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '()'::pg_catalog.text
$$;

-- the expression is of the row type itself: it is the whole row, whatever its attribute holds
CREATE FUNCTION public.s82_wrapped_row() RETURNS SETOF public.s82_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ROW(NULL::pg_catalog.text)::public.s82_wrap
$$;

-- the control: no cast to the row type, so the expression is the attribute
CREATE TYPE public.s82_plain_wrap AS (k pg_catalog.text);
CREATE FUNCTION public.s82_plain_wrapped() RETURNS SETOF public.s82_plain_wrap
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::pg_catalog.text
$$;

-- ---- `IS DISTINCT FROM` in a view whose operator the text of the view does not say
-- an equality of two integers outside `pg_catalog` that returns NULL: the view resolves it when it is created, with the
-- schema of the operator on the path, and `pg_get_viewdef` writes the keyword alone (migration 80, `s80_ops`, is the same
-- for a domain)
CREATE SCHEMA s82_ops;

CREATE FUNCTION s82_ops.int_eq(integer, integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.bool $$;
CREATE OPERATOR s82_ops.= (
  LEFTARG = integer, RIGHTARG = integer, FUNCTION = s82_ops.int_eq
);

SET search_path = s82_ops, public, pg_catalog;
CREATE VIEW public.s82_distinct_int_view AS
  SELECT d.id IS DISTINCT FROM d.id AS b FROM public.s74_deep d;
RESET search_path;

-- the control: two texts, which no operator of the application is the equality of
CREATE VIEW public.s82_distinct_text_view AS
  SELECT d.id::pg_catalog.text IS DISTINCT FROM d.id::pg_catalog.text AS b FROM public.s74_deep d;

CREATE FUNCTION public.s82_distinct_int_view_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT w.b::pg_catalog.text FROM public.s82_distinct_int_view w
$$;

CREATE FUNCTION public.s82_distinct_text_view_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT w.b::pg_catalog.text FROM public.s82_distinct_text_view w
$$;

-- ---- a domain the catalog does not describe, as the operand of `count`
-- `s82_hidden` is no exposed schema and no exposed relation or function is made of its domain: the catalog says nothing
-- of it. PostgreSQL reads the domain as `int8`, so the `count(bigint)` of `personal` (migration 39, which returns NULL)
-- is the function a body that searches `personal` calls
CREATE SCHEMA s82_hidden;
CREATE DOMAIN s82_hidden.big AS pg_catalog.int8;
CREATE TABLE s82_hidden.t (id integer PRIMARY KEY, v s82_hidden.big, label pg_catalog.text);
INSERT INTO s82_hidden.t VALUES (1, 1, 'a'), (2, 2, 'b');

-- the exposed view that makes the table a relation the catalog lists, with the columns it selects: `id`
CREATE VIEW public.s82_hidden_ids AS SELECT id FROM s82_hidden.t;

CREATE FUNCTION public.s82_hidden_count() RETURNS TABLE (n pg_catalog.text)
LANGUAGE sql STABLE SET search_path = personal, pg_catalog AS $$
  SELECT count(t.v)::pg_catalog.text FROM s82_hidden.t t
$$;

-- the control: a text is no operand of `count(bigint)`, so the builtin counts
CREATE FUNCTION public.s82_hidden_count_label() RETURNS TABLE (n pg_catalog.text)
LANGUAGE sql STABLE SET search_path = personal, pg_catalog AS $$
  SELECT count(t.label)::pg_catalog.text FROM s82_hidden.t t
$$;

-- ---- a LIMIT in a derived table or a CTE: the rows it leaves out are none of the query's
-- the derived table returns no row, so the one row that is returned is `x`
CREATE FUNCTION public.s82_limited_subquery() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT q.v FROM (SELECT NULL::pg_catalog.text AS v LIMIT 0) q
$$;

CREATE FUNCTION public.s82_limited_cte() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH q AS (SELECT NULL::pg_catalog.text AS v LIMIT 0)
  SELECT 'x'::public.s74_t10 UNION ALL SELECT q.v FROM q
$$;

-- the control: no LIMIT, so the NULL is returned
CREATE FUNCTION public.s82_unlimited_subquery() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT q.v FROM (SELECT NULL::pg_catalog.text AS v) q
$$;

-- ---- two OUT columns of one type with one name
-- the first is NULL and the second is not: the response presents the second, whatever the types say
CREATE FUNCTION public.s82_collide_equal(OUT pg_catalog.text, OUT column1 pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.text, 'ok'::pg_catalog.text
$$;

-- the control: the later column is the NULL one
CREATE FUNCTION public.s82_collide_equal_late_null(OUT pg_catalog.text, OUT column1 pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ok'::pg_catalog.text, NULL::pg_catalog.text
$$;

GRANT SELECT ON public.s82_distinct_int_view, public.s82_distinct_text_view, public.s82_hidden_ids
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s82_wrapped_text(), public.s82_wrapped_row(), public.s82_plain_wrapped(),
  public.s82_distinct_int_view_union(), public.s82_distinct_text_view_union(),
  public.s82_hidden_count(), public.s82_hidden_count_label(),
  public.s82_limited_subquery(), public.s82_limited_cte(), public.s82_unlimited_subquery(),
  public.s82_collide_equal(), public.s82_collide_equal_late_null()
  TO anon, authenticated, service_role;
