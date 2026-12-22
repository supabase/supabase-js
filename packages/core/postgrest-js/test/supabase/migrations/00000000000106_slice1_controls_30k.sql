-- Thirtieth conformance round, scanner coverage (`s106_*`).
-- Two overloads told apart by their argument keys: `s106_pick()` answers with one row, `s106_pick(p)` with a set. The
-- SDK drops an `undefined` value from the request, so `rpc('s106_pick', { p: undefined })` sends no key and calls the
-- overload that answers with one row, which a root `limit(0)` turns into a null response.

CREATE OR REPLACE FUNCTION public.s106_pick() RETURNS public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users ORDER BY username LIMIT 1 $$;

CREATE OR REPLACE FUNCTION public.s106_pick(p integer) RETURNS SETOF public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users ORDER BY username LIMIT p $$;

GRANT EXECUTE ON FUNCTION public.s106_pick() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s106_pick(integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
