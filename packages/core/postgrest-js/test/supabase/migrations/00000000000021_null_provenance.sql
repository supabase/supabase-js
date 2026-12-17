-- NULLs the query makes itself, and how far they travel: the rows of a function, a scalar function, a strict operator
-- over the NULL-extended side of an outer join, and the columns grouping sets leave out.

-- one column of each kind: a NULL constant and the NULL-extended side of an outer join (the query's), a stored column
-- that can be NULL (the data's) and a NOT NULL one
CREATE FUNCTION public.s21_account_rows()
RETURNS TABLE (id bigint, constant_null text, joined_body text, secret text)
LANGUAGE sql STABLE AS $$
  SELECT a.id, NULL::text, n.body, a.secret
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id;
$$;

-- a scalar whose only NULL is the one of a call that finds no row
CREATE FUNCTION public.s21_first_account_name()
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT name FROM public.s20_accounts ORDER BY id LIMIT 1;
$$;

-- `label` is NULL for an account without a note, whatever the data holds: `||` returns NULL for a NULL operand.
-- `secret_label` is NULL when the stored `secret` is, `safe_label` never.
CREATE VIEW public.s21_account_labels AS
  SELECT a.id, n.body || '!' AS label, a.secret || '!' AS secret_label, coalesce(n.body, 'none') || '!' AS safe_label
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id;

-- `id` and `secret` are in every grouping set, `name` is left out by the rollup's grand-total row
CREATE VIEW public.s21_account_rollup AS
  SELECT id, secret, name, count(*) AS n
  FROM public.s20_accounts
  GROUP BY id, secret, ROLLUP (name);

GRANT ALL ON public.s21_account_labels, public.s21_account_rollup TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s21_account_rows(), public.s21_first_account_name() TO anon, authenticated, service_role;
