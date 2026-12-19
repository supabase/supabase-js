-- Controls of the thirteenth conformance round of the routine descriptor. Object prefix `s91_`. Two kinds: the name a
-- column has (an unqualified name is never bound to a column whose name the tracer cannot read) and the routines a
-- certificate is given to (only where some legal call runs the body).

-- ---- the name of a column the tracer cannot read binds nothing
-- A scalar subquery that selects a star is named by the column the star expands to: `x` here. `q` has the one column `x`,
-- which is NULL, and it shadows the lateral `o.x`: the function returns one NULL
CREATE FUNCTION public.s91_lateral_shadow() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (VALUES (1)) AS o(x)
  CROSS JOIN LATERAL (
    SELECT x AS v
    FROM (
      SELECT (
        SELECT x.*
        FROM (VALUES (NULL::pg_catalog.int4)) AS x(x)
      )
    ) AS q
  ) AS b
$$;

-- the control: an alias names the subquery's column `y`, so `x` is the lateral `o.x`, which is `1`
CREATE FUNCTION public.s91_lateral_alias() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.v
  FROM (VALUES (1)) AS o(x)
  CROSS JOIN LATERAL (
    SELECT x AS v
    FROM (
      SELECT (
        SELECT x.x AS y
        FROM (VALUES (NULL::pg_catalog.int4)) AS x(x)
      )
    ) AS q
  ) AS b
$$;

-- `JSON_VALUE` names its column `json_value` in PostgreSQL 17, and a cast keeps that name: `"text"` is the parameter, which
-- is `1` when the call leaves it out. The join condition is false, so the row of `r` that survives is the NULL-extended one
CREATE FUNCTION public.s91_json_name("text" pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.id
  FROM (VALUES (1)) AS l(n)
  LEFT JOIN (
    SELECT 1 AS id,
           JSON_VALUE('null'::pg_catalog.jsonb, '$')::pg_catalog.text
  ) AS r ON false
  WHERE "text" IS NOT NULL
$$;

-- the control: an alias names the column, so the filter on it is a filter on the join's own column. The join never
-- matches, the filter removes the NULL-extended row, and the set is empty
CREATE FUNCTION public.s91_json_alias() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.id
  FROM (VALUES (1)) AS l(n)
  LEFT JOIN (
    SELECT 1 AS id,
           JSON_VALUE('null'::pg_catalog.jsonb, '$')::pg_catalog.text AS t
  ) AS r ON false
  WHERE t IS NOT NULL
$$;

-- ---- a certificate needs a legal call that runs the body
-- a domain no value but NULL satisfies: a STRICT set function called with it runs no body, so it returns no row
CREATE DOMAIN public.s91_only_null AS pg_catalog.int4 CHECK (VALUE IS NULL);
-- a domain no value satisfies at all, NULL included: no conversion to it succeeds
CREATE DOMAIN public.s91_never AS pg_catalog.int4 CHECK (VALUE IS NOT NULL AND VALUE IS NULL);

CREATE FUNCTION public.s91_strict_set(p public.s91_only_null DEFAULT NULL) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STRICT STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_strict_table(p public.s91_only_null DEFAULT NULL) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STRICT STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- the whole datum of a row type that is NULL, behind the same argument
CREATE FUNCTION public.s91_strict_boxes(p public.s91_only_null DEFAULT NULL) RETURNS SETOF public.s90_box
LANGUAGE sql STRICT STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;

-- a scalar function whose domain admits no value, NULL included: every conversion of a NULL or an integer to it raises
-- (the declaration holds of those calls). SQL can still pass a NULL that is already of the domain, `(NULL::public.s91_never[])[1]`,
-- and the body returns the NULL: a missed refusal
CREATE FUNCTION public.s91_never_scalar(p public.s91_never DEFAULT NULL) RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- a composite type made with CREATE TYPE, and an array of a domain: types that are not known to admit a call (a missed
-- refusal: a call with the default runs the body, which returns the NULL)
CREATE FUNCTION public.s91_pair_arg(p public.s90_pair DEFAULT NULL) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_domain_array_arg(p public.s91_only_null[] DEFAULT NULL) RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- the controls: a routine with no argument, one of a built-in type, an array of one, and the row type of a table are
-- called, and the body returns the NULL
CREATE FUNCTION public.s91_no_args() RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_int_arg(a pg_catalog.int4 DEFAULT 1) RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STRICT STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_array_arg(a pg_catalog.int4[] DEFAULT '{}') RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_scalar_arg(a pg_catalog.text DEFAULT 'a') RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s91_box_arg(b public.s90_box DEFAULT NULL) RETURNS SETOF public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;
