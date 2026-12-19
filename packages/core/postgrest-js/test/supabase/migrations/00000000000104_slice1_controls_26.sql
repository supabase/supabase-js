-- Twenty-sixth conformance round (`s104_*`).
-- A computed field the planner's lookup cannot place: PostgreSQL calls a set-returning function of a domain over
-- `users`, or one of an extension that the schema acquisition leaves out (a polymorphic argument), for `users.<name>`,
-- and an empty set removes the row of the embed that selects it.

-- ---- a domain over the row type of `users`, and an empty-set function that takes the domain: PostgreSQL coerces the
-- row of `users` to the domain, so the function is a computed field of `users`
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 's104_user_row' AND typnamespace = 'public'::regnamespace) THEN
    CREATE DOMAIN public.s104_user_row AS public.users;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.s104_empty_values(public.s104_user_row) RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT 'x'::text WHERE false $$;

-- ---- a polymorphic empty-set function that belongs to an extension (the acquisition lists a member of an extension
-- only when its first argument is a row type or an array of one)
CREATE OR REPLACE FUNCTION public.s104_ext_poly_values(anyelement) RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT 'x'::text WHERE false $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_depend d
    WHERE d.classid = 'pg_proc'::regclass AND d.deptype = 'e'
      AND d.objid = 'public.s104_ext_poly_values(anyelement)'::regprocedure
  ) THEN
    ALTER EXTENSION lo ADD FUNCTION public.s104_ext_poly_values(anyelement);
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.s104_empty_values(public.s104_user_row) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s104_ext_poly_values(anyelement) TO anon, authenticated, service_role;
