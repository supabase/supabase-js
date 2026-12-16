-- Routines a function declaration is checked against, and the rows of a function the declaration of a column reaches
-- through the relation the function returns.

-- ---- the rows of a function that returns the rows of a view over a table the API does not serve: `fc_orgs` has a
-- computed relationship `fc_billing_subscriptions`, a SETOF the view of the same name, whose column `price_intervals`
-- comes from the private table. A column of the private schema cannot be declared (the API does not serve it), the
-- column of the view can.
CREATE SCHEMA function_claims_private;

CREATE TABLE public.fc_orgs (
  id bigint PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE function_claims_private.subscriptions (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL,
  price_intervals jsonb
);

CREATE VIEW public.fc_billing_subscriptions AS
  SELECT id, org_id, price_intervals FROM function_claims_private.subscriptions;

CREATE FUNCTION public.fc_billing_subscriptions(org public.fc_orgs)
RETURNS SETOF public.fc_billing_subscriptions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.fc_billing_subscriptions WHERE org_id = org.id;
$$;

-- the same rows, but the function computes the column: the view's column is not the one the function returns
CREATE FUNCTION public.fc_computed_subscriptions(org public.fc_orgs)
RETURNS SETOF public.fc_billing_subscriptions LANGUAGE sql STABLE AS $$
  SELECT id, org_id, NULL::jsonb AS price_intervals FROM public.fc_billing_subscriptions WHERE org_id = org.id;
$$;

-- ---- routines of the function declarations

-- a scalar json document
CREATE FUNCTION public.fc_settings(owner_name text)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN (SELECT data FROM public.users WHERE username = owner_name);
END;
$$;

-- a set of a composite type
CREATE FUNCTION public.fc_addresses()
RETURNS SETOF public.address LANGUAGE sql STABLE AS $$
  SELECT ('1 Main Street', 'Lisbon')::public.address;
$$;

-- one required argument and two that can be left out: a call carries any key set between them
CREATE FUNCTION public.fc_find_messages(
  search_username text,
  search text DEFAULT NULL,
  in_channel bigint DEFAULT NULL
)
RETURNS SETOF public.messages LANGUAGE sql STABLE AS $$
  SELECT * FROM public.messages
  WHERE username = search_username
    AND (search IS NULL OR message ILIKE '%' || search || '%')
    AND (in_channel IS NULL OR channel_id = in_channel);
$$;

GRANT ALL ON public.fc_orgs, public.fc_billing_subscriptions TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_billing_subscriptions(public.fc_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_computed_subscriptions(public.fc_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_settings(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_addresses() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fc_find_messages(text, text, bigint) TO anon, authenticated, service_role;
