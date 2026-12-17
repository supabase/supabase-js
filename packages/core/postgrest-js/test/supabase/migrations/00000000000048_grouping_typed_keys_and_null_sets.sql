-- Grouping keys compared by the exact type of an expression (name, schema and type modifier), and the NULLs a grouping
-- set makes followed per set. The tables are those of migrations 0, 1, 7 and 20.

-- ---- a derived expression keeps its type modifier
-- the CTE column is `numeric(10,0)`: the bare `x::numeric` removes the modifier, so it is no `x`, and `x` is omitted by
-- the subtotal row
CREATE FUNCTION public.s48_cte_typmod_kept() RETURNS TABLE (x numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT p.price::numeric(10,0) AS x FROM public.products p)
  SELECT x, count(*) AS n FROM s GROUP BY x::numeric, ROLLUP (x)
$$;

-- the control: the item repeats the modifier the CTE column has, it is the column, and the column is in every set
CREATE FUNCTION public.s48_cte_typmod_repeated() RETURNS TABLE (x numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT p.price::numeric(10,0) AS x FROM public.products p)
  SELECT x, count(*) AS n FROM s GROUP BY x::numeric(10,0), ROLLUP (x)
$$;

-- ---- a bare cast target that the function's search_path can resolve to another type
-- `cast_c.int4` is a domain over text (migration 1): `v.id::int4` is another expression than `v.id`, which the
-- subtotal row leaves out
CREATE FUNCTION public.s48_bare_target_shadowed() RETURNS TABLE (id integer, n bigint)
LANGUAGE sql STABLE SET search_path = cast_c, pg_catalog AS $$
  SELECT v.id, count(*) AS n FROM public.vw_notes v GROUP BY v.id::int4, ROLLUP (v.id)
$$;

-- the controls: a name qualified with pg_catalog, a keyword type, a path that lists pg_catalog first and one that does
-- not list it (it is then searched first) all make the cast the identity, and `v.id` is in every set
CREATE FUNCTION public.s48_bare_target_qualified() RETURNS TABLE (id integer, n bigint)
LANGUAGE sql STABLE SET search_path = cast_c, pg_catalog AS $$
  SELECT v.id, count(*) AS n FROM public.vw_notes v GROUP BY v.id::pg_catalog.int4, ROLLUP (v.id)
$$;

CREATE FUNCTION public.s48_bare_target_keyword() RETURNS TABLE (id integer, n bigint)
LANGUAGE sql STABLE SET search_path = cast_c, pg_catalog AS $$
  SELECT v.id, count(*) AS n FROM public.vw_notes v GROUP BY v.id::integer, ROLLUP (v.id)
$$;

CREATE FUNCTION public.s48_bare_target_builtin_first() RETURNS TABLE (id integer, n bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, cast_c AS $$
  SELECT v.id, count(*) AS n FROM public.vw_notes v GROUP BY v.id::int4, ROLLUP (v.id)
$$;

CREATE FUNCTION public.s48_bare_target_implicit_builtin() RETURNS TABLE (id integer, n bigint)
LANGUAGE sql STABLE SET search_path = cast_c AS $$
  SELECT v.id, count(*) AS n FROM public.vw_notes v GROUP BY v.id::int4, ROLLUP (v.id)
$$;

-- ---- repeating the exact type modifier of the column
-- the column is `numeric(10,2)`: the item is the column, and the grand-total row has no price
CREATE FUNCTION public.s48_typmod_repeated() RETURNS TABLE (price numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.price, count(*) AS n FROM public.products p GROUP BY ROLLUP (p.price::numeric(10,2))
$$;

-- the control: a bare `numeric` removes the modifier, so it is another expression than the column (migration 46 has the
-- scale change), and the NULL of `price` is possible, not made by the query
CREATE FUNCTION public.s48_typmod_dropped() RETURNS TABLE (id bigint, price numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, p.price, count(*) AS n FROM public.products p GROUP BY p.id, ROLLUP (p.price::numeric)
$$;

-- ---- the declared enum type of a column whose contents the tracer does not follow
-- a materialized view column is opaque, but its type is the catalog's: the item is the column, and the grand-total row
-- has no status
CREATE FUNCTION public.s48_matview_enum_explicit() RETURNS TABLE (status public.user_status, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.status, count(*) AS n
  FROM (SELECT status FROM public.user_status_counts WHERE status IS NOT NULL) s
  GROUP BY ROLLUP (s.status::public.user_status)
$$;

CREATE FUNCTION public.s48_matview_enum_star() RETURNS TABLE (status public.user_status, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.*, count(*) AS n
  FROM (SELECT status FROM public.user_status_counts WHERE status IS NOT NULL) s
  GROUP BY ROLLUP (s.status::public.user_status)
$$;

-- a view whose enum column is computed has the declared type too
CREATE VIEW public.s48_computed_status AS
  SELECT u.username, COALESCE(u.status, 'ONLINE'::public.user_status) AS status FROM public.users u;

CREATE FUNCTION public.s48_computed_enum_explicit() RETURNS TABLE (status public.user_status, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.status, count(*) AS n FROM public.s48_computed_status s GROUP BY ROLLUP (s.status::public.user_status)
$$;

-- ---- a CASE or COALESCE is NULL in the grouping sets where every result is NULL
-- the ELSE branch reads `id`, the first branch is 0: no set makes both NULL
CREATE FUNCTION public.s48_case_one_branch() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN a.id IS NULL THEN 0 ELSE a.id END AS k, count(*) AS n
  FROM public.s20_accounts a GROUP BY ROLLUP (a.id)
$$;

-- each column is omitted by one set, and no set omits both
CREATE FUNCTION public.s48_coalesce_disjoint_sets() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(t.id, t.account_id) AS k, count(*) AS n
  FROM public.s20_notes t GROUP BY GROUPING SETS ((t.id), (t.account_id))
$$;

-- the controls: the grand-total row of ROLLUP (id, account_id) omits both, and so does it for a CASE whose branches
-- both read an omitted column
CREATE FUNCTION public.s48_coalesce_grand_total() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(t.id, t.account_id) AS k, count(*) AS n
  FROM public.s20_notes t GROUP BY ROLLUP (t.id, t.account_id)
$$;

CREATE FUNCTION public.s48_case_every_branch() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN a.id > 1 THEN a.id ELSE a.id END AS k, count(*) AS n
  FROM public.s20_accounts a GROUP BY ROLLUP (a.id)
$$;

-- ---- a cast function that is called for a NULL
-- the grand-total row has no status, and the cast of NULL is false
CREATE FUNCTION public.s48_status_is_online(s public.user_status) RETURNS boolean
LANGUAGE sql IMMUTABLE CALLED ON NULL INPUT AS $$
  SELECT $1 IS NOT DISTINCT FROM 'ONLINE'::public.user_status
$$;

CREATE CAST (public.user_status AS boolean) WITH FUNCTION public.s48_status_is_online(public.user_status);

CREATE FUNCTION public.s48_user_cast_of_item() RETURNS TABLE (online boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT u.status::boolean AS online, count(*) AS n FROM public.users u GROUP BY ROLLUP (u.status)
$$;

-- the control: the output conversion of an enum keeps the NULL (migration 46 has the same with a subquery)
CREATE FUNCTION public.s48_enum_text_of_item() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT u.status::text AS label, count(*) AS n FROM public.users u GROUP BY ROLLUP (u.status)
$$;

GRANT EXECUTE ON FUNCTION
  public.s48_cte_typmod_kept(), public.s48_cte_typmod_repeated(),
  public.s48_bare_target_shadowed(), public.s48_bare_target_qualified(), public.s48_bare_target_keyword(),
  public.s48_bare_target_builtin_first(), public.s48_bare_target_implicit_builtin(),
  public.s48_typmod_repeated(), public.s48_typmod_dropped(),
  public.s48_matview_enum_explicit(), public.s48_matview_enum_star(), public.s48_computed_enum_explicit(),
  public.s48_case_one_branch(), public.s48_coalesce_disjoint_sets(), public.s48_coalesce_grand_total(),
  public.s48_case_every_branch(), public.s48_user_cast_of_item(), public.s48_enum_text_of_item()
TO anon, authenticated, service_role;
GRANT SELECT ON public.s48_computed_status TO anon, authenticated, service_role;
