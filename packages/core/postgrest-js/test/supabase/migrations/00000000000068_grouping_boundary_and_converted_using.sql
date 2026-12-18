-- GROUPING SETS, ROLLUP and CUBE are an opaque boundary: every column of the SELECT is nullable, with no proof and no refusal,
-- whatever its expression. A plain GROUP BY keeps its proofs. The functions read the table of migration 61 (`s61_items`,
-- ids 10160-10162) and make no rows of their own. Object prefix `s68_`.

-- ---- the boundary: a ROLLUP over a NOT NULL column, a single set, and a CASE with no ELSE under a ROLLUP
-- the grand total row has no `account_id`, and a count is never NULL: both are nullable here, and both are declarable
CREATE FUNCTION public.s68_rollup_not_null() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY ROLLUP (i.account_id)
$$;

CREATE FUNCTION public.s68_single_set() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY GROUPING SETS ((i.account_id))
$$;

-- the CASE has no ELSE, so it is NULL for the accounts it does not name: a NULL the query makes, which the boundary does not tell of
CREATE FUNCTION public.s68_case_under_rollup() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.account_id = 1 THEN 1 END AS k, count(*) AS n
  FROM public.s61_items i GROUP BY ROLLUP (i.account_id)
$$;

-- the controls: a plain GROUP BY proves the grouped column and the count, and a CASE with no ELSE over it is NULL
CREATE FUNCTION public.s68_plain_group_by() RETURNS TABLE (account_id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.account_id, count(*) AS n FROM public.s61_items i GROUP BY i.account_id
$$;

CREATE FUNCTION public.s68_plain_case_without_else() RETURNS TABLE (k bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.account_id = 1 THEN 1 END AS k, count(*) AS n
  FROM public.s61_items i GROUP BY i.account_id
$$;

GRANT EXECUTE ON FUNCTION
  public.s68_rollup_not_null(), public.s68_single_set(), public.s68_case_under_rollup(),
  public.s68_plain_group_by(), public.s68_plain_case_without_else()
TO anon, authenticated, service_role;
