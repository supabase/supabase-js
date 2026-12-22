-- A function with a required parameter and ten defaults: a call may send any subset of the defaults. Typing that by
-- listing the subsets takes 1024 of them, so it is checked by the signature (required and allowed keys) instead.
CREATE FUNCTION public.ten_default_args(
  id integer,
  d0 integer DEFAULT 0,
  d1 text DEFAULT 'x',
  d2 boolean DEFAULT false,
  d3 integer DEFAULT 3,
  d4 text DEFAULT 'y',
  d5 boolean DEFAULT true,
  d6 integer DEFAULT 6,
  d7 text DEFAULT 'z',
  d8 boolean DEFAULT false,
  d9 integer DEFAULT 9
)
RETURNS integer LANGUAGE sql STABLE AS $$ SELECT id + d0 + d3 + d6 + d9; $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
