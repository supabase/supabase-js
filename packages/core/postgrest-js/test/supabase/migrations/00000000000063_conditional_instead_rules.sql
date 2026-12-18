-- A view whose only INSTEAD rule for a statement is conditional is no view that statement can write: PostgreSQL does not
-- rewrite it to the table below, it raises "Views with conditional DO INSTEAD rules are not automatically updatable"
-- (`rewriteHandler.c`, `RewriteQuery`: the qualified rule leaves a product the view's own rewrite is not allowed to
-- follow), whether or not the row the statement writes satisfies the rule's condition. Only an unconditional INSTEAD rule
-- or an INSTEAD OF trigger takes the statement, and either receives the whole `NEW` row, the computed columns of the view
-- included. The views below compute `secret` (a CASE over two stored columns, which the database cannot update by itself)
-- and have a conditional rule for one statement: alone, with a trigger beside it, and under a view that forwards the
-- column. The trigger stores `secret` with a prefix, the rule as it is. Object prefix `s63_`; the ids 10180 to 10189
-- belong to this migration.

CREATE TABLE public.s63_items (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  visible boolean NOT NULL DEFAULT true,
  secret text
);

CREATE FUNCTION public.s63_write_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.s63_items (id, name, secret) VALUES (new.id, new.name, 'trigger:' || new.secret);
  RETURN new;
END;
$$;

-- ---- the conditional INSERT rule alone: every INSERT fails, the UPDATE is the database's own
CREATE VIEW public.s63_cond_insert AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s63_items t;
CREATE RULE s63_cond_insert_insert AS ON INSERT TO public.s63_cond_insert WHERE NEW.id > 0 DO INSTEAD
  INSERT INTO public.s63_items (id, name, secret) VALUES (NEW.id, NEW.name, NEW.secret);
CREATE VIEW public.s63_outer_cond_insert AS SELECT id, name, secret FROM public.s63_cond_insert;

-- ---- the conditional UPDATE rule alone: every UPDATE fails, the INSERT is the database's own
CREATE VIEW public.s63_cond_update AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s63_items t;
CREATE RULE s63_cond_update_update AS ON UPDATE TO public.s63_cond_update WHERE OLD.id > 0 DO INSTEAD
  UPDATE public.s63_items SET name = NEW.name, secret = NEW.secret WHERE id = OLD.id;

-- ---- the control: the same conditional rule beside an INSTEAD OF trigger, which takes the statement. PostgREST always asks
-- for RETURNING and PostgreSQL then wants an unconditional rule with a RETURNING list on a relation with a conditional
-- rule, so only psql (no RETURNING) can execute this INSERT: the SDK type is the control
CREATE VIEW public.s63_cond_trigger AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s63_items t;
CREATE TRIGGER s63_cond_trigger_insert INSTEAD OF INSERT ON public.s63_cond_trigger
  FOR EACH ROW EXECUTE FUNCTION public.s63_write_item();
CREATE RULE s63_cond_trigger_insert AS ON INSERT TO public.s63_cond_trigger WHERE NEW.id > 10185 DO INSTEAD
  INSERT INTO public.s63_items (id, name, secret) VALUES (NEW.id, NEW.name, NEW.secret);
CREATE VIEW public.s63_outer_cond_trigger AS SELECT id, name, secret FROM public.s63_cond_trigger;

-- ---- the control: an unconditional rule beside a conditional one
CREATE VIEW public.s63_cond_both AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret FROM public.s63_items t;
CREATE RULE s63_cond_both_a AS ON INSERT TO public.s63_cond_both WHERE NEW.id > 10185 DO INSTEAD NOTHING;
CREATE RULE s63_cond_both_b AS ON INSERT TO public.s63_cond_both DO INSTEAD
  INSERT INTO public.s63_items (id, name, secret) VALUES (NEW.id, NEW.name, NEW.secret)
  RETURNING id, name, secret;
CREATE VIEW public.s63_outer_cond_both AS SELECT id, name, secret FROM public.s63_cond_both;

GRANT ALL ON public.s63_items, public.s63_cond_insert, public.s63_outer_cond_insert, public.s63_cond_update,
  public.s63_cond_trigger, public.s63_outer_cond_trigger, public.s63_cond_both, public.s63_outer_cond_both
  TO anon, authenticated, service_role;
