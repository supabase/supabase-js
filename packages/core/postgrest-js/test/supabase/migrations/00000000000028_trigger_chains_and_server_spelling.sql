-- Rows an INSTEAD OF trigger returns, seen through a JSON path and through a view over the trigger's view; a relation
-- named after a keyword; the nullable side of an outer join that a WHERE proves matched.

-- ---- a JSON path of the row a trigger returns

CREATE TABLE public.s28_profiles (
  id bigint PRIMARY KEY,
  data jsonb NOT NULL
);

-- a stored `jsonb NOT NULL` column the test constrains to a JSON Schema. The trigger stores what it likes and returns
-- `NEW`: the document it returns is the one the application wrote
CREATE VIEW public.s28_trigger_profiles AS SELECT p.id, p.data FROM public.s28_profiles p;

-- the same, with no trigger: PostgreSQL updates it by itself
CREATE VIEW public.s28_plain_profiles AS SELECT p.id, p.data FROM public.s28_profiles p;

CREATE FUNCTION public.s28_write_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.s28_profiles SET data = new.data WHERE id = old.id;
  RETURN new;
END;
$$;

CREATE TRIGGER s28_trigger_profiles_update INSTEAD OF UPDATE ON public.s28_trigger_profiles
  FOR EACH ROW EXECUTE FUNCTION public.s28_write_profile();

-- ---- a write through a view over a view an INSTEAD OF trigger takes (the views and the trigger of migrations 22 and 24)

-- PostgreSQL rewrites a write to either of these to the view below, whose trigger answers with `NEW`
CREATE VIEW public.s28_outer_things AS SELECT id, label, marker FROM public.s22_trigger_things;
CREATE VIEW public.s28_outer_outer_things AS SELECT id, label, marker FROM public.s28_outer_things;

-- the control over the view with no trigger: the write is answered with the row of the query
CREATE VIEW public.s28_outer_plain_things AS SELECT id, label, marker FROM public.s22_plain_things;

-- a guarantee the outer view enforces itself: the row the trigger returns is checked against it
CREATE VIEW public.s28_checked_things AS
  SELECT id, label, marker FROM public.s22_trigger_things WHERE marker IS NOT NULL
  WITH CHECK OPTION;

-- the trigger of the view below takes one statement only: the other is written by PostgreSQL
CREATE VIEW public.s28_outer_insert_only_items AS
  SELECT id, name, secret FROM public.s24_insert_only_items;

-- ---- a relation named after a keyword, and a computed relationship that takes its row
CREATE TABLE public.s28_peers (
  id bigint PRIMARY KEY
);

CREATE TABLE public.json_table (
  id bigint PRIMARY KEY,
  peer_id bigint REFERENCES public.s28_peers (id)
);

CREATE FUNCTION public.s28_json_table_peer(public.json_table)
RETURNS SETOF public.s28_peers LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT * FROM public.s28_peers WHERE id = ($1).peer_id;
$$;

-- ---- the nullable side of an outer join, proven matched by a WHERE
CREATE TABLE public.s28_authors (
  id bigint PRIMARY KEY,
  bio text
);

CREATE TABLE public.s28_books (
  id bigint PRIMARY KEY,
  author_id bigint REFERENCES public.s28_authors (id)
);

-- `bio` is a stored nullable column: the WHERE says the author matched, so the join adds no NULL to it
CREATE VIEW public.s28_matched_bios AS
  SELECT b.id, a.bio
  FROM public.s28_books b LEFT JOIN public.s28_authors a ON a.id = b.author_id
  WHERE a.id IS NOT NULL;

-- the control: nothing says the author matched
CREATE VIEW public.s28_all_bios AS
  SELECT b.id, a.bio
  FROM public.s28_books b LEFT JOIN public.s28_authors a ON a.id = b.author_id;

CREATE FUNCTION public.s28_matched_bio_rows()
RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT b.id, a.bio
  FROM public.s28_books b LEFT JOIN public.s28_authors a ON a.id = b.author_id
  WHERE a.id IS NOT NULL;
$$;

CREATE FUNCTION public.s28_all_bio_rows()
RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT b.id, a.bio
  FROM public.s28_books b LEFT JOIN public.s28_authors a ON a.id = b.author_id;
$$;

GRANT ALL ON public.s28_profiles, public.s28_trigger_profiles, public.s28_plain_profiles,
  public.s28_outer_things, public.s28_outer_outer_things, public.s28_outer_plain_things,
  public.s28_checked_things, public.s28_outer_insert_only_items,
  public.s28_peers, public.json_table, public.s28_authors, public.s28_books,
  public.s28_matched_bios, public.s28_all_bios
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s28_json_table_peer(public.json_table) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s28_matched_bio_rows() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s28_all_bio_rows() TO anon, authenticated, service_role;
