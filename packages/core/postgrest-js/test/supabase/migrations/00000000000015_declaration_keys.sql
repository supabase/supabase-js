-- Fixtures of the override declarations' keys: computed fields and relationships whose argument has no name, and names
-- that a key spelled with dots and quotes has to tell apart.

-- an org with subscriptions, reached by a computed relationship and a computed field whose one argument is unnamed
-- (PostgREST does not offer such a function as a call, but it reads it as a computed field or relationship)
CREATE TABLE public.s15_orgs (
  id bigint PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE public.s15_subscriptions (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES public.s15_orgs (id),
  plan text NOT NULL
);

GRANT ALL ON public.s15_orgs TO anon, authenticated, service_role;
GRANT ALL ON public.s15_subscriptions TO anon, authenticated, service_role;

CREATE FUNCTION public.s15_orgs_subscriptions(public.s15_orgs)
RETURNS SETOF public.s15_subscriptions LANGUAGE sql STABLE ROWS 10 AS $$
  SELECT * FROM public.s15_subscriptions WHERE org_id = ($1).id;
$$;

CREATE FUNCTION public.s15_orgs_label(public.s15_orgs)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT upper(($1).name);
$$;

GRANT EXECUTE ON FUNCTION public.s15_orgs_subscriptions(public.s15_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s15_orgs_label(public.s15_orgs) TO anon, authenticated, service_role;

-- a function with a quoted name, as a to-one computed relationship of the same org
CREATE FUNCTION public."s15_OrgPlans"(org public.s15_orgs)
RETURNS public.s15_subscriptions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s15_subscriptions WHERE org_id = org.id LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public."s15_OrgPlans"(public.s15_orgs) TO anon, authenticated, service_role;

-- two columns whose keys are the same once their parts are joined with dots: `public."s15_a.b".c` and
-- `public.s15_a."b.c"`
CREATE TABLE public."s15_a.b" (
  id bigint PRIMARY KEY,
  c text NOT NULL
);

CREATE TABLE public.s15_a (
  id bigint PRIMARY KEY,
  "b.c" text NOT NULL
);

GRANT ALL ON public."s15_a.b" TO anon, authenticated, service_role;
GRANT ALL ON public.s15_a TO anon, authenticated, service_role;
