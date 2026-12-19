-- Controls of the fourteenth conformance round of the routine descriptor. Object prefix `s92_`. Three kinds: the name a
-- column has (a star keeps the name of what it expands to, an alias or not), the namespace a name is read in (a USING
-- alias, the nearest relation of a qualifier) and the routines a certificate is given to (no overload of the same name, a
-- type with an ordinary value).

-- ---- an alias on a star does not name the column
-- PostgreSQL expands `x.*` before it applies the alias, so the scalar subquery's column is `x`, not `y`. It is the one
-- NULL, which shadows the lateral `o.x`: the function returns one NULL
CREATE FUNCTION public.s92_star_alias_shadow() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (VALUES (1)) AS o(x)
  CROSS JOIN LATERAL (
    SELECT x AS v
    FROM (
      SELECT (
        SELECT x.* AS y
        FROM (VALUES (NULL::pg_catalog.int4)) AS x(x)
      )
    ) AS q
  ) AS b
$$;

-- `s91_json_name` with one more column, the star of a scalar subquery that carries an alias: the columns of `r` are `id`,
-- `k` and `json_value`, so `"text"` is the parameter, which is `1` when the call leaves it out. The join never matches and
-- the one row that is left is the NULL-extended one
CREATE FUNCTION public.s92_json_star_alias("text" pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.id
  FROM (VALUES (1)) AS l(n)
  LEFT JOIN (
    SELECT 1 AS id,
           (SELECT a.* AS "text"
            FROM (VALUES (NULL::pg_catalog.int4)) AS a(k)),
           JSON_VALUE('null'::pg_catalog.jsonb, '$')::pg_catalog.text
  ) AS r ON false
  WHERE "text" IS NOT NULL
$$;

-- ---- a USING alias is a namespace of the merged columns
-- the inner `u` holds the merged `"text"`, the NULL of `l`: the function returns one NULL, not the outer `u."text"`
CREATE FUNCTION public.s92_using_alias() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (
    SELECT 1 AS "text",
           JSON_VALUE('null'::pg_catalog.jsonb, '$')::pg_catalog.text
  ) AS u
  CROSS JOIN LATERAL (
    SELECT u."text" AS v
    FROM (VALUES (NULL::pg_catalog.int4)) AS l("text")
    LEFT JOIN (VALUES (1)) AS r("text")
      USING ("text") AS u
  ) AS b
$$;

-- the control: a USING with no alias merges the same columns and nothing else, and the value is `1`
CREATE FUNCTION public.s92_using_plain() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT n AS v
  FROM (VALUES (1)) AS l(n)
  JOIN (VALUES (1)) AS r(n) USING (n)
$$;

-- ---- the nearest relation of a qualifier decides
-- `q.s92_wrap` is read in the nearer `q`, which has no such column: it is the call `s92_wrap(q)`, and never the column of
-- the enclosing `q`
CREATE FUNCTION public.s92_wrap(record) RETURNS pg_catalog.int4
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN NULL;
END
$$;

CREATE FUNCTION public.s92_call_shadow() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.v
  FROM (VALUES (1)) AS q(s92_wrap)
  CROSS JOIN LATERAL (
    SELECT q.s92_wrap AS v
    FROM (VALUES ('x')) AS q(z)
  ) AS b
$$;

-- a set-returning function that returns no row, called in functional notation on the nearer `q` (`s92_empty_keys(q)`):
-- the sort removes the one row, and the scalar subquery is NULL. `q` of the outer query has the column
CREATE FUNCTION public.s92_empty_keys(record) RETURNS SETOF pg_catalog.int4
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN;
END
$$;

CREATE FUNCTION public.s92_exists_shadow() RETURNS TABLE (v pg_catalog.bool)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.v
  FROM (VALUES (1)) AS q(s92_empty_keys)
  CROSS JOIN LATERAL (
    SELECT (
      SELECT EXISTS (SELECT 1)
      ORDER BY q.s92_empty_keys
    ) AS v
    FROM (SELECT JSON_VALUE('null'::pg_catalog.jsonb, '$')) AS q
  ) AS b
$$;

-- the control: `q` has the column, so the sort calls no function and the subquery returns its one row, true
CREATE FUNCTION public.s92_exists_column() RETURNS TABLE (v pg_catalog.bool)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.v
  FROM (VALUES (1)) AS q(k)
  CROSS JOIN LATERAL (
    SELECT (
      SELECT EXISTS (SELECT 1)
      ORDER BY q.k
    ) AS v
  ) AS b
$$;

-- ---- a certificate needs a call that resolves to the routine
-- two overloads: a call with one argument is ambiguous between them, and a call with two is the second's. No call runs the
-- body of the first
CREATE FUNCTION public.s92_ovl(p pg_catalog.int4) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s92_ovl(p pg_catalog.int4, extra pg_catalog.int4 DEFAULT 0) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1
$$;

-- the same pair for a function that returns a table
CREATE FUNCTION public.s92_ovl_t(p pg_catalog.int4) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s92_ovl_t(p pg_catalog.int4, extra pg_catalog.int4 DEFAULT 0) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1
$$;

-- the control: the same body as `s92_ovl(integer)` with no sibling, called with its one argument
CREATE FUNCTION public.s92_single(p pg_catalog.int4 DEFAULT 1) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- ---- a type no ordinary value of which exists
-- `gtsvector` is the internal key of a GiST index: its input function always raises. A STRICT function is called with NULL
-- or with its default, which is NULL: the body runs for no call, and the set is empty
CREATE FUNCTION public.s92_gts(p pg_catalog.gtsvector DEFAULT NULL) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STRICT STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- the control: an array of it is a value (the empty array), so the call runs the body
CREATE FUNCTION public.s92_gts_array(p pg_catalog.gtsvector[] DEFAULT '{}') RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;
