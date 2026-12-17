-- Views over a view an INSTEAD OF trigger takes: a trigger on a view outside the exposed schemas, what a view that
-- PostgreSQL cannot update by itself inherits from the trigger below it, a CHECK OPTION above a trigger that normalizes
-- its input, and a relation union that holds a trigger view next to a plain one (the views and the trigger of migration
-- 22).

-- ---- a trigger on a view of a schema PostgREST does not expose
CREATE SCHEMA s32_private;

CREATE TABLE public.s32_things (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

-- `marker` is the constant 1 for every row a read returns
CREATE VIEW s32_private.trigger_things AS
  SELECT t.id, t.label, 1 AS marker FROM public.s32_things t;

CREATE FUNCTION public.s32_write_thing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s32_things (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s32_things SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER trigger_things_insert INSTEAD OF INSERT ON s32_private.trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s32_write_thing();
CREATE TRIGGER trigger_things_update INSTEAD OF UPDATE ON s32_private.trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s32_write_thing();

-- the exposed view over it: PostgreSQL rewrites a write to the view below, whose trigger answers with `NEW`
CREATE VIEW public.s32_outer_private_things AS SELECT id, label, marker FROM s32_private.trigger_things;

-- ---- what a view PostgreSQL cannot update by itself inherits from the trigger of a view below it

-- an aggregate: no write to it is rewritten to a write to the view below
CREATE VIEW public.s32_thing_summary AS SELECT count(*) AS n FROM public.s22_trigger_things;

-- updatable, with one column that is an expression: the trigger below takes the columns that pass through, and `display`
-- is no column a write can set
CREATE VIEW public.s32_display_things AS
  SELECT id, label, marker, upper(label) AS display FROM public.s22_trigger_things;

-- ---- a CHECK OPTION above a trigger that normalizes what it receives
CREATE TABLE public.s32_checked_rows (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

CREATE VIEW public.s32_normalized_things AS
  SELECT t.id, t.label, 1 AS marker FROM public.s32_checked_rows t;

-- the trigger stores the row and answers with a `marker` that is never NULL, whatever the write holds
CREATE FUNCTION public.s32_write_normalized() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s32_checked_rows (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s32_checked_rows SET label = new.label WHERE id = old.id;
  END IF;
  new.marker := coalesce(new.marker, 1);
  RETURN new;
END;
$$;

CREATE TRIGGER s32_normalized_things_insert INSTEAD OF INSERT ON public.s32_normalized_things
  FOR EACH ROW EXECUTE FUNCTION public.s32_write_normalized();
CREATE TRIGGER s32_normalized_things_update INSTEAD OF UPDATE ON public.s32_normalized_things
  FOR EACH ROW EXECUTE FUNCTION public.s32_write_normalized();

-- the row the trigger returns is checked against it, so a response always has a `marker`
CREATE VIEW public.s32_checked_normalized_things AS
  SELECT id, label, marker FROM public.s32_normalized_things WHERE marker IS NOT NULL
  WITH CHECK OPTION;

GRANT ALL ON public.s32_things, public.s32_checked_rows,
  public.s32_outer_private_things, public.s32_thing_summary, public.s32_display_things,
  public.s32_normalized_things, public.s32_checked_normalized_things
  TO anon, authenticated, service_role;
