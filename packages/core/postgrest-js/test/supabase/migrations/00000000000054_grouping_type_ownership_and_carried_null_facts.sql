-- What a grouping item is compared with and what a NULL fact survives: the names `pg_catalog` owns (a bare cast target
-- of one is its type wherever the path puts the schema of a type of that name), the one type a CASE, a COALESCE or a
-- VALUES settles on (text, varchar and bpchar keep the first input's type, a CASE reads its ELSE first), a cast that an
-- operator may supply itself, two casts to different types, the CASE-conditional NULLs a COALESCE, a UNION, a VALUES, an
-- INTERSECT and a grouping set carry, and an aggregate over a domain.
-- The rows of this migration are the ids 9900-9949: 9900-9902 (s54_items).
-- `public.xid8` is the one object without the prefix: a bare `xid8` is the type of `pg_catalog` whichever schema defines
-- one, and the tracer sees the schemas the project exposes, so the domain that shows this is in `public`.

CREATE DOMAIN public.xid8 AS text;
CREATE DOMAIN public.s54_short AS varchar;
CREATE DOMAIN public.s54_tag AS text;

CREATE TABLE public.s54_items (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  body text,
  tag public.s54_tag,
  status public.user_status
);
INSERT INTO public.s54_items (id, account_id, body, tag, status) VALUES
  (9900, 1, 'a', 'x', 'ONLINE'), (9901, 1, 'b', NULL, NULL), (9902, 2, NULL, 'y', 'OFFLINE');

-- ---- a name `pg_catalog` owns is its type, where the path does not list the schema first
-- the path names `public` only: `pg_catalog` is searched first, so `xid8` is the type of `pg_catalog`, `x` is another
-- one, the cast is no identity, and the grand total row has no `missing`
CREATE FUNCTION public.s54_owned_name_implicit() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('42'::public.xid8))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::xid8 IS NULL), ROLLUP (x IS NULL)
$$;

-- the path names `pg_catalog` first
CREATE FUNCTION public.s54_owned_name_catalog_first() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('42'::public.xid8))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::xid8 IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the path names `pg_catalog` after `public`, so the name is the domain of `public`, the cast is the
-- identity, and `missing` is in every set
CREATE FUNCTION public.s54_owned_name_after_schema() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('42'::public.xid8))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::xid8 IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- one type for what a COALESCE, a CASE and VALUES give a column
-- the CASE is text (no input has a type), the inner COALESCE is varchar, the outer one is text (the first input
-- decides), so `array_agg` is text[], the cast to varchar[] converts, and the grand total row has no `missing`
CREATE FUNCTION public.s54_coalesce_text_first() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (
    SELECT array_agg(coalesce(CASE WHEN i.id = 9900 THEN 'first' END, coalesce(i.body::public.s54_short, 'other'))) AS x
    FROM public.s54_items i GROUP BY i.account_id
  )
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar[] IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the varchar COALESCE is the first input, so the type is varchar and the cast to varchar[] is the identity
CREATE FUNCTION public.s54_coalesce_varchar_first() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (
    SELECT array_agg(coalesce(coalesce(i.body::public.s54_short, 'other'), CASE WHEN i.id = 9900 THEN 'first' END)) AS x
    FROM public.s54_items i GROUP BY i.account_id
  )
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar[] IS NULL), ROLLUP (x IS NULL)
$$;

-- the first row decides: text, so the cast to varchar converts
CREATE FUNCTION public.s54_values_text_first() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::text), ('b'::varchar))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: varchar first, so the cast to varchar is the identity
CREATE FUNCTION public.s54_values_varchar_first() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (VALUES ('a'::varchar), ('b'::text))
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar IS NULL), ROLLUP (x IS NULL)
$$;

-- a CASE reads its ELSE first: text, though the branch is varchar
CREATE FUNCTION public.s54_case_else_text() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT CASE WHEN i.id = 9900 THEN 'a'::varchar ELSE 'b'::text END AS x FROM public.s54_items i)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar IS NULL), ROLLUP (x IS NULL)
$$;

-- the control: the ELSE is varchar, the branch text: varchar
CREATE FUNCTION public.s54_case_else_varchar() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT CASE WHEN i.id = 9900 THEN 'a'::text ELSE 'b'::varchar END AS x FROM public.s54_items i)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::varchar IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- a cast an operator may supply itself is no difference
-- `t.id + 1::numeric` converts `t.id` to numeric as the cast of the selected expression does: one expression, `k` is in
-- every set
CREATE FUNCTION public.s54_operand_cast_implicit() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id::numeric + '1'::numeric AS k, count(*) AS n
  FROM public.s54_items t GROUP BY t.id + '1'::numeric, ROLLUP (t.id::numeric + '1'::numeric)
$$;

-- the control: the item converts `t.id` to float8, which is another expression of another type
CREATE FUNCTION public.s54_operand_cast_other_type() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.id::numeric + '1'::numeric AS k, count(*) AS n
  FROM public.s54_items t GROUP BY t.id::float8 + '1'::numeric, ROLLUP (t.id::numeric + '1'::numeric)
$$;

-- ---- two casts to different types differ, whatever they convert
-- `abs(t.id)` has no type the tracer knows: either cast may be the identity, and the two are of different types
CREATE FUNCTION public.s54_casts_other_type() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT abs(t.id)::numeric AS k, count(*) AS n
  FROM public.s54_items t GROUP BY abs(t.id)::float8, ROLLUP (abs(t.id)::numeric)
$$;

-- the control: one type is one expression, and `k` is in every set
CREATE FUNCTION public.s54_casts_same_type() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT abs(t.id)::numeric AS k, count(*) AS n
  FROM public.s54_items t GROUP BY abs(t.id)::numeric, ROLLUP (abs(t.id)::numeric)
$$;

-- ---- the CASE-conditional NULLs of a COALESCE, a UNION, a VALUES and a grouping set
-- every row has a status or the label of a missing one: the inner COALESCEs keep the condition of their CASE
CREATE FUNCTION public.s54_coalesce_nested_cases() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    coalesce(CASE WHEN s.status IS NOT NULL THEN s.status::text END, NULL::text),
    coalesce(CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END, NULL::text)
  ) AS label FROM public.s54_items s
$$;

-- the control: one CASE alone is NULL for the row with no status
CREATE FUNCTION public.s54_coalesce_one_case() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(CASE WHEN s.status IS NOT NULL THEN s.status::text END, NULL::text) AS label
  FROM public.s54_items s
$$;

CREATE FUNCTION public.s54_union_conditional_cases() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH u AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
    UNION ALL
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END,
           CASE WHEN s.status IS NULL THEN 'NONE'::text END
    FROM public.s54_items s
  )
  SELECT coalesce(a, b) AS label FROM u
$$;

-- the control: an arm of two constants has a row with neither
CREATE FUNCTION public.s54_union_null_arm() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH u AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
    UNION ALL
    SELECT NULL::text, NULL::text
  )
  SELECT coalesce(a, b) AS label FROM u
$$;

CREATE FUNCTION public.s54_values_conditional_cases() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH v(a, b) AS MATERIALIZED (VALUES
    (CASE WHEN 1 = 1 THEN 'x'::text END, CASE WHEN 1 = 2 THEN 'y'::text END),
    (CASE WHEN 1 = 2 THEN 'x'::text END, CASE WHEN 1 = 1 THEN 'y'::text END)
  )
  SELECT coalesce(a, b) AS label FROM v
$$;

-- the control: a row of two constants has neither
CREATE FUNCTION public.s54_values_null_row() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH v(a, b) AS MATERIALIZED (VALUES
    (CASE WHEN 1 = 1 THEN 'x'::text END, CASE WHEN 1 = 2 THEN 'y'::text END),
    (NULL::text, NULL::text)
  )
  SELECT coalesce(a, b) AS label FROM v
$$;

-- the grand total row of the empty grouping set has neither `a` nor `b`
CREATE FUNCTION public.s54_grouped_conditional_omitted() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
  ),
  g AS MATERIALIZED (SELECT a, b, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), ()))
  SELECT coalesce(a, b) AS label FROM g
$$;

-- the control: every set keeps both, one of which is a value in every group
CREATE FUNCTION public.s54_grouped_conditional_kept() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
  ),
  g AS MATERIALIZED (SELECT a, b, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b)))
  SELECT coalesce(a, b) AS label FROM g
$$;

-- the same through a `*`
CREATE FUNCTION public.s54_grouped_conditional_star() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
  ),
  g AS MATERIALIZED (SELECT labels.*, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b), ()))
  SELECT coalesce(a, b) AS label FROM g
$$;

CREATE FUNCTION public.s54_grouped_conditional_star_kept() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NOT NULL THEN s.status::text END AS a,
           CASE WHEN s.status IS NULL THEN 'OFFLINE'::text END AS b
    FROM public.s54_items s
  ),
  g AS MATERIALIZED (SELECT labels.*, count(*) AS n FROM labels GROUP BY GROUPING SETS ((a, b)))
  SELECT coalesce(a, b) AS label FROM g
$$;

-- ---- the result type of an aggregate whose delimiter is a domain
-- `string_agg(text, text)` with a delimiter of a domain over text: the result is text, the cast is the identity, and the
-- grand total row has no `x`
CREATE FUNCTION public.s54_string_agg_domain_delimiter() RETURNS TABLE (x text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg(i.body, ','::public.s54_tag) AS x FROM public.s54_items i GROUP BY i.account_id)
  SELECT x, count(*) AS n FROM s GROUP BY ROLLUP (x::text)
$$;

-- the control: `x` is in every set
CREATE FUNCTION public.s54_string_agg_domain_kept() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT string_agg(i.account_id::text, ','::public.s54_tag) AS x FROM public.s54_items i GROUP BY i.account_id)
  SELECT x::text AS label, count(*) AS n FROM s GROUP BY x, ROLLUP (x::text)
$$;

-- ---- INTERSECT keeps a NULL both arms have
-- `fallback` is NULL in every row of both arms: the set that omits `id` has the COALESCE NULL
CREATE FUNCTION public.s54_intersect_null_fallback() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (
    SELECT i.id, NULL::bigint AS fallback FROM public.s54_items i
    INTERSECT
    VALUES (9900::bigint, NULL::bigint)
  )
  SELECT coalesce(id, fallback) AS k, count(*) AS n FROM s GROUP BY GROUPING SETS ((id), (fallback))
$$;

-- the control: a value in every row, which the set that omits `id` has
CREATE FUNCTION public.s54_intersect_value_fallback() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (
    SELECT i.id, 0::bigint AS fallback FROM public.s54_items i
    INTERSECT
    VALUES (9900::bigint, 0::bigint)
  )
  SELECT coalesce(id, fallback) AS k, count(*) AS n FROM s GROUP BY GROUPING SETS ((id), (fallback))
$$;

GRANT SELECT ON public.s54_items TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s54_owned_name_implicit(), public.s54_owned_name_catalog_first(), public.s54_owned_name_after_schema(),
  public.s54_coalesce_text_first(), public.s54_coalesce_varchar_first(),
  public.s54_values_text_first(), public.s54_values_varchar_first(),
  public.s54_case_else_text(), public.s54_case_else_varchar(),
  public.s54_operand_cast_implicit(), public.s54_operand_cast_other_type(),
  public.s54_casts_other_type(), public.s54_casts_same_type(),
  public.s54_coalesce_nested_cases(), public.s54_coalesce_one_case(),
  public.s54_union_conditional_cases(), public.s54_union_null_arm(),
  public.s54_values_conditional_cases(), public.s54_values_null_row(),
  public.s54_grouped_conditional_omitted(), public.s54_grouped_conditional_kept(),
  public.s54_grouped_conditional_star(), public.s54_grouped_conditional_star_kept(),
  public.s54_string_agg_domain_delimiter(), public.s54_string_agg_domain_kept(),
  public.s54_intersect_null_fallback(), public.s54_intersect_value_fallback()
TO anon, authenticated, service_role;
