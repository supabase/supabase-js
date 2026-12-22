-- A write to a view is rewritten down to the one relation the view selects from, and what takes it there decides how it is
-- answered: an INSTEAD OF trigger, or an INSTEAD rule. The relations only a predicate reads are never written, so a
-- trigger or a rule among them takes nothing: the view inherits the kind of interception the write reaches, and no other.
-- The views below have both kinds in reach (one below the view the write goes through, one in a predicate), and the
-- statement is taken by the first. Object prefix `s58_`; the ids 10100 to 10149 belong to this migration.

-- the write goes to a view with an INSTEAD OF INSERT trigger (migration 24); the predicate reads a table with an INSTEAD
-- INSERT rule (migration 56)
CREATE VIEW public.s58_trigger_over_rule_predicate AS
  SELECT id, name FROM public.s24_insert_only_items
  WHERE EXISTS (SELECT 1 FROM public.s56_ruled);

-- the write goes to a table with an INSTEAD INSERT rule; the predicate reads a view with an INSTEAD OF INSERT trigger
CREATE VIEW public.s58_rule_over_trigger_predicate AS
  SELECT id, note FROM public.s56_insert_ruled
  WHERE EXISTS (SELECT 1 FROM public.s24_insert_only_items);

-- the controls: each takes the statement, and reads nothing of the other kind
CREATE VIEW public.s58_trigger_only AS
  SELECT id, name FROM public.s24_insert_only_items;
CREATE VIEW public.s58_rule_only AS
  SELECT id, note FROM public.s56_insert_ruled;

GRANT ALL ON public.s58_trigger_over_rule_predicate, public.s58_rule_over_trigger_predicate, public.s58_trigger_only,
  public.s58_rule_only TO anon, authenticated, service_role;
