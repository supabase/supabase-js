-- A STRICT function declared never NULL takes an argument that defaults to NULL as a required one (migration 34). The
-- paths that do not send the arguments of a typed call: an unnamed json overload next to the named one, and a computed
-- field, which leaves out every argument after the row.

-- the named overload takes `{}` (n has a default), whatever an unnamed jsonb overload of the same name does
CREATE FUNCTION public.s36_strict_body(n integer DEFAULT NULL)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 2;
$$;

CREATE FUNCTION public.s36_strict_body(jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT 42;
$$;

GRANT EXECUTE ON FUNCTION public.s36_strict_body(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s36_strict_body(jsonb) TO anon, authenticated, service_role;

-- computed fields of `s15_orgs`: the select supplies the row and leaves out `prefix`
CREATE FUNCTION public.s36_org_tag(org public.s15_orgs, prefix text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE STRICT AS $$
  SELECT prefix || org.name;
$$;

-- controls: a default that is a value, and a function that is not STRICT
CREATE FUNCTION public.s36_org_value(org public.s15_orgs, prefix text DEFAULT 'org ')
RETURNS text LANGUAGE sql STABLE STRICT AS $$
  SELECT prefix || org.name;
$$;

CREATE FUNCTION public.s36_org_plain(org public.s15_orgs, prefix text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(prefix, '') || org.name;
$$;

GRANT EXECUTE ON FUNCTION public.s36_org_tag(public.s15_orgs, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s36_org_value(public.s15_orgs, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s36_org_plain(public.s15_orgs, text) TO anon, authenticated, service_role;
