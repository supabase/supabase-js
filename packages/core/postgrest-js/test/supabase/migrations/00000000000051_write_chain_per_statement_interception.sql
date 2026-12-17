-- An interception of one statement does not end what another statement of the same view reaches. A rule or an INSTEAD OF
-- trigger takes the statement it is for (`view_has_instead_trigger` asks for the event, `rewriteHandler.c`): PostgreSQL
-- rewrites any other statement through the layer, down to whatever the chain holds below it, a rule that drops the check
-- options of the query included. The views and tables are those of migrations 43, 47 and 49: `s43_notes` holds the notes,
-- `s43_noted` keeps the ones that have a `note`, `s47_ruled` has an INSERT rule that stores and returns the note as
-- written, and `s49_store_note()` is the trigger function that stores the row and returns `NEW`.

-- an INSTEAD OF trigger for UPDATE alone, over the INSERT rule of `s47_ruled`: an INSERT is rewritten through the view to
-- the rule, which drops the CASCADED option above it, and an UPDATE is taken by the trigger, whose row that option checks
CREATE VIEW public.s51_update_intercepted AS
  SELECT id, note FROM public.s47_ruled;

CREATE TRIGGER s51_update_intercepted_update INSTEAD OF UPDATE ON public.s51_update_intercepted
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();

CREATE VIEW public.s51_checked_over_update_intercepted AS
  SELECT id, note FROM public.s51_update_intercepted WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

-- the reverse: an INSTEAD OF trigger for INSERT alone over an UPDATE rule. The UPDATE rule stores the note as written and
-- returns it
CREATE VIEW public.s51_update_ruled AS
  SELECT id, note FROM public.s43_noted WHERE id > 0
  WITH CASCADED CHECK OPTION;

CREATE RULE s51_update_ruled_update AS ON UPDATE TO public.s51_update_ruled DO INSTEAD
  UPDATE public.s43_notes SET note = NEW.note WHERE id = OLD.id
  RETURNING id, note;

CREATE VIEW public.s51_insert_intercepted AS
  SELECT id, note FROM public.s51_update_ruled;

CREATE TRIGGER s51_insert_intercepted_insert INSTEAD OF INSERT ON public.s51_insert_intercepted
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();

CREATE VIEW public.s51_checked_over_insert_intercepted AS
  SELECT id, note FROM public.s51_insert_intercepted WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

-- the controls. A trigger for both statements takes both of them at the layer: the option above checks the row it returns
CREATE VIEW public.s51_both_intercepted AS
  SELECT id, note FROM public.s47_ruled;

CREATE TRIGGER s51_both_intercepted_insert INSTEAD OF INSERT ON public.s51_both_intercepted
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();
CREATE TRIGGER s51_both_intercepted_update INSTEAD OF UPDATE ON public.s51_both_intercepted
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();

CREATE VIEW public.s51_checked_over_both_intercepted AS
  SELECT id, note FROM public.s51_both_intercepted WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

-- a rule for both statements drops the option above it from both
CREATE VIEW public.s51_both_ruled AS
  SELECT id, note FROM public.s43_noted;

CREATE RULE s51_both_ruled_insert AS ON INSERT TO public.s51_both_ruled DO INSTEAD
  INSERT INTO public.s43_notes (id, note) VALUES (NEW.id, NEW.note)
  RETURNING id, note;
CREATE RULE s51_both_ruled_update AS ON UPDATE TO public.s51_both_ruled DO INSTEAD
  UPDATE public.s43_notes SET note = NEW.note WHERE id = OLD.id
  RETURNING id, note;

CREATE VIEW public.s51_checked_over_both_ruled AS
  SELECT id, note FROM public.s51_both_ruled WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

-- nothing intercepts either statement: the option enforces the predicate of the chain, for both
CREATE VIEW public.s51_plain AS
  SELECT id, note FROM public.s43_noted;

CREATE VIEW public.s51_checked_over_plain AS
  SELECT id, note FROM public.s51_plain WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

-- the interception tests of migration 49 never violate the option above the layer: its threshold is 100000. These
-- wrappers over the same two layers stop at 9970, so an id above it separates an option the rule voided (the write
-- succeeds) from one the trigger's row is checked against (44000)
CREATE VIEW public.s51_ruled_wrapper AS
  SELECT id, note FROM public.s49_ruled_subquery WHERE id < 9970
  WITH CASCADED CHECK OPTION;

CREATE VIEW public.s51_triggered_wrapper AS
  SELECT id, note FROM public.s49_triggered_subquery WHERE id < 9970
  WITH CASCADED CHECK OPTION;

GRANT ALL ON public.s51_update_intercepted, public.s51_checked_over_update_intercepted, public.s51_update_ruled,
  public.s51_insert_intercepted, public.s51_checked_over_insert_intercepted, public.s51_both_intercepted,
  public.s51_checked_over_both_intercepted, public.s51_both_ruled, public.s51_checked_over_both_ruled,
  public.s51_plain, public.s51_checked_over_plain, public.s51_ruled_wrapper, public.s51_triggered_wrapper
  TO anon, authenticated, service_role;
