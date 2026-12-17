-- Views whose computed columns are written by an INSTEAD OF trigger, and views whose query makes a column NULL.
-- A view over one table is automatically updatable, but a computed column of it is not: only a trigger that takes the
-- statement can write it.
CREATE TABLE public.s20_accounts (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  secret text,
  visible boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE public.s20_notes (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES public.s20_accounts (id),
  body text NOT NULL
);

INSERT INTO public.s20_accounts (id, name, secret, visible, metadata) VALUES
  (1, 'acme', 'alpha', true, '{"tier": "pro"}'),
  (2, 'globex', 'beta', false, '{}');
INSERT INTO public.s20_notes (id, account_id, body) VALUES (1, 1, 'first');

-- `secret` is the stored value for a visible account and NULL for the others, whatever the data: the query says so
CREATE VIEW public.s20_visible_accounts AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret
  FROM public.s20_accounts t;

-- the same, with a trigger for UPDATE only: an insert has the columns the view passes through
CREATE VIEW public.s20_update_only_accounts AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret
  FROM public.s20_accounts t;

-- the same, with no trigger: `secret` is no column a statement can write
CREATE VIEW public.s20_untriggered_accounts AS
  SELECT t.id, t.name, CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS secret
  FROM public.s20_accounts t;

CREATE FUNCTION public.s20_write_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    INSERT INTO public.s20_accounts (id, name, secret) VALUES (new.id, new.name, new.secret);
  ELSE
    UPDATE public.s20_accounts SET name = new.name, secret = new.secret WHERE id = old.id;
  END IF;
  RETURN new;
END;
$$;

CREATE TRIGGER s20_visible_accounts_insert INSTEAD OF INSERT ON public.s20_visible_accounts
  FOR EACH ROW EXECUTE FUNCTION public.s20_write_account();
CREATE TRIGGER s20_visible_accounts_update INSTEAD OF UPDATE ON public.s20_visible_accounts
  FOR EACH ROW EXECUTE FUNCTION public.s20_write_account();
CREATE TRIGGER s20_update_only_accounts_update INSTEAD OF UPDATE ON public.s20_update_only_accounts
  FOR EACH ROW EXECUTE FUNCTION public.s20_write_account();

-- one column of each kind of NULL: the ones the query makes (ELSE NULL, no ELSE, a NULL constant), and the ones the
-- data makes (a nullable stored column, a member of a jsonb value, a branch that is one next to a non-null ELSE)
CREATE VIEW public.s20_column_nulls AS
  SELECT
    t.id,
    CASE WHEN t.visible THEN t.secret ELSE NULL::text END AS else_null,
    CASE WHEN t.visible THEN t.name END AS no_else,
    NULL::text AS constant_null,
    t.secret AS stored_null,
    t.metadata ->> 'tier' AS tier,
    CASE WHEN t.visible THEN t.secret ELSE 'hidden' END AS non_null_else
  FROM public.s20_accounts t;

-- `body` is NOT NULL in its table: the NULL is the join's, when an account has no note
CREATE VIEW public.s20_accounts_notes AS
  SELECT a.id, n.body
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id;

GRANT ALL ON public.s20_accounts, public.s20_notes, public.s20_visible_accounts, public.s20_update_only_accounts,
  public.s20_untriggered_accounts, public.s20_column_nulls, public.s20_accounts_notes
  TO anon, authenticated, service_role;
