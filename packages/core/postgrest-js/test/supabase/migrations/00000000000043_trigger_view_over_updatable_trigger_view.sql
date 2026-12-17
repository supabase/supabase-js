-- A read keeps the predicate of a view over a trigger view that PostgreSQL can also update by itself: the predicate
-- is not looked at by the write, the read of the same view still applies it (migration 40 does the same over a DISTINCT
-- trigger view PostgreSQL cannot update).

CREATE TABLE public.s43_things (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

-- no DISTINCT: PostgreSQL updates it by itself where no trigger takes the statement. `marker` is 1 for every row a read
-- returns with a positive `id`, and NULL for the others (a CASE with no ELSE)
CREATE VIEW public.s43_trigger_things AS
  SELECT t.id, t.label, CASE WHEN t.id > 0 THEN 1 END AS marker FROM public.s43_things t;

-- the trigger stores the row and returns `NEW`, in which `marker` is whatever the application wrote
CREATE FUNCTION public.s43_write_thing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s43_things (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s43_things SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s43_trigger_things_insert INSTEAD OF INSERT ON public.s43_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s43_write_thing();
CREATE TRIGGER s43_trigger_things_update INSTEAD OF UPDATE ON public.s43_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s43_write_thing();

-- a read applies the predicate, so `marker` is never NULL in it; a write answers with the row the trigger returns, which
-- no CHECK OPTION looks at
CREATE VIEW public.s43_unchecked_things AS
  SELECT id, label, marker FROM public.s43_trigger_things WHERE marker IS NOT NULL;

-- the control: no trigger anywhere, PostgreSQL updates the view by itself and no CHECK OPTION refuses a row its
-- predicate rejects: a read has a `note`, the row a write answers with may not
CREATE TABLE public.s43_notes (
  id bigint PRIMARY KEY,
  note text
);

CREATE VIEW public.s43_noted AS
  SELECT id, note FROM public.s43_notes WHERE note IS NOT NULL;

GRANT ALL ON public.s43_things, public.s43_trigger_things, public.s43_unchecked_things,
  public.s43_notes, public.s43_noted
  TO anon, authenticated, service_role;
