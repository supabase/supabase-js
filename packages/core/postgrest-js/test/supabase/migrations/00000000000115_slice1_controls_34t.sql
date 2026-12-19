-- Thirty-fourth conformance round, response replacements (`s115_*`).
-- A set of `int[]` whose one element is NULL, one jsonb document that is an array of arrays, and two overloads told
-- apart by their argument names: `s115_mixed(a)` returns a set of integers, `s115_mixed(b)` one integer that is NULL.

CREATE OR REPLACE FUNCTION public.s115_null_arrays() RETURNS SETOF integer[]
LANGUAGE sql STABLE AS $$ SELECT NULL::integer[] $$;

CREATE OR REPLACE FUNCTION public.s115_nested() RETURNS jsonb
LANGUAGE sql STABLE AS $$ SELECT '[[1]]'::jsonb $$;

CREATE OR REPLACE FUNCTION public.s115_mixed(a text) RETURNS SETOF integer
LANGUAGE sql STABLE AS $$ SELECT 1 $$;

CREATE OR REPLACE FUNCTION public.s115_mixed(b integer) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT NULL::integer $$;

GRANT EXECUTE ON FUNCTION public.s115_null_arrays() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s115_nested() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s115_mixed(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s115_mixed(integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
