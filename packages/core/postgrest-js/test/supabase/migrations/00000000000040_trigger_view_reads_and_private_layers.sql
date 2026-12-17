-- Views over a view an INSTEAD OF trigger takes, a third time: the predicate of a view over a trigger view that a read
-- still applies, and the layer between an exposed view and a trigger view that no schema PostgREST exposes holds.

-- ---- an outer predicate over a trigger view, read through a marker the trigger view computes
CREATE TABLE public.s40_things (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

-- DISTINCT: PostgreSQL cannot update it by itself, only its trigger takes a write. `marker` is 1 for every row a read
-- returns with a positive `id`, and NULL for the others (a CASE with no ELSE)
CREATE VIEW public.s40_trigger_things AS
  SELECT DISTINCT t.id, t.label, CASE WHEN t.id > 0 THEN 1 END AS marker FROM public.s40_things t;

-- the trigger stores the row and returns `NEW`, in which `marker` is whatever the application wrote
CREATE FUNCTION public.s40_write_thing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s40_things (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s40_things SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s40_trigger_things_insert INSTEAD OF INSERT ON public.s40_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s40_write_thing();
CREATE TRIGGER s40_trigger_things_update INSTEAD OF UPDATE ON public.s40_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s40_write_thing();

-- a read applies the predicate, so `marker` is never NULL in it; a write answers with the row the trigger returns, which
-- no CHECK OPTION looks at
CREATE VIEW public.s40_unchecked_things AS
  SELECT id, label, marker FROM public.s40_trigger_things WHERE marker IS NOT NULL;

-- a layer over it: the predicate below still holds for a read, and still proves nothing of a write
CREATE VIEW public.s40_nested_things AS
  SELECT id, label, marker FROM public.s40_unchecked_things;

-- ---- an expression in a layer of a schema PostgREST does not expose, between an exposed view and a trigger view
CREATE SCHEMA s40_private;

CREATE TABLE public.s40_layered (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

CREATE VIEW public.s40_layer_trigger_things AS
  SELECT t.id, t.label, 1 AS marker FROM public.s40_layered t;

CREATE FUNCTION public.s40_write_layered() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s40_layered (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s40_layered SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s40_layer_trigger_things_insert INSTEAD OF INSERT ON public.s40_layer_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s40_write_layered();
CREATE TRIGGER s40_layer_trigger_things_update INSTEAD OF UPDATE ON public.s40_layer_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s40_write_layered();

-- the private layer computes `display`: no column the trigger below can receive
CREATE VIEW s40_private.display_things AS
  SELECT id, label, marker, upper(label) AS display FROM public.s40_layer_trigger_things;
CREATE VIEW public.s40_outer_display AS SELECT * FROM s40_private.display_things;

-- the control: a private layer that passes every column through
CREATE VIEW s40_private.passthrough_things AS
  SELECT id, label, marker FROM public.s40_layer_trigger_things;
CREATE VIEW public.s40_outer_passthrough AS SELECT * FROM s40_private.passthrough_things;

GRANT ALL ON public.s40_things, public.s40_trigger_things, public.s40_unchecked_things,
  public.s40_nested_things, public.s40_layered, public.s40_layer_trigger_things,
  public.s40_outer_display, public.s40_outer_passthrough
  TO anon, authenticated, service_role;
