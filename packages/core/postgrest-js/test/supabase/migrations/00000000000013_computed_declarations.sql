-- Computed fields and relationships the function declarations reach: a scalar function read as a field of a table
-- (`select('id, fc_org_label')`), whose result the overrides file declares.

-- a text and a json document, read as fields of `fc_orgs`
CREATE FUNCTION public.fc_org_label(org public.fc_orgs)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT upper(org.name);
$$;

CREATE FUNCTION public.fc_org_profile(org public.fc_orgs)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('plan', 'free', 'seats', 3);
$$;

GRANT EXECUTE ON FUNCTION public.fc_org_label(public.fc_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_org_profile(public.fc_orgs) TO anon, authenticated, service_role;

-- a table that belongs to an org: `fc_projects` embeds `fc_orgs` (to one) and `fc_orgs` embeds `fc_billing_subscriptions`
-- (a computed relationship), so `fc_projects(fc_orgs(fc_billing_subscriptions!inner(...)))` reaches the view through both
CREATE TABLE public.fc_projects (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES public.fc_orgs (id),
  name text NOT NULL
);

GRANT ALL ON public.fc_projects TO anon, authenticated, service_role;
