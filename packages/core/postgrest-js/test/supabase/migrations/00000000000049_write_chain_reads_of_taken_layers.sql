-- What a write through a view bypasses is decided by the layers it is rewritten through (migration 47), and by two things
-- about each of them: whether the write leaves the layer, and whether the layer has a predicate to bypass.
--
-- A layer a rule or an INSTEAD OF trigger takes answers with whatever the rule or the trigger returns, so nothing its
-- definition reads constrains the row: not the view it selects from, and not the view that view selects from, whatever
-- shape the definition has (a subquery in FROM, a join, a WITH, a UNION). The views of migrations 43 and 47 are the ones
-- under it: `s43_noted` keeps the rows with a `note`, `s47_plain_noted` selects the positive ids of it, and neither has a
-- CHECK OPTION.
--
-- A layer PostgreSQL updates by itself has one row filter, its WHERE (`view_query_is_auto_updatable`: no join, no
-- aggregate, no DISTINCT, one FROM item), so a layer without a WHERE has no predicate a write can bypass.

-- an INSTEAD rule takes the INSERT and answers with what it stored. UPDATE and DELETE are taken too and do nothing: that is
-- what makes the columns count as updatable (`pg_column_is_updatable` asks for every event)
CREATE VIEW public.s49_ruled_subquery AS
  SELECT s.id, s.note FROM (SELECT id, note FROM public.s43_noted) s;

CREATE VIEW public.s49_ruled_nested AS
  SELECT s.id, s.note FROM (SELECT id, note FROM public.s47_plain_noted) s;

CREATE VIEW public.s49_ruled_join AS
  SELECT n.id, n.note FROM public.s43_noted n JOIN public.s43_notes m ON m.id = n.id;

CREATE VIEW public.s49_ruled_cte AS
  WITH c AS (SELECT id, note FROM public.s43_noted) SELECT id, note FROM c;

CREATE VIEW public.s49_ruled_union AS
  SELECT id, note FROM public.s43_noted UNION ALL SELECT id, note FROM public.s43_noted;

DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['s49_ruled_subquery', 's49_ruled_nested', 's49_ruled_join', 's49_ruled_cte', 's49_ruled_union']
  LOOP
    EXECUTE format(
      'CREATE RULE %1$I AS ON INSERT TO public.%2$I DO INSTEAD INSERT INTO public.s43_notes (id, note) VALUES (NEW.id, NEW.note) RETURNING id, note',
      name || '_insert', name);
    EXECUTE format('CREATE RULE %1$I AS ON UPDATE TO public.%2$I DO INSTEAD NOTHING', name || '_update', name);
    EXECUTE format('CREATE RULE %1$I AS ON DELETE TO public.%2$I DO INSTEAD NOTHING', name || '_delete', name);
  END LOOP;
END
$$;

-- a CASCADED option over such a view: the rule takes the write and PostgreSQL drops every option of the query
CREATE VIEW public.s49_cascaded_over_ruled_subquery AS
  SELECT id, note FROM public.s49_ruled_subquery WHERE id < 100000
  WITH CASCADED CHECK OPTION;

CREATE VIEW public.s49_cascaded_over_ruled_join AS
  SELECT id, note FROM public.s49_ruled_join WHERE id < 100000
  WITH CASCADED CHECK OPTION;

-- the same definition under an INSTEAD OF trigger, which returns `NEW`: the options above it check the row it returns
CREATE VIEW public.s49_triggered_subquery AS
  SELECT s.id, s.note FROM (SELECT id, note FROM public.s43_noted) s;

CREATE FUNCTION public.s49_store_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s43_notes (id, note) VALUES (new.id, new.note);
  ELSE
    UPDATE public.s43_notes SET note = new.note WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s49_triggered_subquery_insert INSTEAD OF INSERT ON public.s49_triggered_subquery
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();
CREATE TRIGGER s49_triggered_subquery_update INSTEAD OF UPDATE ON public.s49_triggered_subquery
  FOR EACH ROW EXECUTE FUNCTION public.s49_store_note();

CREATE VIEW public.s49_cascaded_over_triggered_subquery AS
  SELECT id, note FROM public.s49_triggered_subquery WHERE id < 100000
  WITH CASCADED CHECK OPTION;

-- a layer with no WHERE has no predicate to bypass: `s49_user_columns` selects two columns of `users`, and the LOCAL option
-- of the view over it enforces the only predicate of the chain
CREATE VIEW public.s49_user_columns AS
  SELECT username, status FROM public.users;

CREATE VIEW public.s49_checked_online_users AS
  SELECT username, status FROM public.s49_user_columns
  WHERE status = 'ONLINE'::public.user_status
  WITH LOCAL CHECK OPTION;

-- under a CASCADED option the layer is enforced whatever it holds
CREATE VIEW public.s49_cascaded_named_users AS
  SELECT username, status FROM public.s49_user_columns WHERE username <> ''
  WITH CASCADED CHECK OPTION;

-- the controls: a layer without a WHERE over one that has it (`active_users` keeps the online users, migration 0). The
-- predicate is still below the LOCAL option, which does not enforce it, and the CASCADED one does
CREATE VIEW public.s49_online_columns AS
  SELECT username, status FROM public.active_users;

CREATE VIEW public.s49_local_over_online_columns AS
  SELECT username, status FROM public.s49_online_columns WHERE username <> ''
  WITH LOCAL CHECK OPTION;

CREATE VIEW public.s49_cascaded_over_online_columns AS
  SELECT username, status FROM public.s49_online_columns WHERE username <> ''
  WITH CASCADED CHECK OPTION;

GRANT ALL ON public.s49_ruled_subquery, public.s49_ruled_nested, public.s49_ruled_join, public.s49_ruled_cte,
  public.s49_ruled_union, public.s49_cascaded_over_ruled_subquery, public.s49_cascaded_over_ruled_join,
  public.s49_triggered_subquery, public.s49_cascaded_over_triggered_subquery, public.s49_user_columns,
  public.s49_checked_online_users, public.s49_cascaded_named_users, public.s49_online_columns,
  public.s49_local_over_online_columns, public.s49_cascaded_over_online_columns
  TO anon, authenticated, service_role;
