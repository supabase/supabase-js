-- A computed field whose function has an argument besides the row, defaulted: PostgREST reads the function as a
-- computed field of the row's relation (a computed relationship takes the row alone), and the signature a declaration
-- names has both arguments.

CREATE FUNCTION public.s16_orgs_tag(org public.s15_orgs, prefix text DEFAULT '')
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT prefix || org.name;
$$;

GRANT EXECUTE ON FUNCTION public.s16_orgs_tag(public.s15_orgs, text) TO anon, authenticated, service_role;
