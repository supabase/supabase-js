-- Thirty-second conformance round, scanner coverage (`s112_*`).
-- Two overloads told apart by their argument keys: `s112_search(a..f, z)` (`z` has a default) and `s112_search(term)`.
-- A call `rpc('s112_search', { a, b, c, d, e, f, z })` written with identifiers carries seven keys the scanner cannot
-- prove defined; the only key sets that select an overload are the six required keys with and without `z`.

CREATE OR REPLACE FUNCTION public.s112_search(
  a integer, b integer, c integer, d integer, e integer, f integer, z integer DEFAULT 0
) RETURNS SETOF public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users ORDER BY username LIMIT 1 + z $$;

CREATE OR REPLACE FUNCTION public.s112_search(term text) RETURNS SETOF public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users WHERE username = term $$;

GRANT EXECUTE ON FUNCTION public.s112_search(integer, integer, integer, integer, integer, integer, integer)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s112_search(text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
