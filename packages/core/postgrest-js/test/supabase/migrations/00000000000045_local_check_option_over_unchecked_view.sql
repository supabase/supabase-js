-- A CHECK OPTION enforces the predicates of the views below it only when it is CASCADED: a LOCAL one enforces its own
-- view's predicate alone (the rewriter, `rewriteHandler.c`). Over the unchecked, automatically updatable `s43_noted`
-- (which keeps the rows with a `note`), a write through the LOCAL view stores and returns a row without one, and a write
-- through the CASCADED one is refused. The types prove the `note` of the row a write through the CASCADED view answers
-- with, and not that of the LOCAL one.

CREATE VIEW public.s45_local_noted AS
  SELECT id, note FROM public.s43_noted WHERE id > 0
  WITH LOCAL CHECK OPTION;

CREATE VIEW public.s45_cascaded_noted AS
  SELECT id, note FROM public.s43_noted WHERE id > 0
  WITH CASCADED CHECK OPTION;

-- the control: a CHECK OPTION over the table that holds the predicate keeps it for the row a write answers with
CREATE VIEW public.s45_checked_noted AS
  SELECT id, note FROM public.s43_notes WHERE note IS NOT NULL
  WITH LOCAL CHECK OPTION;

GRANT ALL ON public.s45_local_noted, public.s45_cascaded_noted, public.s45_checked_noted
  TO anon, authenticated, service_role;
