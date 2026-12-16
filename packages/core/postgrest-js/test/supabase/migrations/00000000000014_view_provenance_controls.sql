-- Functions that return the rows of a view, one that reads the view and ones that do not. A claim about the column of a
-- view reaches the rows of a function only when the function reads that column through the view: the stored column
-- the view passes through is the same one, but the rows need not satisfy what the view's query says.

-- ---- the view `active_users` keeps the users that are online; it takes writes and has no CHECK OPTION

-- reads the view
CREATE FUNCTION public.s14_active_through_view()
RETURNS SETOF public.active_users LANGUAGE sql STABLE AS $$
  SELECT * FROM public.active_users;
$$;

-- the same columns of the same table, read without the view: a user that is not online is among the rows
CREATE FUNCTION public.s14_active_bypassing_view()
RETURNS SETOF public.active_users LANGUAGE sql STABLE AS $$
  SELECT * FROM public.users;
$$;

GRANT EXECUTE ON FUNCTION public.s14_active_through_view() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_active_bypassing_view() TO anon, authenticated, service_role;

-- ---- computed relationships over a view of a table the API does not serve

CREATE TABLE public.s14_orgs (
  id bigint PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE function_claims_private.s14_subscriptions (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL,
  price_intervals jsonb
);

CREATE VIEW public.s14_subscriptions AS
  SELECT id, org_id, price_intervals FROM function_claims_private.s14_subscriptions;

CREATE FUNCTION public.s14_via_view(org public.s14_orgs)
RETURNS SETOF public.s14_subscriptions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s14_subscriptions WHERE org_id = org.id;
$$;

-- the table the view is over, read without the view
CREATE FUNCTION public.s14_bypassing_view(org public.s14_orgs)
RETURNS SETOF public.s14_subscriptions LANGUAGE sql STABLE AS $$
  SELECT id, org_id, price_intervals FROM function_claims_private.s14_subscriptions WHERE org_id = org.id;
$$;

-- one arm reads the view, the other the table
CREATE FUNCTION public.s14_through_and_bypassing_view(org public.s14_orgs)
RETURNS SETOF public.s14_subscriptions LANGUAGE sql STABLE AS $$
  SELECT id, org_id, price_intervals FROM public.s14_subscriptions WHERE org_id = org.id
  UNION ALL
  SELECT id, org_id, price_intervals FROM function_claims_private.s14_subscriptions WHERE org_id = org.id;
$$;

GRANT ALL ON public.s14_orgs, public.s14_subscriptions TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_via_view(public.s14_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_bypassing_view(public.s14_orgs) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_through_and_bypassing_view(public.s14_orgs) TO anon, authenticated, service_role;

-- ---- a view column that is an expression of a stored column, read by computed relationships

CREATE TABLE public.s14_parents (
  id bigint PRIMARY KEY
);

CREATE TABLE public.s14_things (
  id bigint PRIMARY KEY,
  parent_id bigint NOT NULL,
  meta jsonb
);

CREATE VIEW public.s14_things_view AS
  SELECT id, parent_id, meta->>'tier' AS tier FROM public.s14_things;

-- reads the view: `tier` is the column of the view
CREATE FUNCTION public.s14_thing_via_view(p public.s14_parents)
RETURNS SETOF public.s14_things_view ROWS 1 LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s14_things_view WHERE parent_id = p.id;
$$;

-- reads the view and changes the column: it is no longer the column the view declares
CREATE FUNCTION public.s14_thing_via_view_coalesced(p public.s14_parents)
RETURNS SETOF public.s14_things_view ROWS 1 LANGUAGE sql STABLE AS $$
  SELECT id, parent_id, COALESCE(tier, 'a') AS tier FROM public.s14_things_view WHERE parent_id = p.id;
$$;

-- the same expression, written over the table: the view is not read
CREATE FUNCTION public.s14_thing_bypassing_view(p public.s14_parents)
RETURNS SETOF public.s14_things_view ROWS 1 LANGUAGE sql STABLE AS $$
  SELECT id, parent_id, meta->>'tier' FROM public.s14_things WHERE parent_id = p.id;
$$;

GRANT ALL ON public.s14_parents, public.s14_things, public.s14_things_view TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_thing_via_view(public.s14_parents) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_thing_via_view_coalesced(public.s14_parents) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s14_thing_bypassing_view(public.s14_parents) TO anon, authenticated, service_role;

-- ---- the rows of an RPC whose body is not traced

CREATE FUNCTION public.s14_untraced_messages(search_username text)
RETURNS SETOF public.messages LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.messages WHERE username = search_username;
END;
$$;

GRANT EXECUTE ON FUNCTION public.s14_untraced_messages(text) TO anon, authenticated, service_role;
