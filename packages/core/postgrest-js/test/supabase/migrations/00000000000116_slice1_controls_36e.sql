-- Thirty-sixth conformance round, RPC enumeration (`s116_*`).
-- `s116_body(jsonb)` returns one integer and `s116_body(text DEFAULT 'fallback')` a set of text; both parameters are
-- unnamed. A call with no key is the text overload's, one with the empty key (`{ '': ... }`) is ambiguous (PGRST203),
-- and a POST with any other key set finds no named overload and falls back to the single unnamed json parameter
-- (REST/Plan.hs `findProc`): the integer, whatever the keys are.

CREATE OR REPLACE FUNCTION public.s116_body(jsonb) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT 1 $$;

CREATE OR REPLACE FUNCTION public.s116_body(text DEFAULT 'fallback') RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT $1 $$;

GRANT EXECUTE ON FUNCTION public.s116_body(jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s116_body(text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
