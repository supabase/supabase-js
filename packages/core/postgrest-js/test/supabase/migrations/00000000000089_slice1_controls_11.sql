-- Controls of the eleventh conformance round of the routine descriptor. Object prefix `s89_`.

-- ---- a scalar subquery that selects a star takes the name of the column the star expands to
-- the subquery's column is `x`, not `r`: the outer `r` is the parameter, which is never NULL, so the row of the NULL
-- stays. A name the tracer read from the star (`r`) would bind `r` to the derived column and prove it
CREATE FUNCTION public.s89_star_sublink(r pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.*
  FROM (
    SELECT (
      SELECT r.*
      FROM (VALUES (NULL::pg_catalog.text)) AS r(x)
    )::pg_catalog.text
  ) AS q
  WHERE r IS NOT NULL
$$;

-- the control: the subquery's column is named `r` by an alias, so the outer `r` is that column. It is NULL, the filter
-- removes its row, and the rows that remain are never NULL
CREATE FUNCTION public.s89_star_sublink_alias(r pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.*
  FROM (
    SELECT (
      SELECT n.x AS r
      FROM (VALUES (NULL::pg_catalog.text)) AS n(x)
    )::pg_catalog.text
  ) AS q
  WHERE r IS NOT NULL
$$;

-- ---- every CTE of a recursive WITH is visible to every member
-- `q` reads the CTE below it, whose `label` is NULL, not the table of the same name: the rows are `x`, NULL and NULL
CREATE FUNCTION public.s89_cte_forward() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH RECURSIVE
    q AS (
      SELECT label FROM s74_owner
    ),
    s74_owner(n, label) AS (
      SELECT 1, NULL::pg_catalog.text
      UNION ALL
      SELECT n + 1, label FROM s74_owner WHERE n < 2
    ) SEARCH DEPTH FIRST BY n SET seq
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT label FROM q
$$;

-- the control: the same reading of the CTE above it, in a recursive WITH
CREATE FUNCTION public.s89_cte_backward() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH RECURSIVE
    a AS (
      SELECT 'ok'::pg_catalog.text AS label
    ),
    b AS (
      SELECT label FROM a
    )
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT label FROM b
$$;

-- the control: a plain WITH reads an earlier CTE as before
CREATE FUNCTION public.s89_cte_plain() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH
    a AS (
      SELECT 'ok'::pg_catalog.text AS label
    ),
    b AS (
      SELECT label FROM a
    )
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT label FROM b
$$;
