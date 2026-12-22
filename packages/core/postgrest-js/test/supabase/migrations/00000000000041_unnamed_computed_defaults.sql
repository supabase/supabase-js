-- A computed field whose arguments have no names: the select supplies the row and leaves out every other argument, by
-- position, so a STRICT function whose second argument defaults to NULL is called with NULL whatever the argument is
-- called (migration 36 covers the named one).

CREATE FUNCTION public.s41_org_tag(public.s15_orgs, text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE STRICT AS $$
  SELECT $2;
$$;

-- control: an unnamed argument whose default is a value
CREATE FUNCTION public.s41_org_value(public.s15_orgs, text DEFAULT 'org ')
RETURNS text LANGUAGE sql STABLE STRICT AS $$
  SELECT $2;
$$;

GRANT EXECUTE ON FUNCTION public.s41_org_tag(public.s15_orgs, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s41_org_value(public.s15_orgs, text) TO anon, authenticated, service_role;
