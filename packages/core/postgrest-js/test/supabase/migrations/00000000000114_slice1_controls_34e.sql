-- Thirty-fourth conformance round, RPC enumeration (`s114_*`).
-- `s114_search(a..g)` (every argument defaults) and `s114_search(x)`: a call that carries the seven keys of the first,
-- one of them possibly `undefined`, serializes the seven keys or any six of them.
-- `s114_both(a)` and `s114_both(b)` are two set-returning overloads that default every argument: a call with no key
-- is ambiguous (PGRST203), and one with `a` or `b` selects a set. `s114_variadic(VARIADIC tags)` is required
-- (REST/SchemaCache.hs: required and variadic are independent): a call without `tags` finds no function (PGRST202).

CREATE OR REPLACE FUNCTION public.s114_search(
  a integer DEFAULT 0, b integer DEFAULT 0, c integer DEFAULT 0, d integer DEFAULT 0, e integer DEFAULT 0,
  f integer DEFAULT 0, g integer DEFAULT 0
) RETURNS SETOF public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users ORDER BY username LIMIT 1 + a + b + c + d + e + f + g $$;

CREATE OR REPLACE FUNCTION public.s114_search(x text) RETURNS SETOF public.users
LANGUAGE sql STABLE AS $$ SELECT * FROM public.users WHERE username = x $$;

-- Set-only coverage.
CREATE OR REPLACE FUNCTION public.s114_both(a integer DEFAULT 0) RETURNS SETOF integer
LANGUAGE sql STABLE AS $$ SELECT a $$;

CREATE OR REPLACE FUNCTION public.s114_both(b text DEFAULT '') RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT b $$;

CREATE OR REPLACE FUNCTION public.s114_variadic(VARIADIC tags integer[]) RETURNS SETOF integer
LANGUAGE sql STABLE AS $$ SELECT unnest(tags) $$;

GRANT EXECUTE ON FUNCTION public.s114_search(integer, integer, integer, integer, integer, integer, integer)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s114_search(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s114_both(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s114_both(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s114_variadic(integer[]) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
