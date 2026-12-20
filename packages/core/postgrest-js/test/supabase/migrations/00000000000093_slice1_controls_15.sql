-- Controls of the fifteenth conformance round of the routine descriptor. Object prefix `s93_`. Three kinds: the namespace
-- of a FROM item the tracer does not read (it has a name too, and a qualifier is read in it), the scope a CTE is read in
-- (that of the query around it), and the routines a certificate is given to (no routine of the same name, of any kind).

-- ---- a FROM item the tracer does not read has a name
-- `JSON_TABLE` with no alias is the relation `json_table`: `"json_table".x` is its `x`, which is NULL where the property is
-- missing, and never the `x` of the enclosing `"json_table"`
CREATE FUNCTION public.s93_json_table_name() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (
    SELECT 1 AS x,
           (SELECT a.* AS x FROM (VALUES (2)) AS a(k))
  ) AS "json_table"
  CROSS JOIN LATERAL (
    SELECT "json_table".x AS v
    FROM JSON_TABLE(
      '{}'::pg_catalog.jsonb, '$'
      COLUMNS (x pg_catalog.int4 PATH '$.missing' NULL ON EMPTY)
    )
  ) AS b
$$;

-- the same for `XMLTABLE`, the relation `xmltable`
CREATE FUNCTION public.s93_xmltable_name() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (SELECT 1 AS x) AS "xmltable"
  CROSS JOIN LATERAL (
    SELECT "xmltable".x AS v
    FROM XMLTABLE('/a' PASSING '<a/>' COLUMNS x pg_catalog.int4 PATH 'b')
  ) AS b
$$;

-- a function in FROM that is no function call is named by the expression: `COALESCE(...)` is the relation `coalesce`,
-- whose one column is `coalesce`
CREATE FUNCTION public.s93_expression_name() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (SELECT 1 AS "coalesce") AS "coalesce"
  CROSS JOIN LATERAL (
    SELECT "coalesce"."coalesce" AS v
    FROM COALESCE(NULL::pg_catalog.int4, NULL::pg_catalog.int4)
  ) AS b
$$;

-- the control: no item of the inner query has the qualifier, so it is the enclosing relation's, and the column is `1`
CREATE FUNCTION public.s93_outer_qualifier() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (SELECT 1 AS x) AS "json_table"
  CROSS JOIN LATERAL (
    SELECT "json_table".x AS v
    FROM (SELECT 2) AS other(k)
  ) AS b
$$;

-- ---- a CTE is read in the scope of the query around it
-- the CTE inside the LATERAL item reads the relation `s93_probe` of the enclosing query. It has no column
-- `s92_empty_keys`, so the sort is the call `s92_empty_keys(s93_probe)` (a set-returning function that returns no row):
-- the one row of the scalar subquery is removed, and the subquery is NULL. The parameter of that name is not read
CREATE FUNCTION public.s93_probe(s92_empty_keys pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.bool)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.v
  FROM (VALUES (1)) AS s93_probe(k)
  CROSS JOIN LATERAL (
    WITH c AS (
      SELECT (
        SELECT EXISTS (SELECT 1)
        ORDER BY s93_probe.s92_empty_keys
      ) AS v
    )
    SELECT c.v FROM c
  ) AS b
$$;

-- the control: the CTE reads a column of the enclosing query, which is the one row's `1`
CREATE FUNCTION public.s93_cte_outer() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (VALUES (1)) AS o(k)
  CROSS JOIN LATERAL (
    WITH c AS (SELECT o.k AS v)
    SELECT c.v FROM c
  ) AS b
$$;

-- ---- a certificate needs a call that resolves to the routine, whatever the other routines of the name are
-- the procedure has the name of the function and an argument with a default: a call with no argument is ambiguous between
-- the two, and a call with one is the procedure's. No call runs the body of the function
CREATE FUNCTION public.s93_mix() RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE PROCEDURE public.s93_mix(p pg_catalog.int4 DEFAULT 0)
LANGUAGE plpgsql AS $$
BEGIN
  NULL;
END
$$;

-- the control: the same function with no sibling, and the call runs its body
CREATE FUNCTION public.s93_sole() RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- two overloads whose one-argument calls are each the call of one: `s93_reach(1)` runs the first, which returns the NULL.
-- A certificate is not given to an overload (a missed refusal)
CREATE FUNCTION public.s93_reach(p pg_catalog.int4) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s93_reach(p pg_catalog.text) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1
$$;
