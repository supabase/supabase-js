-- Views over a view an INSTEAD OF trigger takes, once more: an unchecked predicate above a trigger view PostgreSQL cannot
-- update by itself, a second automatically updatable layer over a view that holds an expression, and a view whose only
-- tie to a trigger view is a predicate (the views and the trigger of migrations 22 and 32).

-- ---- an outer predicate with and without a CHECK OPTION
CREATE TABLE public.s38_things (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

-- DISTINCT: PostgreSQL cannot update it by itself, only its trigger takes a write. `marker` is the constant 1 for every
-- row a read returns
CREATE VIEW public.s38_trigger_things AS
  SELECT DISTINCT t.id, t.label, 1 AS marker FROM public.s38_things t;

-- the trigger stores the row and returns `NEW`, in which `marker` is whatever the application wrote
CREATE FUNCTION public.s38_write_thing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s38_things (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s38_things SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s38_trigger_things_insert INSTEAD OF INSERT ON public.s38_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s38_write_thing();
CREATE TRIGGER s38_trigger_things_update INSTEAD OF UPDATE ON public.s38_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s38_write_thing();

-- a write to either view is rewritten to the view below, and its trigger answers with `NEW`: without a CHECK OPTION the
-- predicate proves nothing of that row
CREATE VIEW public.s38_unchecked_things AS
  SELECT id, label, marker FROM public.s38_trigger_things WHERE marker IS NOT NULL;

-- with one, the row the trigger returns is checked against the predicate
CREATE VIEW public.s38_checked_things AS
  SELECT id, label, marker FROM public.s38_trigger_things WHERE marker IS NOT NULL
  WITH CHECK OPTION;

-- ---- a second layer over a view with an expression: `display` is no column the trigger below can receive
CREATE VIEW public.s38_display_wrapper AS SELECT * FROM public.s32_display_things;

-- ---- a trigger view that only a predicate mentions: the view updates the plain view below it, which no trigger takes
CREATE VIEW public.s38_guarded_plain_things AS
  SELECT p.* FROM public.s22_plain_things p
  WHERE EXISTS (SELECT 1 FROM public.s22_trigger_things);

GRANT ALL ON public.s38_things, public.s38_trigger_things, public.s38_unchecked_things,
  public.s38_checked_things, public.s38_display_wrapper, public.s38_guarded_plain_things
  TO anon, authenticated, service_role;
