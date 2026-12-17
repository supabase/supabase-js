-- Arguments that take an explicit NULL, and the facts of writes to a view per statement.

-- ---- rpc arguments

-- a domain that excludes NULL: a call that sends NULL for it fails, so its argument takes none. One over it keeps the
-- restriction, and the control is the same function over the base type
CREATE DOMAIN public.s24_required_text AS text NOT NULL;
CREATE DOMAIN public.s24_required_slug AS public.s24_required_text;

CREATE FUNCTION public.s24_domain_arg(d public.s24_required_text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d::text;
$$;

CREATE FUNCTION public.s24_domain_chain_arg(d public.s24_required_slug)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d::text;
$$;

CREATE FUNCTION public.s24_base_arg(t text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT t;
$$;

-- an argument with a default: leaving it out selects the default, and NULL is a value like any other
CREATE FUNCTION public.s24_default_arg(a integer, b integer DEFAULT 10)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT coalesce(b, -1) + a;
$$;

-- STRICT: a NULL argument returns NULL without running the body. A declaration that the result is never NULL holds only
-- for a call that cannot send one
CREATE FUNCTION public.s24_strict_double(n integer)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 2;
$$;

-- the same, with no declaration: its result is NULL for a NULL argument
CREATE FUNCTION public.s24_strict_triple(n integer)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 3;
$$;

-- a STRICT function that returns rows: a NULL argument returns none
CREATE FUNCTION public.s24_strict_rows(n integer)
RETURNS SETOF integer LANGUAGE sql STABLE STRICT AS $$
  SELECT generate_series(1, n);
$$;

GRANT EXECUTE ON FUNCTION public.s24_domain_arg(public.s24_required_text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_domain_chain_arg(public.s24_required_slug) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_base_arg(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_default_arg(integer, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_strict_double(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_strict_triple(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s24_strict_rows(integer) TO anon, authenticated, service_role;

-- ---- writes to a view, per statement

CREATE TABLE public.s24_items (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  secret text,
  visible boolean NOT NULL DEFAULT true
);

-- `secret` is the stored value for a visible item and NULL for the others, whatever the data: the query says so. An
-- INSTEAD OF trigger takes the insert only: PostgreSQL updates the view by itself
CREATE VIEW public.s24_insert_only_items AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret
  FROM public.s24_items t;

-- the same, with a trigger for the update only
CREATE VIEW public.s24_update_only_items AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret
  FROM public.s24_items t;

CREATE FUNCTION public.s24_write_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s24_items (id, name, secret) VALUES (new.id, new.name, new.secret);
  ELSE
    UPDATE public.s24_items SET name = new.name, secret = new.secret WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s24_insert_only_items_insert INSTEAD OF INSERT ON public.s24_insert_only_items
  FOR EACH ROW EXECUTE FUNCTION public.s24_write_item();
CREATE TRIGGER s24_update_only_items_update INSTEAD OF UPDATE ON public.s24_update_only_items
  FOR EACH ROW EXECUTE FUNCTION public.s24_write_item();

GRANT ALL ON public.s24_items, public.s24_insert_only_items, public.s24_update_only_items
  TO anon, authenticated, service_role;
