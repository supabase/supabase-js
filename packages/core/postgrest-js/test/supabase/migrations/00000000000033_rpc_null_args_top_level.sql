-- Arguments whose printed type holds NULL by itself (`unknown`, JSON) and still take none: the top-level NULL of an
-- argument is not the nested JSON null a document holds.

-- an `inet` argument is printed as `unknown`, which holds NULL: the declaration that a STRICT function never answers
-- NULL has to take it out
CREATE FUNCTION public.s33_strict_ip(p inet)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT p::text;
$$;

-- the same over jsonb, whose argument type holds the JSON null
CREATE FUNCTION public.s33_strict_json(j jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT j::text;
$$;

-- a domain that excludes NULL over a type that holds it
CREATE DOMAIN public.s33_required_ip AS inet NOT NULL;
CREATE DOMAIN public.s33_required_json AS jsonb NOT NULL;

CREATE FUNCTION public.s33_domain_ip(p public.s33_required_ip)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT p::text;
$$;

CREATE FUNCTION public.s33_domain_json(j public.s33_required_json)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT j::text;
$$;

-- controls: the same arguments, which take NULL (a JSON document holds nested nulls either way)
CREATE FUNCTION public.s33_plain_ip(p inet)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(p::text, 'none');
$$;

CREATE FUNCTION public.s33_plain_json(j jsonb)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(j::text, 'none');
$$;

GRANT EXECUTE ON FUNCTION public.s33_strict_ip(inet) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s33_strict_json(jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s33_domain_ip(public.s33_required_ip) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s33_domain_json(public.s33_required_json) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s33_plain_ip(inet) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s33_plain_json(jsonb) TO anon, authenticated, service_role;
