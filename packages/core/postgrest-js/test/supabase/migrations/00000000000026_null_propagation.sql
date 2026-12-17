-- NULLs the query makes itself, and the ways the tracer could lose track of them: a grouping set that leaves out a
-- column grouped by its alias, a strict operator applied twice or under NOT, a STRICT function whose body returns NULL for a
-- non-null argument, a LEFT JOIN a WHERE has matched.

-- the grand-total row of the rollup has no `marker` and no `flagged`: both are grouped by their output alias
CREATE FUNCTION public.s26_marker_rows()
RETURNS TABLE (marker integer, n bigint)
LANGUAGE sql STABLE AS $$
  SELECT 1 AS marker, count(*) AS n FROM public.s20_accounts GROUP BY ROLLUP (marker);
$$;

CREATE FUNCTION public.s26_flag_rows()
RETURNS TABLE (flagged boolean, n bigint)
LANGUAGE sql STABLE AS $$
  SELECT (secret IS DISTINCT FROM 'alpha') AS flagged, count(*) AS n
  FROM public.s20_accounts
  GROUP BY ROLLUP (flagged);
$$;

-- `a.id` and `id` are one column, which every grouping set keeps
CREATE FUNCTION public.s26_identity_rows()
RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE AS $$
  SELECT a.id, count(*) AS n FROM public.s20_accounts a GROUP BY GROUPING SETS ((a.id, a.name), (id));
$$;

-- `label` and `lacks_first` are NULL for the account without a note, `safe_label` never
CREATE VIEW public.s26_account_labels AS
  SELECT a.id,
         n.body || '!' || '?' AS label,
         NOT (n.body = 'first') AS lacks_first,
         coalesce(n.body, 'none') || '!' || '?' AS safe_label
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id;

-- the same, as the rows of a function: the declarations of its fields shape the types a call returns
CREATE FUNCTION public.s26_label_rows()
RETURNS TABLE (id bigint, label text, lacks_first boolean)
LANGUAGE sql STABLE AS $$
  SELECT a.id, n.body || '!' || '?', NOT (n.body <> 'first')
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id;
$$;

-- the WHERE keeps the rows where the note matched: `body` and `shout` are never NULL, `other` (a second, unfiltered
-- outer join) is NULL for the account without a note
CREATE FUNCTION public.s26_noted_rows()
RETURNS TABLE (body text, shout text, other text)
LANGUAGE sql STABLE AS $$
  SELECT n.body, n.body || '!', m.body
  FROM public.s20_accounts a
  LEFT JOIN public.s20_notes n ON n.account_id = a.id
  LEFT JOIN public.s20_notes m ON m.account_id = a.id + 1
  WHERE n.id IS NOT NULL;
$$;

-- NULL for a non-null argument: the STRICT only adds the NULL of a NULL argument. `s26_plain_label` has no other.
CREATE FUNCTION public.s26_checked_label(n integer)
RETURNS text LANGUAGE sql STRICT IMMUTABLE AS $$
  SELECT CASE WHEN n < 0 THEN NULL ELSE 'ok' END;
$$;

CREATE FUNCTION public.s26_plain_label(n integer)
RETURNS text LANGUAGE sql STRICT IMMUTABLE AS $$
  SELECT 'n' || n::text;
$$;

GRANT ALL ON public.s26_account_labels TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s26_marker_rows(), public.s26_flag_rows(), public.s26_identity_rows(), public.s26_label_rows(),
  public.s26_noted_rows(),
  public.s26_checked_label(integer), public.s26_plain_label(integer)
TO anon, authenticated, service_role;
