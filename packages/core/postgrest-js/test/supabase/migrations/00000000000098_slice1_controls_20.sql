-- Twentieth conformance round of the routine descriptor and the foreign key proofs (`s98_*`).
-- Two request-side paths that can replace the `pg_catalog` equality a foreign key checks with: an RPC whose own
-- `search_path` PostgREST hoists to the whole transaction (`db-hoisted-tx-settings`), and the exported selects printer
-- run against a plan of an explicit `pg_catalog` in `db-extra-search-path`. Both use the integer equality of
-- `s82_ops` (migration 82), which returns NULL, and the tables of migration 96.

-- ---- a function that returns the rows of a table unchanged, under a path that names `s82_ops` ahead of `pg_catalog`
-- hoisted, the setting is the one the outer embed join of the request resolves `=` on: the parent is absent
CREATE FUNCTION public.s98_nest_children() RETURNS SETOF public.s96_nest_child
LANGUAGE sql STABLE SET search_path = s82_ops, public, pg_catalog AS $$
  SELECT c.root_id, c.parent_id FROM public.s96_nest_child AS c
$$;

-- ---- a plain view that projects the key column unchanged
CREATE VIEW public.s98_nest_view AS
SELECT root_id FROM public.s96_nest_child;
