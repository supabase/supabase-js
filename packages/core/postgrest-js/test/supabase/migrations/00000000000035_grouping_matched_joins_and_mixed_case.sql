-- The NULLs the query makes, where a later fact took the proof back: a `*` whose column a grouping set leaves out, read by
-- a WHERE on a column the join matched, and a CASE with no ELSE whose branches are of two numeric types. The tables are
-- those of migrations 20 and 28.

-- ---- a grouping subtotal under a matched join
-- `bio` is in every grouping set and a WHERE on it says the author matched; the subtotal rows have no `id` all the same
CREATE FUNCTION public.s35_star_rollup_matched() RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT g.id, g.bio
  FROM (
    SELECT a.*
    FROM public.s28_books b
    LEFT JOIN public.s28_authors a ON a.id = b.author_id
    GROUP BY a.bio, ROLLUP (a.id)
  ) g
  WHERE g.bio IS NOT NULL
$$;

-- the control: `id` is in every grouping set, and the WHERE on it says the author matched; `bio` is the one left out
CREATE FUNCTION public.s35_star_kept_matched() RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT g.id, g.bio
  FROM (
    SELECT a.*
    FROM public.s28_books b
    LEFT JOIN public.s28_authors a ON a.id = b.author_id
    GROUP BY a.id, ROLLUP (a.bio)
  ) g
  WHERE g.id IS NOT NULL
$$;

-- ---- a CASE with no ELSE over a bigint and an integer branch
-- the type of the CASE is bigint: account 2 matches no branch, and the NULL goes through the `+`. The ELSE of `kept`
-- leaves none
CREATE FUNCTION public.s35_case_mixed_types() RETURNS TABLE (v bigint, kept bigint) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN a.id = 1 THEN a.id WHEN a.id = 3 THEN 0 END) + 1,
         (CASE WHEN a.id = 1 THEN a.id WHEN a.id = 3 THEN 0 ELSE 5 END) + 1
  FROM public.s20_accounts a
$$;

GRANT EXECUTE ON FUNCTION
  public.s35_star_rollup_matched(), public.s35_star_kept_matched(), public.s35_case_mixed_types()
TO anon, authenticated, service_role;
