-- Fifty-sixth conformance round, RPC key-set ranges (`s119_*`).
-- `s119_wide(a, k1..k8, n)` is STRICT and its `n` defaults to NULL, so a call that leaves `n` out answers NULL; its
-- unnamed `jsonb` overload takes any other key set of a POST (REST/Plan.hs `findProc`). `s119_amb` takes `{a}` twice
-- (its integer overload and `(a text)`) and `{a, k1..k8}` twice (its integer overload and the text one that requires
-- every key), so both ends of the integer overload's key sets are ambiguous (PGRST203).

CREATE OR REPLACE FUNCTION public.s119_wide(
  a integer, k1 integer DEFAULT 0, k2 integer DEFAULT 0, k3 integer DEFAULT 0, k4 integer DEFAULT 0,
  k5 integer DEFAULT 0, k6 integer DEFAULT 0, k7 integer DEFAULT 0, k8 integer DEFAULT 0, n integer DEFAULT NULL
) RETURNS integer
LANGUAGE sql STABLE STRICT AS $$ SELECT a + n $$;

CREATE OR REPLACE FUNCTION public.s119_wide(jsonb) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT 1 $$;

CREATE OR REPLACE FUNCTION public.s119_amb(
  a integer, k1 integer DEFAULT 0, k2 integer DEFAULT 0, k3 integer DEFAULT 0, k4 integer DEFAULT 0,
  k5 integer DEFAULT 0, k6 integer DEFAULT 0, k7 integer DEFAULT 0, k8 integer DEFAULT 0
) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT a $$;

CREATE OR REPLACE FUNCTION public.s119_amb(a text) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT 1 $$;

CREATE OR REPLACE FUNCTION public.s119_amb(
  a text, k1 text, k2 text, k3 text, k4 text, k5 text, k6 text, k7 text, k8 text
) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT 2 $$;

GRANT EXECUTE ON FUNCTION public.s119_wide(integer, integer, integer, integer, integer, integer, integer, integer,
  integer, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s119_wide(jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s119_amb(integer, integer, integer, integer, integer, integer, integer, integer,
  integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s119_amb(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s119_amb(text, text, text, text, text, text, text, text, text)
  TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
