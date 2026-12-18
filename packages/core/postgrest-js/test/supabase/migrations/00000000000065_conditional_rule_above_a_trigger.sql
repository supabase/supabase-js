-- A view whose only INSTEAD rule for a statement is conditional refuses that statement itself: PostgreSQL does not rewrite
-- it to the view below, even when an INSTEAD OF trigger there would take it (`rewriteHandler.c`, `RewriteQuery`: "Views
-- with conditional DO INSTEAD rules are not automatically updatable"). So a trigger below a view that refuses the UPDATE
-- takes no UPDATE, and the computed column `secret` the view forwards to it is no input. The view below is the one of
-- migration 24 (an INSTEAD OF UPDATE trigger that stores `secret`), as under `s60_outer_update_trigger`, which is the
-- control: the same forwarding view without the rule. Object prefix `s65_`; no row is written.

CREATE VIEW public.s65_outer_update_refused AS SELECT id, name, secret FROM public.s24_update_only_items;
CREATE RULE s65_outer_update_refused_update AS ON UPDATE TO public.s65_outer_update_refused WHERE OLD.id > 0 DO INSTEAD
  UPDATE public.s24_items SET name = NEW.name WHERE id = OLD.id;

GRANT ALL ON public.s65_outer_update_refused TO anon, authenticated, service_role;
