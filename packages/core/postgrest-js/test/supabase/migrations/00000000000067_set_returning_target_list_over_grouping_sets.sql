-- A set-returning function in the target list of a SELECT above a grouping with sets can return no row for a row of the
-- grouping, so the NULL of the grand total may never reach the output. The function uses the table of migration 62 and makes
-- no rows of its own (the ids 10170-10172). Object prefix `s67_`.

-- the projection above the ROLLUP also calls `generate_series` with an upper bound that is 0 for the grand total (its id is
-- NULL), which removes that row: three rows, none NULL
CREATE FUNCTION public.s67_srf_projection_over_sets() RETURNS TABLE (k bigint, i integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id AS k, generate_series(1, (id IS NOT NULL)::integer) AS i FROM g
$$;

GRANT EXECUTE ON FUNCTION public.s67_srf_projection_over_sets() TO anon, authenticated, service_role;
