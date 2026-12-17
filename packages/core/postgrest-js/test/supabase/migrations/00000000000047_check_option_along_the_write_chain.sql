-- What a write through a view enforces depends on every layer it is rewritten through, not on the outermost view alone
-- (the rewriter, `rewriteHandler.c`): a view with a CHECK OPTION enforces its own predicate, a CASCADED one enforces the
-- predicate of every view below it that PostgreSQL rewrites the write through, an option anywhere in the chain counts,
-- and a write that leaves the chain (an INSTEAD rule, which makes PostgreSQL drop every check option of the query)
-- enforces nothing. The views and tables are those of migrations 43 and 45: `s43_noted` keeps the rows with a `note` and
-- has no option, `s45_local_noted` and `s45_cascaded_noted` select the positive ids of it WITH LOCAL / CASCADED CHECK
-- OPTION.

-- LOCAL over CASCADED over unchecked: the middle option still enforces `s43_noted`, whatever the outer one is
CREATE VIEW public.s47_local_over_cascaded AS
  SELECT id, note FROM public.s45_cascaded_noted WHERE id < 100000
  WITH LOCAL CHECK OPTION;

-- the control: LOCAL over LOCAL over unchecked, in which nothing cascades to `s43_noted`
CREATE VIEW public.s47_local_over_local AS
  SELECT id, note FROM public.s45_local_noted WHERE id < 100000
  WITH LOCAL CHECK OPTION;

-- CASCADED over LOCAL over unchecked, and over a layer with no option at all: the outer option reaches every layer
CREATE VIEW public.s47_cascaded_over_local AS
  SELECT id, note FROM public.s45_local_noted WHERE id < 100000
  WITH CASCADED CHECK OPTION;

CREATE VIEW public.s47_plain_noted AS
  SELECT id, note FROM public.s43_noted WHERE id > 0;

CREATE VIEW public.s47_cascaded_over_plain AS
  SELECT id, note FROM public.s47_plain_noted WHERE id < 100000
  WITH CASCADED CHECK OPTION;

-- an INSTEAD rule takes the INSERT before any option is looked at: the row goes to the table as written, `s43_noted`
-- and its predicate are never reached, and the rule answers with what it stored
CREATE VIEW public.s47_ruled AS
  SELECT id, note FROM public.s43_noted WHERE id > 0
  WITH CASCADED CHECK OPTION;

CREATE RULE s47_ruled_insert AS ON INSERT TO public.s47_ruled DO INSTEAD
  INSERT INTO public.s43_notes (id, note) VALUES (NEW.id, NEW.note)
  RETURNING id, note;

-- a CASCADED option over a view with such a rule: the write is rewritten to the rule, which drops the options of the
-- query, the outer one too
CREATE VIEW public.s47_over_ruled AS
  SELECT id, note FROM public.s47_ruled WHERE id < 100000
  WITH CASCADED CHECK OPTION;

-- a LOCAL option over a view PostgreSQL updates by itself does not enforce that view's predicate, and a read declaration
-- of the view still holds of a read only: `active_users` keeps the online users (migration 0)
CREATE VIEW public.s47_named_active_users AS
  SELECT username, status FROM public.active_users WHERE username <> ''
  WITH LOCAL CHECK OPTION;

-- the control: the same over a CASCADED option, which enforces the predicate of `active_users` on the row it answers with
CREATE VIEW public.s47_named_active_users_cascaded AS
  SELECT username, status FROM public.active_users WHERE username <> ''
  WITH CASCADED CHECK OPTION;

GRANT ALL ON public.s47_local_over_cascaded, public.s47_local_over_local, public.s47_cascaded_over_local,
  public.s47_plain_noted, public.s47_cascaded_over_plain, public.s47_ruled, public.s47_over_ruled,
  public.s47_named_active_users, public.s47_named_active_users_cascaded
  TO anon, authenticated, service_role;
