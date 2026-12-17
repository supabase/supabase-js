-- An INSERT or an UPDATE an INSTEAD rule takes answers with the rule's RETURNING list, as a DELETE does (migration 55): the
-- rewritten statement replaces the one the application wrote (`rewriteHandler.c`, `rewriteRuleAction`), and PostgreSQL
-- answers `INSERT ... RETURNING` and `UPDATE ... RETURNING` of a relation with such a rule only with the unconditional
-- one's RETURNING list. The rules below return a NULL where the table says NOT NULL, and a NULL key; whatever the stored
-- row proves is not proved of the row they return. Each statement is taken by its own rule: a rule for the INSERT takes
-- nothing of an UPDATE. The ids 10000 to 10049 belong to this migration, and `pg_rewrite.ev_enabled` says when a rule
-- fires (migration 55): only 'O' and 'A' do.

-- what the rules below write, and answer with
CREATE TABLE public.s56_sink (
  id bigint PRIMARY KEY,
  note text
);

-- ---- the control: no rule, so a write answers with the row it stored
CREATE TABLE public.s56_plain (
  id bigint PRIMARY KEY,
  note text NOT NULL
);

-- ---- a table with a rule for the INSERT and one for the UPDATE, whose RETURNING lists return no key and no note
CREATE TABLE public.s56_ruled (
  id bigint PRIMARY KEY,
  note text NOT NULL
);
CREATE TABLE public.s56_insert_ruled (LIKE public.s56_ruled INCLUDING ALL);
CREATE TABLE public.s56_update_ruled (LIKE public.s56_ruled INCLUDING ALL);
CREATE TABLE public.s56_always (LIKE public.s56_ruled INCLUDING ALL);
CREATE TABLE public.s56_conditional (LIKE public.s56_ruled INCLUDING ALL);

-- the rows a rule takes stay: they are in place before the rules are, and the statements of the tests never reach them
INSERT INTO public.s56_ruled (id, note) VALUES (10000, 'kept');
INSERT INTO public.s56_insert_ruled (id, note) VALUES (10000, 'kept');
INSERT INTO public.s56_update_ruled (id, note) VALUES (10000, 'kept');
INSERT INTO public.s56_always (id, note) VALUES (10000, 'kept');

CREATE RULE s56_ruled_insert AS ON INSERT TO public.s56_ruled DO INSTEAD
  INSERT INTO public.s56_sink AS s (id, note) VALUES (NEW.id, NEW.note)
  RETURNING NULL::bigint AS id, NULL::text AS note;
CREATE RULE s56_ruled_update AS ON UPDATE TO public.s56_ruled DO INSTEAD
  UPDATE public.s56_sink AS s SET note = NEW.note WHERE s.id = OLD.id
  RETURNING NULL::bigint AS id, NULL::text AS note;

-- a rule for one statement takes nothing of the other
CREATE RULE s56_insert_ruled_insert AS ON INSERT TO public.s56_insert_ruled DO INSTEAD
  INSERT INTO public.s56_sink AS s (id, note) VALUES (NEW.id, NEW.note)
  RETURNING NULL::bigint AS id, NULL::text AS note;
CREATE RULE s56_update_ruled_update AS ON UPDATE TO public.s56_update_ruled DO INSTEAD
  UPDATE public.s56_sink AS s SET note = NEW.note WHERE s.id = OLD.id
  RETURNING NULL::bigint AS id, NULL::text AS note;

-- 'A' (always) fires in a normal session as 'O' (origin, the default) does
CREATE RULE s56_always_insert AS ON INSERT TO public.s56_always DO INSTEAD
  INSERT INTO public.s56_sink AS s (id, note) VALUES (NEW.id, NEW.note)
  RETURNING NULL::bigint AS id, NULL::text AS note;
CREATE RULE s56_always_update AS ON UPDATE TO public.s56_always DO INSTEAD
  UPDATE public.s56_sink AS s SET note = NEW.note WHERE s.id = OLD.id
  RETURNING NULL::bigint AS id, NULL::text AS note;
ALTER TABLE public.s56_always ENABLE ALWAYS RULE s56_always_insert;
ALTER TABLE public.s56_always ENABLE ALWAYS RULE s56_always_update;

-- a conditional rule takes the statements its condition holds of, and PostgreSQL answers a statement that has a RETURNING
-- list with one only through an unconditional rule: no response comes of this table, but the rule does intercept
CREATE RULE s56_conditional_insert AS ON INSERT TO public.s56_conditional WHERE NEW.id > 100000 DO INSTEAD
  INSERT INTO public.s56_sink (id, note) VALUES (NEW.id, NEW.note);
CREATE RULE s56_conditional_update AS ON UPDATE TO public.s56_conditional WHERE NEW.id > 100000 DO INSTEAD
  UPDATE public.s56_sink SET note = NEW.note WHERE id = OLD.id;

-- ---- the rule is below the view: a write to the view is rewritten to a write to the table, which the rule takes
CREATE VIEW public.s56_over_ruled AS
  SELECT id, note FROM public.s56_ruled;
-- a layer without a predicate, and one with
CREATE VIEW public.s56_over_over_ruled AS
  SELECT id, note FROM public.s56_over_ruled WHERE id > 0;
CREATE VIEW public.s56_over_insert_ruled AS
  SELECT id, note FROM public.s56_insert_ruled;

-- only a predicate ties the view to the table with the rule: a write to the view is rewritten to a write to `s56_plain`,
-- which no rule takes
CREATE VIEW public.s56_reads_ruled AS
  SELECT id, note FROM public.s56_plain WHERE id IN (SELECT id FROM public.s56_ruled);

-- the rule is on the view
CREATE VIEW public.s56_rule_view AS
  SELECT id, note FROM public.s56_plain;
CREATE RULE s56_rule_view_insert AS ON INSERT TO public.s56_rule_view DO INSTEAD
  INSERT INTO public.s56_sink AS s (id, note) VALUES (NEW.id, NEW.note)
  RETURNING NULL::bigint AS id, NULL::text AS note;
CREATE RULE s56_rule_view_update AS ON UPDATE TO public.s56_rule_view DO INSTEAD
  UPDATE public.s56_sink AS s SET note = NEW.note WHERE s.id = OLD.id
  RETURNING NULL::bigint AS id, NULL::text AS note;

GRANT ALL ON public.s56_sink, public.s56_plain, public.s56_ruled, public.s56_insert_ruled, public.s56_update_ruled,
  public.s56_always, public.s56_conditional, public.s56_over_ruled, public.s56_over_over_ruled,
  public.s56_over_insert_ruled, public.s56_reads_ruled, public.s56_rule_view
  TO anon, authenticated, service_role;
