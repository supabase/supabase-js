-- Controls for four defects of the routine descriptor and the NULL tracer that the first controls (migrations 77 and 78)
-- left open. Each function has the rows PostgreSQL returns, and the control that must stay as it is. Object prefix
-- `s80_`. The domain chain `s74_t10` and the tables `s74_deep`, `s74_owner` and `s74_item` are those of migration 74,
-- `inh_part_projects` and its partition those of migration 6.

-- ---- a view's `IS DISTINCT FROM` over a domain with an equality operator of its own
-- The operator lookup takes the operator of the domain's own before it reduces the domain to its base type, and
-- `pg_get_viewdef` writes the keyword alone: the text of the view does not say which operator it was. The operator
-- returns NULL for any pair, and `IS DISTINCT FROM` returns that NULL (execExprInterp.c, EEOP_DISTINCT).
CREATE SCHEMA s80_ops;

CREATE FUNCTION s80_ops.t10_eq(public.s74_t10, public.s74_t10) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.bool $$;
CREATE OPERATOR s80_ops.= (
  LEFTARG = public.s74_t10, RIGHTARG = public.s74_t10, FUNCTION = s80_ops.t10_eq
);

-- the views resolve the operator when they are created, with the operator's schema on the path
SET search_path = s80_ops, public, pg_catalog;
CREATE VIEW public.s80_distinct_view AS
  SELECT d.far IS DISTINCT FROM d.far AS b FROM public.s74_deep d;
-- the control: two integers, whose equality is the builtin one
CREATE VIEW public.s80_distinct_builtin_view AS
  SELECT d.id IS DISTINCT FROM d.id AS b FROM public.s74_deep d;
RESET search_path;

CREATE FUNCTION public.s80_distinct_view_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT w.b::pg_catalog.text FROM public.s80_distinct_view w
$$;

CREATE FUNCTION public.s80_distinct_builtin_view_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT w.b::pg_catalog.text FROM public.s80_distinct_builtin_view w
$$;

-- ---- a LIMIT on an arm of a UNION
-- the arm that makes the NULL returns no row, so the one row that is returned is `x`
CREATE FUNCTION public.s80_limited_arm() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL (SELECT NULL::pg_catalog.text LIMIT 0)
$$;

-- the control: the arm returns its row, which is the NULL
CREATE FUNCTION public.s80_limited_arm_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL (SELECT NULL::pg_catalog.text LIMIT 1)
$$;

-- ---- a LIMIT on an EXCEPT, below a proof that an outer join matched
-- `t.x` is the NULL of its own (a constant) and the join's, `t.y` is the join's alone. The EXCEPT removes no row the right
-- arm does not have and the LIMIT returns none, so no row reaches the WHERE that proves the join matched
CREATE FUNCTION public.s80_limited_except() RETURNS TABLE (x integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.x FROM (
    SELECT t.x, t.y FROM public.s74_owner o
    LEFT JOIN (SELECT NULL::pg_catalog.int4 AS x, i.id AS y FROM public.s74_item i) t ON t.y = o.id
    EXCEPT
    SELECT 0, 0
    LIMIT 0
  ) s
  WHERE s.y IS NOT NULL
$$;

-- the control: the same without the LIMIT returns the NULL of the constant for the owner the join matched
CREATE FUNCTION public.s80_unlimited_except() RETURNS TABLE (x integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.x FROM (
    SELECT t.x, t.y FROM public.s74_owner o
    LEFT JOIN (SELECT NULL::pg_catalog.int4 AS x, i.id AS y FROM public.s74_item i) t ON t.y = o.id
    EXCEPT
    SELECT 0, 0
  ) s
  WHERE s.y IS NOT NULL
$$;

-- ---- the rows of a partition
-- PostgREST's table query leaves out `relispartition`, so the planner has no columns for a call that returns one
CREATE FUNCTION public.s80_partition_rows() RETURNS SETOF public.inh_part_projects_low
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, 1, 'n'::pg_catalog.text
$$;

-- the control: the partitioned table itself is one the planner has
CREATE FUNCTION public.s80_partitioned_rows() RETURNS SETOF public.inh_part_projects
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, 1, 'n'::pg_catalog.text
$$;

GRANT SELECT ON public.s80_distinct_view, public.s80_distinct_builtin_view TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s80_distinct_view_union(), public.s80_distinct_builtin_view_union(), public.s80_limited_arm(),
  public.s80_limited_arm_null(), public.s80_limited_except(), public.s80_unlimited_except(),
  public.s80_partition_rows(), public.s80_partitioned_rows()
  TO anon, authenticated, service_role;
