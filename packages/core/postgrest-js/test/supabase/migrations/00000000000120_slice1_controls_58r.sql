-- Fifty-eighth conformance round, the interior of an RPC key-set range and a range no key set tells apart (`s120_*`).
-- `s120_msgs` has the three overloads of `s119_amb`, each answering `SETOF public.messages`: `{a}` is taken twice (its
-- integer overload and `(a text)`), so is `{a, k1..k8}` (the integer overload and the text one that requires every key),
-- and an interior set such as `{a, k1}` is the integer overload's alone.
-- `s120_shadow` is declared once for integers and once for text under the same names, all but `a` with a default value:
-- every key set one overload takes by its names the other takes too (PGRST203), so no key set tells either range apart.
-- Its last argument is VARIADIC, which only a POST carries. Its third overload `(a bigint, z bigint)` is the only one a
-- key set with `z` can reach, and answers it alone.

CREATE OR REPLACE FUNCTION public.s120_msgs(
  a integer, k1 integer DEFAULT 0, k2 integer DEFAULT 0, k3 integer DEFAULT 0, k4 integer DEFAULT 0,
  k5 integer DEFAULT 0, k6 integer DEFAULT 0, k7 integer DEFAULT 0, k8 integer DEFAULT 0
) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

CREATE OR REPLACE FUNCTION public.s120_msgs(a text) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

CREATE OR REPLACE FUNCTION public.s120_msgs(
  a text, k1 text, k2 text, k3 text, k4 text, k5 text, k6 text, k7 text, k8 text
) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

CREATE OR REPLACE FUNCTION public.s120_shadow(
  a integer, k1 integer DEFAULT 0, k2 integer DEFAULT 0, k3 integer DEFAULT 0, k4 integer DEFAULT 0,
  k5 integer DEFAULT 0, k6 integer DEFAULT 0, k7 integer DEFAULT 0, k8 integer DEFAULT 0,
  VARIADIC tags integer[] DEFAULT '{}'
) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

CREATE OR REPLACE FUNCTION public.s120_shadow(
  a text, k1 text DEFAULT '0', k2 text DEFAULT '0', k3 text DEFAULT '0', k4 text DEFAULT '0',
  k5 text DEFAULT '0', k6 text DEFAULT '0', k7 text DEFAULT '0', k8 text DEFAULT '0',
  VARIADIC tags text[] DEFAULT '{}'
) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

CREATE OR REPLACE FUNCTION public.s120_shadow(a bigint, z bigint) RETURNS SETOF public.messages
LANGUAGE sql STABLE AS $$ SELECT * FROM public.messages $$;

GRANT EXECUTE ON FUNCTION public.s120_msgs(integer, integer, integer, integer, integer, integer, integer, integer,
  integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s120_msgs(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s120_msgs(text, text, text, text, text, text, text, text, text)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s120_shadow(integer, integer, integer, integer, integer, integer, integer, integer,
  integer, integer[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s120_shadow(text, text, text, text, text, text, text, text, text, text[])
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s120_shadow(bigint, bigint) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
