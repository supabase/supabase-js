-- Controls for the wire identity of a routine result. A function that returns `record` or one scalar answers the OUT
-- columns it declares, and PostgreSQL names an unnamed one `column<n>` (n counts the OUT columns): `OUT integer,
-- OUT column1 text` answers two columns that are both called `column1`. A column is told by its place, never by its name,
-- and a result of a relation the planner cannot expand is as opaque as one it knows nothing of. Each function has the rows
-- PostgreSQL returns, and the control that stays as it is. Object prefix `s78_`. `public.vo_orgs` and
-- `view_origin_private.projects` are the tables of migration 5.

-- ---- two OUT columns with one name
-- the first column is NULL and the second is not: a proof of the second, found by the name both have, is no proof of the first
CREATE FUNCTION public.s78_collide(OUT integer, OUT column1 pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4, 'ok'::pg_catalog.text
$$;

-- the control: the later column is the NULL one, so the name both have is the column the response presents and it is NULL
CREATE FUNCTION public.s78_collide_late_null(OUT integer, OUT column1 pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, NULL::pg_catalog.text
$$;

-- the same with one row: a single composite can be a row of nulls whatever the body says
CREATE FUNCTION public.s78_collide_single(OUT integer, OUT column1 pg_catalog.text) RETURNS record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4, 'ok'::pg_catalog.text
$$;

-- the control: two names, the same body. `a` is NULL, `b` is never NULL
CREATE FUNCTION public.s78_named(OUT a pg_catalog.int4, OUT b pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4, 'ok'::pg_catalog.text
$$;

-- the control: an unnamed column that has no other of its name (`column2` next to the named `a`) is a wire field of its own
CREATE FUNCTION public.s78_unnamed_second(OUT a pg_catalog.int4, OUT pg_catalog.text) RETURNS SETOF record
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4, 'ok'::pg_catalog.text
$$;

-- ---- rows of a relation outside the exposed schemas
-- the body reads the rows it returns, every column of them NOT NULL
CREATE FUNCTION public.s78_private_rows() RETURNS SETOF view_origin_private.projects
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, p.org_id, p.name FROM view_origin_private.projects p
$$;

-- the control: the same body over a table the API exposes, whose rows the planner expands
CREATE FUNCTION public.s78_exposed_rows() RETURNS SETOF public.vo_orgs
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o.id, o.slug FROM public.vo_orgs o
$$;

-- a computed relationship of an exposed table to rows of the private one
CREATE FUNCTION public.s78_org_private_projects(public.vo_orgs) RETURNS SETOF view_origin_private.projects
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, p.org_id, p.name FROM view_origin_private.projects p WHERE p.org_id = $1.id
$$;
