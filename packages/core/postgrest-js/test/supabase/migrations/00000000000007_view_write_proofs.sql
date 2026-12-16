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

GRANT ALL ON public.vw_notes, public.vw_checked_notes, public.vw_checked_trigger_notes,
  public.vw_checked_rule_notes TO anon, authenticated, service_role;
