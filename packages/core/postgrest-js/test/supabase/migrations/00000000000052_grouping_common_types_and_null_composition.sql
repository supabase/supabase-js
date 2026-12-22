-- The exact type of what a grouping item is compared with, and what is NULL for every row and what only for some: the
-- common type of VALUES rows and COALESCE arguments (a domain meeting a literal is its base type, two numeric types the
-- wider one), the result type of an aggregate over all its arguments, the array type without a written rank, a bare type
-- name along the search path (`pg_catalog` first where the path does not name it), an uncertainty one subtree has, a
-- NULL a CTE column carries, a COALESCE of conditional NULLs or of outer joins' NULLs, and a domain no list of the
-- catalog has. The enum, the cast function and the tables are those of migrations 0
-- and 48.
-- The rows of this migration are the ids 9800-9849: 9800-9802 (s52_notes) and 9810-9812 (s52_statuses).

CREATE DOMAIN public.s52_tag AS text;
CREATE DOMAIN public.s52_amount AS bigint;

CREATE TABLE public.s52_notes (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  body text NOT NULL,
  tag public.s52_tag
);
INSERT INTO public.s52_notes (id, account_id, body, tag) VALUES
  (9800, 1, 'a', 'x'), (9801, 1, 'b', NULL), (9802, 2, 'c', 'y');

CREATE TABLE public.s52_statuses (
  id bigint PRIMARY KEY,
  status public.user_status
);
INSERT INTO public.s52_statuses (id, status) VALUES (9810, 'ONLINE'), (9811, 'OFFLINE'), (9812, NULL);

-- ---- the type of VALUES rows, and of COALESCE arguments, is their common type
-- a domain that meets a literal of no type is its base type (only inputs that are all the domain keep it): the cast to
-- the domain is another expression, and the grand total row has no `present`
CREATE FUNCTION public.s52_values_domain_literal() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::public.s52_tag), ('b'))
  SELECT x IS NOT NULL AS present, count(*) AS n
  FROM s GROUP BY (x::public.s52_tag IS NOT NULL), ROLLUP (x IS NOT NULL)
$$;

-- the control: every row is the domain, the cast to it is the identity, and `present` is in every set
CREATE FUNCTION public.s52_values_domain_all() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::public.s52_tag), ('b'::public.s52_tag))
  SELECT x IS NOT NULL AS present, count(*) AS n
  FROM s GROUP BY (x::public.s52_tag IS NOT NULL), ROLLUP (x IS NOT NULL)
$$;

-- rows that all have no type are text: the cast to text is the identity, and the grand total row has no label
CREATE FUNCTION public.s52_values_text_rollup() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('one'), ('two'))
  SELECT x AS label, count(*) AS n FROM s GROUP BY ROLLUP (x::text)
$$;

CREATE FUNCTION public.s52_values_text_kept() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('one'), ('two'))
  SELECT x AS label, count(*) AS n FROM s GROUP BY x::text, ROLLUP (x)
$$;

-- two numeric types are the wider one
CREATE FUNCTION public.s52_values_numeric_rollup() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES (1), (2::bigint))
  SELECT x AS k, count(*) AS n FROM s GROUP BY ROLLUP (x::bigint)
$$;

CREATE FUNCTION public.s52_values_numeric_kept() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES (1), (2::bigint))
  SELECT x AS k, count(*) AS n FROM s GROUP BY x::bigint, ROLLUP (x)
$$;

-- the same rule for a COALESCE: a domain and a literal are text
CREATE FUNCTION public.s52_coalesce_domain_literal() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT coalesce(t.tag, 'none') AS x FROM public.s52_notes t)
  SELECT x AS label, count(*) AS n FROM s GROUP BY ROLLUP (x::text)
$$;

CREATE FUNCTION public.s52_coalesce_text_kept() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT coalesce(t.tag, 'none') AS x FROM public.s52_notes t)
  SELECT x AS label, count(*) AS n FROM s GROUP BY x::text, ROLLUP (x)
$$;

-- ---- the result type of an aggregate is the one all its arguments give
-- `string_agg(unknown, bytea)` is the bytea one: the cast to text is another expression
CREATE FUNCTION public.s52_string_agg_bytea() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg('x', ','::bytea) AS x FROM public.s52_notes GROUP BY account_id)
  SELECT x::text AS label, count(*) AS n FROM s GROUP BY x, ROLLUP (x::text)
$$;

-- the control: the text one, whose cast to text is the identity
CREATE FUNCTION public.s52_string_agg_text() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg('x', ',') AS x FROM public.s52_notes GROUP BY account_id)
  SELECT x::text AS label, count(*) AS n FROM s GROUP BY x, ROLLUP (x::text)
$$;

-- ---- an array type has no written rank
-- `bigint[][]` is `bigint[]`: the cast is the identity, and the grand total row has no `missing`
CREATE FUNCTION public.s52_array_rank_rollup() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(id) AS x FROM public.s52_notes)
  SELECT (x::bigint[] IS NULL) AS missing, count(*) AS n FROM s GROUP BY ROLLUP (x::bigint[][] IS NULL)
$$;

-- the control: the item is the selected one in every set
CREATE FUNCTION public.s52_array_rank_item() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(id) AS x FROM public.s52_notes)
  SELECT (x::bigint[] IS NULL) AS missing, count(*) AS n
  FROM s GROUP BY (x::bigint[][] IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- a bare type name is the first definition along the search path
-- `public.s52_amount` comes before `pg_catalog`, and is another type than the column: the cast is another expression
CREATE FUNCTION public.s52_bare_domain_target() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT t.id, count(*) AS n FROM s52_notes t GROUP BY t.id::s52_amount, ROLLUP (t.id)
$$;

-- the control: `public` has no `int8`, so the cast is the builtin identity and `id` is in every set
CREATE FUNCTION public.s52_bare_builtin_target() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT t.id, count(*) AS n FROM s52_notes t GROUP BY t.id::int8, ROLLUP (t.id)
$$;

-- ---- an uncertainty in one subtree hides no difference proven in another
-- the item is the text of the selected expression: a cast to another type, whose operand has a typed literal
CREATE FUNCTION public.s52_typed_literal_other_item() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id + '1'::bigint AS k, count(*) AS n
  FROM public.s52_notes t GROUP BY (t.id + '1'::bigint)::text, ROLLUP (t.id + '1'::bigint)
$$;

-- the control: the conversion to its own type is the identity
CREATE FUNCTION public.s52_typed_literal_same_item() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id + '1'::bigint AS k, count(*) AS n
  FROM public.s52_notes t GROUP BY (t.id + '1'::bigint)::bigint, ROLLUP (t.id + '1'::bigint)
$$;

-- ---- a NULL that is there for every row is carried through the CTE
-- `fallback` is NULL in every row: the set that omits `id` has the COALESCE NULL
CREATE FUNCTION public.s52_null_column_fallback() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT id, NULL::bigint AS fallback FROM public.s52_notes)
  SELECT coalesce(id, fallback) AS k, count(*) AS n FROM s GROUP BY GROUPING SETS ((id), (fallback))
$$;

-- the control: a value in every row, which the set that omits `id` has
CREATE FUNCTION public.s52_value_column_fallback() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT id, 0::bigint AS fallback FROM public.s52_notes)
  SELECT coalesce(id, fallback) AS k, count(*) AS n FROM s GROUP BY GROUPING SETS ((id), (fallback))
$$;

-- ---- a COALESCE of two conditional NULLs is NULL in no set
-- where the status is NULL (the group of NULL statuses and the grand total row) the second CASE has a value
CREATE FUNCTION public.s52_coalesce_two_cases() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    (CASE WHEN u.status IS NOT NULL THEN u.status END)::text,
    (CASE WHEN u.status IS NULL THEN 'OFFLINE'::public.user_status END)::text
  ) AS label, count(*) AS n
  FROM public.s52_statuses u GROUP BY ROLLUP (u.status)
$$;

-- the control: a NULL constant is NULL in every set, so the grand total row has the CASE's NULL
CREATE FUNCTION public.s52_coalesce_null_and_case() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(NULL::text, (CASE WHEN u.status IS NOT NULL THEN u.status END)::text) AS label, count(*) AS n
  FROM public.s52_statuses u GROUP BY ROLLUP (u.status)
$$;

-- ---- a domain that no list of the catalog has keeps the cast function of its base type
-- `s52_private.body_status` is used by this body only (no column or function of the exposed schemas has it); the cast
-- function of migration 48 (`public.user_status AS boolean`, false for NULL) is the one a domain over the enum follows
CREATE SCHEMA s52_private;
CREATE DOMAIN s52_private.body_status AS public.user_status;

CREATE FUNCTION public.s52_body_domain_cast() RETURNS TABLE (online boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (u.status::s52_private.body_status)::boolean AS online, count(*) AS n
  FROM public.s52_statuses u GROUP BY ROLLUP (u.status::s52_private.body_status)
$$;

-- ---- `pg_catalog` is searched first where the path does not name it
-- `public` is the only schema of the path, so the bare `s52_amount` is its domain (no `pg_catalog` type has the name)
CREATE FUNCTION public.s52_bare_domain_target_implicit() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT t.id, count(*) AS n FROM s52_notes t GROUP BY t.id::s52_amount, ROLLUP (t.id)
$$;

-- `pg_catalog` named first: the same domain
CREATE FUNCTION public.s52_bare_domain_target_catalog_first() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT t.id, count(*) AS n FROM s52_notes t GROUP BY t.id::s52_amount, ROLLUP (t.id)
$$;

-- the control: `int8` is a `pg_catalog` type, so the cast is the identity and `id` is in every set
CREATE FUNCTION public.s52_bare_builtin_target_implicit() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT t.id, count(*) AS n FROM s52_notes t GROUP BY t.id::int8, ROLLUP (t.id)
$$;

-- ---- the NULLs of two outer joins are not a condition's
-- no join matches the row 9802, which is the one with a NULL label
CREATE FUNCTION public.s52_coalesce_two_joins() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a.body, b.body) AS label
  FROM public.s52_notes t
  LEFT JOIN public.s52_notes a ON a.id = t.id + 1
  LEFT JOIN public.s52_notes b ON b.id = t.id + 2
$$;

-- the control: the CASE has a value exactly where the join missed
CREATE FUNCTION public.s52_coalesce_join_and_case() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a.body, CASE WHEN a.id IS NULL THEN t.body END) AS label
  FROM public.s52_notes t LEFT JOIN public.s52_notes a ON a.id = t.id + 1
$$;

GRANT USAGE ON SCHEMA s52_private TO anon, authenticated, service_role;
GRANT SELECT ON public.s52_notes, public.s52_statuses TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s52_values_domain_literal(), public.s52_values_domain_all(),
  public.s52_values_text_rollup(), public.s52_values_text_kept(),
  public.s52_values_numeric_rollup(), public.s52_values_numeric_kept(),
  public.s52_coalesce_domain_literal(), public.s52_coalesce_text_kept(),
  public.s52_string_agg_bytea(), public.s52_string_agg_text(),
  public.s52_array_rank_rollup(), public.s52_array_rank_item(),
  public.s52_bare_domain_target(), public.s52_bare_builtin_target(),
  public.s52_typed_literal_other_item(), public.s52_typed_literal_same_item(),
  public.s52_null_column_fallback(), public.s52_value_column_fallback(),
  public.s52_coalesce_two_cases(), public.s52_coalesce_null_and_case(),
  public.s52_body_domain_cast(),
  public.s52_bare_domain_target_implicit(), public.s52_bare_domain_target_catalog_first(),
  public.s52_bare_builtin_target_implicit(),
  public.s52_coalesce_two_joins(), public.s52_coalesce_join_and_case()
TO anon, authenticated, service_role;
