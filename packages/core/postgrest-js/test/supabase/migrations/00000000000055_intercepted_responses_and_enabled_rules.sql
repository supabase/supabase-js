-- An intercepted response replaces the row (ids 9950-9999 belong to the tests), and only a rule that fires in a normal
-- session intercepts.
--
-- 1. A DELETE an INSTEAD rule takes answers with the rule's RETURNING list. Whatever the stored row proves (a NOT NULL
--    column, a validated key, a CHECK) is not proved of that row: the rules below return a NULL where the table says NOT
--    NULL, a NULL key where the foreign key says every row has one, and an object where a CHECK says the column holds a
--    string.
-- 2. `pg_rewrite.ev_enabled` says when a rule fires: 'O' (origin, the default) and 'A' (always) in a normal session, 'D'
--    never and 'R' only under `session_replication_role = replica` (`rewriteHandler.c`, `matchLocks`). A disabled rule
--    takes nothing, so the statement is PostgreSQL's own.

-- what the DELETE rules below remove, and answer with
CREATE TABLE public.s55_ledger (
  id bigint PRIMARY KEY
);

-- ---- 1. the response of an interception
CREATE TABLE public.s55_regions (
  id bigint PRIMARY KEY
);

CREATE TABLE public.s55_accounts (
  id bigint PRIMARY KEY,
  region_id bigint NOT NULL REFERENCES public.s55_regions (id)
);

-- the table the foreign key is on, with a rule that returns no key
CREATE TABLE public.s55_orders (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES public.s55_accounts (id)
);

CREATE RULE s55_orders_delete AS ON DELETE TO public.s55_orders DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, NULL::bigint AS account_id;

-- the control: the same table with no rule, whose DELETE answers with the rows it removed
CREATE TABLE public.s55_plain_orders (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES public.s55_accounts (id)
);

-- the rule on a table whose column a CHECK constrains (the CHECK is told to the generator by the tests: the test database
-- has no JSON Schema extension)
CREATE TABLE public.s55_jsoned (
  id bigint PRIMARY KEY,
  data jsonb
);

CREATE RULE s55_jsoned_delete AS ON DELETE TO public.s55_jsoned DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, '{"deleted":true}'::jsonb AS data;

CREATE VIEW public.s55_over_jsoned AS
  SELECT id, data FROM public.s55_jsoned;

CREATE TABLE public.s55_jsoned_plain (
  id bigint PRIMARY KEY,
  data jsonb
);

-- ---- 2. a rule that does not fire
-- the DELETE rules of the archives return no note, and the archives say it is NOT NULL: 'O' is the default, which fires
CREATE TABLE public.s55_archive_origin (
  id bigint PRIMARY KEY,
  note text NOT NULL
);
CREATE TABLE public.s55_archive_always (LIKE public.s55_archive_origin INCLUDING ALL);
CREATE TABLE public.s55_archive_disabled (LIKE public.s55_archive_origin INCLUDING ALL);
CREATE TABLE public.s55_archive_replica (LIKE public.s55_archive_origin INCLUDING ALL);

CREATE RULE s55_archive_origin_delete AS ON DELETE TO public.s55_archive_origin DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, NULL::text AS note;
CREATE RULE s55_archive_always_delete AS ON DELETE TO public.s55_archive_always DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, NULL::text AS note;
CREATE RULE s55_archive_disabled_delete AS ON DELETE TO public.s55_archive_disabled DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, NULL::text AS note;
CREATE RULE s55_archive_replica_delete AS ON DELETE TO public.s55_archive_replica DO INSTEAD
  DELETE FROM public.s55_ledger AS l WHERE l.id = OLD.id
  RETURNING l.id, NULL::text AS note;

ALTER TABLE public.s55_archive_always ENABLE ALWAYS RULE s55_archive_always_delete;
ALTER TABLE public.s55_archive_disabled DISABLE RULE s55_archive_disabled_delete;
ALTER TABLE public.s55_archive_replica ENABLE REPLICA RULE s55_archive_replica_delete;

-- the rule is below the view
CREATE VIEW public.s55_over_archive_origin AS
  SELECT id, note FROM public.s55_archive_origin;
CREATE VIEW public.s55_over_archive_disabled AS
  SELECT id, note FROM public.s55_archive_disabled;
CREATE VIEW public.s55_over_archive_replica AS
  SELECT id, note FROM public.s55_archive_replica;

-- the INSERT and UPDATE rules of a table below a view drop the check options of the query (the one of the view above
-- too); one that does not fire drops nothing. A rule on a view cannot be disabled, so the rules are on tables
CREATE TABLE public.s55_sink (
  id bigint PRIMARY KEY,
  note text
);
CREATE TABLE public.s55_stored_enabled (
  id bigint PRIMARY KEY,
  note text
);
CREATE TABLE public.s55_stored_disabled (LIKE public.s55_stored_enabled INCLUDING ALL);

CREATE RULE s55_stored_enabled_insert AS ON INSERT TO public.s55_stored_enabled DO INSTEAD
  INSERT INTO public.s55_sink (id, note) VALUES (NEW.id, NEW.note) RETURNING id, note;
CREATE RULE s55_stored_enabled_update AS ON UPDATE TO public.s55_stored_enabled DO INSTEAD
  UPDATE public.s55_sink SET id = NEW.id, note = NEW.note WHERE id = OLD.id RETURNING id, note;
CREATE RULE s55_stored_disabled_insert AS ON INSERT TO public.s55_stored_disabled DO INSTEAD
  INSERT INTO public.s55_sink (id, note) VALUES (NEW.id, NEW.note) RETURNING id, note;
CREATE RULE s55_stored_disabled_update AS ON UPDATE TO public.s55_stored_disabled DO INSTEAD
  UPDATE public.s55_sink SET id = NEW.id, note = NEW.note WHERE id = OLD.id RETURNING id, note;
ALTER TABLE public.s55_stored_disabled DISABLE RULE s55_stored_disabled_insert;
ALTER TABLE public.s55_stored_disabled ENABLE REPLICA RULE s55_stored_disabled_update;

-- the option is on a view over the table
CREATE VIEW public.s55_checked_over_enabled_rules AS
  SELECT id, note FROM public.s55_stored_enabled WHERE note IS NOT NULL WITH CASCADED CHECK OPTION;
CREATE VIEW public.s55_checked_over_disabled_rules AS
  SELECT id, note FROM public.s55_stored_disabled WHERE note IS NOT NULL WITH CASCADED CHECK OPTION;

-- the rows a rule takes stay: a DELETE of one answers with the rule's RETURNING list, and removes what the rule removes
-- from `s55_ledger`, where the tests put the row (9950 to 9999 are the ids of this migration)
INSERT INTO public.s55_regions (id) VALUES (9950);
INSERT INTO public.s55_accounts (id, region_id) VALUES (9950, 9950);
INSERT INTO public.s55_orders (id, account_id) VALUES (9950, 9950);
INSERT INTO public.s55_archive_origin (id, note) VALUES (9950, 'kept');
INSERT INTO public.s55_archive_always (id, note) VALUES (9950, 'kept');

GRANT ALL ON public.s55_ledger, public.s55_regions, public.s55_accounts, public.s55_orders, public.s55_plain_orders,
  public.s55_jsoned, public.s55_over_jsoned, public.s55_jsoned_plain, public.s55_archive_origin,
  public.s55_archive_always, public.s55_archive_disabled, public.s55_archive_replica, public.s55_over_archive_origin,
  public.s55_over_archive_disabled, public.s55_over_archive_replica, public.s55_sink, public.s55_stored_enabled,
  public.s55_stored_disabled, public.s55_checked_over_enabled_rules, public.s55_checked_over_disabled_rules
  TO anon, authenticated, service_role;
