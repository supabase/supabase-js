-- Two things a response type must not narrow, both over the notes below (ids 9850-9899 belong to the tests).
--
-- 1. A DELETE through an INSTEAD rule answers with the rule's RETURNING list, which PostgreSQL substitutes into the
--    query (`rewriteDefine.c`: only an unconditional INSTEAD rule may have one; `rewriteHandler.c`:
--    `ReplaceVarsFromTargetList`). A view above the rule composes its own RETURNING over it. What the rule returns is
--    not what the view reads: a DELETE through a view PostgreSQL updates by itself answers with the rows it removed,
--    which are the ones the view's predicate keeps.
-- 2. An upsert is an INSERT that may update. PostgREST sends `ON CONFLICT` only when the target has a key: over a table
--    without one the statement is a plain INSERT, whatever the application meant.

CREATE TABLE public.s53_notes (
  id bigint PRIMARY KEY,
  note text
);

CREATE VIEW public.s53_noted AS
  SELECT id, note FROM public.s53_notes WHERE note IS NOT NULL;

-- ---- 1. DELETE
-- the view the rule is on: a read keeps the notes that have a text, the rule returns none
CREATE VIEW public.s53_ruled_delete AS
  SELECT id, note FROM public.s53_noted;

CREATE RULE s53_ruled_delete_delete AS ON DELETE TO public.s53_ruled_delete DO INSTEAD
  DELETE FROM public.s53_notes AS n WHERE n.id = OLD.id
  RETURNING n.id, NULL::text AS note;

-- a view above the rule: the DELETE is rewritten to the view with the rule, which takes it. The WHERE of the layer above
-- is a predicate of the rows removed, not of the row the rule returns
CREATE VIEW public.s53_over_ruled_delete AS
  SELECT id, note FROM public.s53_ruled_delete WHERE note IS NOT NULL;

-- the same without a predicate to bypass: the layer above has none, the rule is still below it
CREATE VIEW public.s53_plain_over_ruled_delete AS
  SELECT id, note FROM public.s53_ruled_delete;

-- two layers above
CREATE VIEW public.s53_over_over_ruled_delete AS
  SELECT id, note FROM public.s53_over_ruled_delete WHERE id > 0;

-- the rule on a table: the table says its note is NOT NULL, the rule returns none
CREATE TABLE public.s53_archive (
  id bigint PRIMARY KEY,
  note text NOT NULL
);

CREATE RULE s53_archive_delete AS ON DELETE TO public.s53_archive DO INSTEAD
  DELETE FROM public.s53_notes AS n WHERE n.id = OLD.id
  RETURNING n.id, NULL::text AS note;

-- the rule replaces the DELETE, so no statement ever removes this row: it is part of the fixture, and the note a test
-- deletes through the table is the one of `s53_notes` with the same id
INSERT INTO public.s53_archive (id, note) VALUES (9899, 'archived');

CREATE VIEW public.s53_over_archive AS
  SELECT id, note FROM public.s53_archive WHERE id > 0;

-- the shape of the view of migration 7 that has an INSERT trigger and a LOCAL option: the trigger takes the INSERT, the
-- UPDATE enforces the predicate, and a DELETE rule is on it
CREATE VIEW public.s53_checked_trigger_notes AS
  SELECT id, note FROM public.s53_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE FUNCTION public.s53_checked_trigger_notes_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.s53_notes (id, note) VALUES (NEW.id, NEW.note);
  RETURN NEW;
END $$;

CREATE TRIGGER s53_checked_trigger_notes_insert INSTEAD OF INSERT ON public.s53_checked_trigger_notes
  FOR EACH ROW EXECUTE FUNCTION public.s53_checked_trigger_notes_insert();

CREATE RULE s53_checked_trigger_notes_delete AS ON DELETE TO public.s53_checked_trigger_notes DO INSTEAD
  DELETE FROM public.s53_notes AS n WHERE n.id = OLD.id
  RETURNING n.id, NULL::text AS note;

-- the controls. A view with a CHECK OPTION and no rule: PostgreSQL deletes through the view and answers with the rows it
-- removed, which the view reads
CREATE VIEW public.s53_checked_notes AS
  SELECT id, note FROM public.s53_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

-- an INSTEAD OF trigger for the DELETE answers with the row it was given, as the view reads it
CREATE VIEW public.s53_checked_delete_triggered AS
  SELECT id, note FROM public.s53_notes WHERE note IS NOT NULL WITH LOCAL CHECK OPTION;

CREATE FUNCTION public.s53_delete_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.s53_notes WHERE id = OLD.id;
  RETURN OLD;
END $$;

CREATE TRIGGER s53_checked_delete_triggered_delete INSTEAD OF DELETE ON public.s53_checked_delete_triggered
  FOR EACH ROW EXECUTE FUNCTION public.s53_delete_note();

-- a rule for another statement is not a rule for the DELETE: the INSERT rule takes the INSERT alone
CREATE VIEW public.s53_insert_ruled AS
  SELECT id, note FROM public.s53_noted;

CREATE RULE s53_insert_ruled_insert AS ON INSERT TO public.s53_insert_ruled DO INSTEAD
  INSERT INTO public.s53_notes (id, note) VALUES (NEW.id, NEW.note)
  RETURNING id, note;

CREATE VIEW public.s53_over_insert_ruled AS
  SELECT id, note FROM public.s53_insert_ruled WHERE note IS NOT NULL;

-- ---- 2. an upsert over a table without a key: PostgREST has no key to conflict on, so it sends a plain INSERT
CREATE TABLE public.s53_keyless (
  id bigint NOT NULL,
  note text
);

-- the INSERT rule stores and returns the note as written, and drops every check option of the query, the cascaded one
-- above it too (migration 47)
CREATE VIEW public.s53_keyless_ruled AS
  SELECT id, note FROM public.s53_keyless WHERE id > 0
  WITH CASCADED CHECK OPTION;

CREATE RULE s53_keyless_ruled_insert AS ON INSERT TO public.s53_keyless_ruled DO INSTEAD
  INSERT INTO public.s53_keyless (id, note) VALUES (NEW.id, NEW.note)
  RETURNING id, note;

CREATE FUNCTION public.s53_keyless_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.s53_keyless SET note = NEW.note WHERE id = OLD.id;
  RETURN NEW;
END $$;

-- an INSTEAD OF trigger for UPDATE alone over the rule: the INSERT is rewritten through the view to the rule, the UPDATE
-- is taken by the trigger and the option of the view above checks its row
CREATE VIEW public.s53_keyless_update_intercepted AS
  SELECT id, note FROM public.s53_keyless_ruled;

CREATE TRIGGER s53_keyless_update_intercepted_update INSTEAD OF UPDATE ON public.s53_keyless_update_intercepted
  FOR EACH ROW EXECUTE FUNCTION public.s53_keyless_update();

CREATE VIEW public.s53_checked_over_keyless AS
  SELECT id, note FROM public.s53_keyless_update_intercepted WHERE note IS NOT NULL
  WITH CASCADED CHECK OPTION;

GRANT ALL ON public.s53_notes, public.s53_noted, public.s53_ruled_delete, public.s53_over_ruled_delete,
  public.s53_plain_over_ruled_delete, public.s53_over_over_ruled_delete, public.s53_archive, public.s53_over_archive,
  public.s53_checked_trigger_notes, public.s53_checked_notes, public.s53_checked_delete_triggered,
  public.s53_insert_ruled, public.s53_over_insert_ruled, public.s53_keyless, public.s53_keyless_ruled,
  public.s53_keyless_update_intercepted, public.s53_checked_over_keyless
  TO anon, authenticated, service_role;
