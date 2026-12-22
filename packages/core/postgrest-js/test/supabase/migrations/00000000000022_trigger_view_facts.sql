-- Views written by INSTEAD OF triggers. The row a trigger returns is the one it chooses (usually `NEW`), not the one the
-- view's query selects: the query's constants and NOT NULL proofs do not hold of it.
CREATE TABLE public.s22_things (
  id bigint PRIMARY KEY,
  label text NOT NULL
);

-- `marker` is the constant 1 for every row a read returns
CREATE VIEW public.s22_trigger_things AS
  SELECT t.id, t.label, 1 AS marker FROM public.s22_things t;

-- the same, with no trigger: PostgreSQL updates it by itself and answers with the row of the view's query
CREATE VIEW public.s22_plain_things AS
  SELECT t.id, t.label, 1 AS marker FROM public.s22_things t;

CREATE FUNCTION public.s22_write_thing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s22_things (id, label) VALUES (new.id, new.label);
  ELSE
    UPDATE public.s22_things SET label = new.label WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s22_trigger_things_insert INSTEAD OF INSERT ON public.s22_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s22_write_thing();
CREATE TRIGGER s22_trigger_things_update INSTEAD OF UPDATE ON public.s22_trigger_things
  FOR EACH ROW EXECUTE FUNCTION public.s22_write_thing();

GRANT ALL ON public.s22_things, public.s22_trigger_things, public.s22_plain_things
  TO anon, authenticated, service_role;
