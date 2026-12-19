-- Twenty-eighth conformance round, rpc wire (`s107_*`).
-- A set of arrays of rows of a table is a set of scalars (each element is one array value), not rows of the table: the
-- singular handler answers `{"pgrst_scalar": [...]}`. A set of `jsonb` is a set of scalars whose element, as the
-- Database spells it (`Json`), could as well be a row.

CREATE OR REPLACE FUNCTION public.s107_user_arrays() RETURNS SETOF public.users[]
LANGUAGE sql STABLE AS $$ SELECT ARRAY(SELECT u FROM public.users u WHERE u.username = 'supabot') $$;

CREATE OR REPLACE FUNCTION public.s107_jsons() RETURNS SETOF jsonb
LANGUAGE sql STABLE AS $$ SELECT '{"a":1}'::jsonb $$;

GRANT EXECUTE ON FUNCTION public.s107_user_arrays() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s107_jsons() TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
