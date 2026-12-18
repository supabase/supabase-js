-- A view an INSTEAD rule and an INSTEAD OF trigger both take a statement of is answered by the rule: PostgreSQL rewrites
-- the statement with an unconditional INSTEAD rule before it looks for a trigger (`rewriteHandler.c`, `RewriteQuery`: the
-- view's own rewrite, and the trigger, only apply when no unqualified INSTEAD rule did). Which interception answers a
-- statement is not which columns the statement can forward to it: a rule receives the whole `NEW` row as a trigger does,
-- the computed columns of the view included, and a view above that only forwards a column hands it on. The views below have
-- the rule and the trigger on one view, the rule alone, and the trigger alone, each under a view that forwards a computed
-- column. The trigger stores `secret` with a prefix, the rule as it is: the stored value says which one took the
-- statement. Object prefix `s60_`; the ids 10200 to 10249 belong to this migration.

CREATE TABLE public.s60_items (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  visible boolean NOT NULL DEFAULT true,
  secret text
);

CREATE FUNCTION public.s60_write_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s60_items (id, name, secret) VALUES (new.id, new.name, 'trigger:' || new.secret);
  ELSE
    UPDATE public.s60_items SET name = new.name, secret = 'trigger:' || new.secret WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

-- `secret` is a CASE over two stored columns, which the database cannot update by itself
-- ---- the rule and the trigger take the INSERT
CREATE VIEW public.s60_insert_both AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s60_items t;
CREATE TRIGGER s60_insert_both_insert INSTEAD OF INSERT ON public.s60_insert_both
  FOR EACH ROW EXECUTE FUNCTION public.s60_write_item();
CREATE RULE s60_insert_both_insert AS ON INSERT TO public.s60_insert_both DO INSTEAD
  INSERT INTO public.s60_items (id, name, secret) VALUES (NEW.id, NEW.name, NEW.secret)
  RETURNING id, name, secret;
CREATE VIEW public.s60_outer_insert_both AS SELECT id, name, secret FROM public.s60_insert_both;

-- ---- the rule and the trigger take the UPDATE
CREATE VIEW public.s60_update_both AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s60_items t;
CREATE TRIGGER s60_update_both_update INSTEAD OF UPDATE ON public.s60_update_both
  FOR EACH ROW EXECUTE FUNCTION public.s60_write_item();
CREATE RULE s60_update_both_update AS ON UPDATE TO public.s60_update_both DO INSTEAD
  UPDATE public.s60_items SET name = NEW.name, secret = NEW.secret WHERE id = OLD.id
  RETURNING id, name, secret;
CREATE VIEW public.s60_outer_update_both AS SELECT id, name, secret FROM public.s60_update_both;

-- ---- the controls: the rule alone, for each statement
CREATE VIEW public.s60_insert_rule AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s60_items t;
CREATE RULE s60_insert_rule_insert AS ON INSERT TO public.s60_insert_rule DO INSTEAD
  INSERT INTO public.s60_items (id, name, secret) VALUES (NEW.id, NEW.name, NEW.secret)
  RETURNING id, name, secret;
CREATE VIEW public.s60_outer_insert_rule AS SELECT id, name, secret FROM public.s60_insert_rule;

CREATE VIEW public.s60_update_rule AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s60_items t;
CREATE RULE s60_update_rule_update AS ON UPDATE TO public.s60_update_rule DO INSTEAD
  UPDATE public.s60_items SET name = NEW.name, secret = NEW.secret WHERE id = OLD.id
  RETURNING id, name, secret;
CREATE VIEW public.s60_outer_update_rule AS SELECT id, name, secret FROM public.s60_update_rule;

-- ---- the controls: the trigger alone, for each statement (the views of migration 24 and migration 28 take the INSERT)
CREATE VIEW public.s60_outer_update_trigger AS SELECT id, name, secret FROM public.s24_update_only_items;

GRANT ALL ON public.s60_items, public.s60_insert_both, public.s60_outer_insert_both, public.s60_update_both,
  public.s60_outer_update_both, public.s60_insert_rule, public.s60_outer_insert_rule, public.s60_update_rule,
  public.s60_outer_update_rule, public.s60_outer_update_trigger TO anon, authenticated, service_role;
