-- A claim about a column of a view, read where the view is reached from another relation: a view with a column that is
-- an expression (it has no stored column to trace), embedded from a table at depth two, as an inner embed, as a to-one
-- embed from a table that may have no row to match, and spread. `tier` is the column the file declares; `note` is a
-- column of the same view that it does not.
CREATE TABLE public.s18_accounts (
  id bigint PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE public.s18_orgs (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES public.s18_accounts (id),
  name text NOT NULL
);

CREATE TABLE public.s18_plans (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES public.s18_orgs (id),
  metadata jsonb NOT NULL,
  note text
);

-- the key of an invoice may be NULL: no plan is then embedded, and the columns a spread takes from it are NULL
CREATE TABLE public.s18_invoices (
  id bigint PRIMARY KEY,
  plan_id bigint REFERENCES public.s18_plans (id)
);

-- `tier` is an expression of a column: NULL when the metadata has no `tier` member, which the file says it always has
CREATE VIEW public.s18_subscriptions AS
  SELECT id, org_id, metadata ->> 'tier' AS tier, note FROM public.s18_plans;

GRANT ALL ON public.s18_accounts, public.s18_orgs, public.s18_plans, public.s18_invoices, public.s18_subscriptions
  TO anon, authenticated, service_role;

INSERT INTO public.s18_accounts (id, name) VALUES (1, 'acme');
INSERT INTO public.s18_orgs (id, account_id, name) VALUES (1, 1, 'platform');
INSERT INTO public.s18_plans (id, org_id, metadata, note) VALUES (1, 1, '{"tier": "pro"}', NULL), (2, 1, '{"tier": "free"}', 'trial');
INSERT INTO public.s18_invoices (id, plan_id) VALUES (1, 1), (2, NULL);

-- computed relationships of an org that return the rows of the view: one reads the view, the other the table below it
CREATE FUNCTION public.s18_orgs_subscriptions(org public.s18_orgs)
RETURNS SETOF public.s18_subscriptions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s18_subscriptions WHERE org_id = org.id;
$$;

CREATE FUNCTION public.s18_orgs_latest(org public.s18_orgs)
RETURNS SETOF public.s18_subscriptions LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT * FROM public.s18_subscriptions WHERE org_id = org.id ORDER BY id DESC LIMIT 1;
$$;

CREATE FUNCTION public.s18_orgs_bypassing_view(org public.s18_orgs)
RETURNS SETOF public.s18_subscriptions LANGUAGE sql STABLE AS $$
  SELECT id, org_id, metadata ->> 'tier', note FROM public.s18_plans WHERE org_id = org.id;
$$;

-- the rows of the view, as the root of an rpc
CREATE FUNCTION public.s18_all_subscriptions()
RETURNS SETOF public.s18_subscriptions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s18_subscriptions;
$$;

GRANT EXECUTE ON FUNCTION public.s18_orgs_subscriptions(public.s18_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s18_orgs_latest(public.s18_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s18_orgs_bypassing_view(public.s18_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s18_all_subscriptions() TO anon, authenticated, service_role;

-- reads the view too, through an outer join that matches no row: the NULL of `tier` is the body's, not the view's
CREATE FUNCTION public.s18_orgs_unmatched(org public.s18_orgs)
RETURNS SETOF public.s18_subscriptions LANGUAGE sql STABLE AS $$
  SELECT s.id, s.org_id, s.tier, s.note
  FROM public.s18_orgs o
  LEFT JOIN public.s18_subscriptions s ON s.org_id = o.id AND s.id < 0
  WHERE o.id = org.id;
$$;

GRANT EXECUTE ON FUNCTION public.s18_orgs_unmatched(public.s18_orgs) TO anon, authenticated, service_role;
