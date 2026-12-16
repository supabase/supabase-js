-- A view's WHERE is a proof for the rows the view returns, not for the row of a write through it. A CHECK OPTION
-- rejects such a row, but only on the automatic write path: an INSTEAD OF trigger or an INSTEAD rule takes the write
-- before the option is looked at, and RETURNING gives the row back as it was written.
CREATE TABLE public.vw_notes (
  id int PRIMARY KEY,
  note text
);

INSERT INTO public.vw_notes (id, note) VALUES (1, 'first');

-- the control: the CHECK OPTION is enforced, so a write returns only rows the WHERE keeps
CREATE VIEW public.vw_checked_notes AS
  SELECT id, note FROM public.vw_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE VIEW public.vw_checked_trigger_notes AS
  SELECT id, note FROM public.vw_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE FUNCTION public.vw_checked_trigger_notes_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.vw_notes (id, note) VALUES (NEW.id, NEW.note);
  RETURN NEW;
END $$;

CREATE TRIGGER vw_checked_trigger_notes_insert INSTEAD OF INSERT ON public.vw_checked_trigger_notes
  FOR EACH ROW EXECUTE FUNCTION public.vw_checked_trigger_notes_insert();

CREATE VIEW public.vw_checked_rule_notes AS
  SELECT id, note FROM public.vw_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE RULE vw_checked_rule_notes_insert AS ON INSERT TO public.vw_checked_rule_notes DO INSTEAD
  INSERT INTO public.vw_notes (id, note) VALUES (NEW.id, NEW.note) RETURNING id, note;

-- a write through a view over a view is rewritten to the inner view. An INSTEAD rule there rewrites it again, and every
-- check option of the query is ignored then, the one of the outer view too. An INSTEAD OF trigger runs first, then the
-- tuple it returns is checked against the option of the outer view: only the option of the view the trigger belongs
-- to is ignored
CREATE VIEW public.vw_outer_checked_trigger_notes AS
  SELECT id, note FROM public.vw_checked_trigger_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE VIEW public.vw_outer_checked_rule_notes AS
  SELECT id, note FROM public.vw_checked_rule_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

-- the control: nothing below takes the write, so the outer option is enforced
CREATE VIEW public.vw_outer_checked_notes AS
  SELECT id, note FROM public.vw_checked_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

GRANT ALL ON public.vw_notes, public.vw_checked_notes, public.vw_checked_trigger_notes,
  public.vw_checked_rule_notes, public.vw_outer_checked_trigger_notes, public.vw_outer_checked_rule_notes,
  public.vw_outer_checked_notes TO anon, authenticated, service_role;
