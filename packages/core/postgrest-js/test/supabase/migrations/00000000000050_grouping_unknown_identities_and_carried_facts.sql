-- What the tracer knows about a grouping item and what it does not: a type compared as its schema and name, an item whose
-- identity is unknown (neither the same nor a different one), the type of count() and of VALUES, an enum kept behind a
-- cast or a CASE, a conditional NULL inside a COALESCE, and a domain outside the covered schemas. The tables are those of
-- migrations 0 and 20 and the cast function of migration 48.
-- The rows of this migration are the ids 9900-9949: 9900-9901 (s50_group_labels) and 9910-9912 (s50_private_values).

-- ---- a type is its schema and its name: dots in either do not make two types one
-- `s50_d."a.b"` and `"s50_d.a".b` both read `s50_d.a.b` once joined by a dot
CREATE SCHEMA s50_d;
CREATE SCHEMA "s50_d.a";
CREATE DOMAIN s50_d."a.b" AS text;
CREATE DOMAIN "s50_d.a".b AS text CHECK (VALUE <> '');

CREATE TABLE public.s50_group_labels (
  id bigint PRIMARY KEY,
  x s50_d."a.b" NOT NULL
);
INSERT INTO public.s50_group_labels (id, x) VALUES (9900, 'one'), (9901, 'two');

-- the cast to the other domain is another expression (it checks the other domain's constraint), so the subtotal rows,
-- which leave `x` out, have no x
CREATE FUNCTION public.s50_dotted_other_domain() RETURNS TABLE (x s50_d."a.b", n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.x, count(*) AS n FROM public.s50_group_labels t GROUP BY t.x::"s50_d.a".b, ROLLUP (t.x)
$$;

-- the control: the cast to its own domain is the identity, and `x` is in every set
CREATE FUNCTION public.s50_dotted_own_domain() RETURNS TABLE (x s50_d."a.b", n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.x, count(*) AS n FROM public.s50_group_labels t GROUP BY t.x::s50_d."a.b", ROLLUP (t.x)
$$;

-- ---- the type of count() and of a VALUES column is a fact the cast is compared with
-- count() is bigint: the cast is the identity, and the grand total row has no x
CREATE FUNCTION public.s50_count_rollup_cast() RETURNS TABLE (x bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS (SELECT count(*) AS x FROM public.s20_notes)
  SELECT x, count(*) AS n FROM s GROUP BY ROLLUP (x::bigint)
$$;

-- the control: the item is the column in every set, so no set leaves `x` out
CREATE FUNCTION public.s50_count_kept_by_item() RETURNS TABLE (x bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS (SELECT count(*) AS x FROM public.s20_notes)
  SELECT x, count(*) AS n FROM s GROUP BY x::bigint, ROLLUP (x)
$$;

CREATE FUNCTION public.s50_values_rollup_cast() RETURNS TABLE (x bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS (VALUES (1::bigint), (2::bigint))
  SELECT x, count(*) AS n FROM s GROUP BY ROLLUP (x::bigint)
$$;

CREATE FUNCTION public.s50_values_kept_by_item() RETURNS TABLE (x bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS (VALUES (1::bigint), (2::bigint))
  SELECT x, count(*) AS n FROM s GROUP BY x::bigint, ROLLUP (x)
$$;

-- ---- an item whose identity is unknown does not show two expressions to differ
-- `cast_c.int4` is a domain over text (migration 1) but there is no `cast_c.int8`: PostgreSQL resolves `int8` to the
-- builtin, the cast is the identity and `a.id` is in every set. The catalog does not list `cast_c` entirely, so the
-- tracer cannot say so, and proves nothing either way
CREATE FUNCTION public.s50_unknown_target_identity() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = cast_c, pg_catalog AS $$
  SELECT a.id, count(*) AS n FROM public.s20_accounts a GROUP BY a.id::int8, ROLLUP (a.id)
$$;

-- ---- an enum keeps its type behind a cast and a CASE with no ELSE
-- the redundant cast is the identity, and the grand total row has no status: its label is NULL
CREATE FUNCTION public.s50_enum_text_redundant_cast() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (u.status::public.user_status)::text AS label, count(*) AS n
  FROM public.users u WHERE u.status IS NOT NULL GROUP BY ROLLUP (u.status)
$$;

-- the CASE is NULL where the status is NULL, and the grand total row has none
CREATE FUNCTION public.s50_enum_text_case_without_else() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN u.status IS NOT NULL THEN u.status END)::text AS label, count(*) AS n
  FROM public.users u GROUP BY ROLLUP (u.status)
$$;

-- ---- a conditional NULL is no NULL of every grouping set
-- the CASE has no ELSE, and where `id` is omitted `account_id` is the COALESCE: no set makes both NULL
CREATE FUNCTION public.s50_coalesce_conditional_case() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(CASE WHEN t.id IS NOT NULL THEN t.id END, t.account_id) AS k, count(*) AS n
  FROM public.s20_notes t GROUP BY GROUPING SETS ((t.id), (t.account_id))
$$;

-- the control: where `id` is omitted the CASE is NULL, and so is the other argument
CREATE FUNCTION public.s50_coalesce_case_over_omitted() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(CASE WHEN t.id IS NOT NULL THEN t.id END, t.id) AS k, count(*) AS n
  FROM public.s20_notes t GROUP BY ROLLUP (t.id)
$$;

-- ---- a domain outside the covered schemas keeps the cast function of its base type
-- the cast of migration 48 (`public.user_status AS boolean`, false for NULL) is the one of a domain over the enum
CREATE SCHEMA s50_private;
CREATE DOMAIN s50_private.status_value AS public.user_status;
CREATE DOMAIN s50_private.label_value AS text;

CREATE TABLE public.s50_private_values (
  id bigint PRIMARY KEY,
  status s50_private.status_value,
  label s50_private.label_value
);
INSERT INTO public.s50_private_values (id, status, label) VALUES
  (9910, 'ONLINE', 'a'), (9911, 'OFFLINE', 'b'), (9912, NULL, 'c');

CREATE FUNCTION public.s50_private_domain_cast() RETURNS TABLE (online boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.status::boolean AS online, count(*) AS n
  FROM public.s50_private_values s GROUP BY ROLLUP (s.status)
$$;

-- the control: a domain over a builtin type is that type, and its cast keeps the NULL of the grand total row
CREATE FUNCTION public.s50_private_domain_text() RETURNS TABLE (label character varying, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.label::varchar AS label, count(*) AS n
  FROM public.s50_private_values s GROUP BY ROLLUP (s.label)
$$;

GRANT USAGE ON SCHEMA s50_d, "s50_d.a", s50_private TO anon, authenticated, service_role;
GRANT SELECT ON public.s50_group_labels, public.s50_private_values TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s50_dotted_other_domain(), public.s50_dotted_own_domain(),
  public.s50_count_rollup_cast(), public.s50_count_kept_by_item(),
  public.s50_values_rollup_cast(), public.s50_values_kept_by_item(),
  public.s50_unknown_target_identity(),
  public.s50_enum_text_redundant_cast(), public.s50_enum_text_case_without_else(),
  public.s50_coalesce_conditional_case(), public.s50_coalesce_case_over_omitted(),
  public.s50_private_domain_cast(), public.s50_private_domain_text()
TO anon, authenticated, service_role;
