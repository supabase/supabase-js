-- Which NULLs the sets of a grouping make, read as the column reads them: a grouped output is refused where it reads an item
-- some set leaves out (directly, through a conversion that keeps NULL, or through a strict operator), or carries the NULL of
-- a join made below the grouping. A COALESCE or a CASE over grouped columns, and what a predicate or an outer join does to a
-- grouped output, is no more than a NULL that may be made. The functions use the tables of migrations 61 and 62 and make no
-- rows of their own (the ids 10160-10162 and 10170-10172); the `public.bytea` cast function that is called for NULL is the one
-- of migration 59, and `public.s57_tag` the domain of migration 57. Object prefix `s64_`.

-- ---- a USING column of another type than the column it merges is another grouping column
-- `id` is the `numeric` PostgreSQL merges out of `r.id` (a `bigint`) and `v.id`, and `r.id` is the `bigint` of the rollup:
-- the subtotal keeps `id` and `acct` and has no `rid`. Two rows, one NULL
CREATE FUNCTION public.s64_using_mixed_type() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM (VALUES (10170::bigint)) l(lid)
    LEFT JOIN public.s62_items r ON r.id = l.lid
    LEFT JOIN (VALUES (10170::numeric)) v(id) USING (id)
    GROUP BY id, r.account_id, ROLLUP (r.id)
  )
  SELECT rid AS k FROM j WHERE acct IS NOT NULL
$$;

-- ---- a NULL a CASE makes itself stays one when a filter removes the sets
-- the grand total omits `id`; the two rows that stay have a count of 1, and the CASE has no ELSE: two rows, both NULL
CREATE FUNCTION public.s64_case_else_after_filter() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT id, status, count(*) AS n FROM public.s62_items GROUP BY GROUPING SETS ((id, status), ())
  ),
  p AS MATERIALIZED (
    SELECT status, CASE WHEN n > 1 THEN id END AS k FROM g
  )
  SELECT k FROM p WHERE status IS NOT NULL
$$;

-- ---- a filter on a column of the sets, and an outer join over them
-- the filter says the join matched and leaves no grand total: two rows, none NULL
CREATE FUNCTION public.s64_join_over_sets_filter() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT id, account_id, status FROM public.s62_items GROUP BY GROUPING SETS ((id, account_id, status), ())
  )
  SELECT g.id AS k FROM (VALUES (1)) t(x) LEFT JOIN g ON true WHERE g.status IS NOT NULL
$$;

-- the filter on the match leaves the sets that keep `acct` only: two rows, none NULL
CREATE FUNCTION public.s64_named_rollup_set_filter() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY GROUPING SETS ((r.id, r.account_id), ())
  )
  SELECT acct AS k FROM j WHERE rid IS NOT NULL
$$;

-- ---- a typed NULL is converted to a value by a cast function that is called for NULL
-- `tag` is NULL in every row and the cast function turns it into `ONLINE`: three rows, none NULL
CREATE FUNCTION public.s64_coalesce_null_converted() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, NULL::public.bytea AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  g AS MATERIALIZED (
    SELECT status, tag, grouping(status) AS subtotal FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT coalesce(tag, status) AS k FROM g
$$;

CREATE FUNCTION public.s64_case_null_converted() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, NULL::public.bytea AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  g AS MATERIALIZED (
    SELECT status, tag, grouping(status) AS subtotal FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT CASE WHEN subtotal = 1 THEN tag ELSE status END AS k FROM g
$$;

-- ---- an EXCEPT that removes the grand total of the sets
-- the right arm is the grand total, which the join copies: three rows, none NULL
CREATE FUNCTION public.s64_except_removes_total() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT id, count(*) AS n FROM public.s62_items GROUP BY ROLLUP (id)
  ),
  u AS MATERIALIZED (
    SELECT g.id, g.n FROM (VALUES (1)) t(x) LEFT JOIN g ON true
    EXCEPT
    SELECT NULL::bigint, count(*) FROM public.s62_items
  )
  SELECT id AS k FROM u WHERE n IS NOT NULL
$$;

-- ---- a set operation keeps the type it resolved for the next one
-- the NULL meets an array of a domain, and the next arm meets that array: three rows, one NULL
CREATE FUNCTION public.s64_union_three_arms() RETURNS TABLE (k public.s57_tag[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL AS k UNION ALL SELECT '{}'::public.s57_tag[] UNION ALL SELECT '{x}'::public.s57_tag[]
$$;

-- ---- a cast to the unmodified type of the target before a typmod is no other cast
-- both spellings of the cast, in the item and in the output: the item is in both sets, so six rows (each id twice, once per
-- set), no grand total and none NULL
CREATE FUNCTION public.s64_typmod_identity_double() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(id::numeric::numeric(12, 2), 0) AS k, count(*) AS n FROM public.s61_items
  GROUP BY coalesce(id::numeric(12, 2), 0), ROLLUP (coalesce(id::numeric::numeric(12, 2), 0))
$$;

CREATE FUNCTION public.s64_typmod_identity_single() RETURNS TABLE (k numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(id::numeric(12, 2), 0) AS k, count(*) AS n FROM public.s61_items
  GROUP BY coalesce(id::numeric::numeric(12, 2), 0), ROLLUP (coalesce(id::numeric(12, 2), 0))
$$;

-- ---- a HAVING of the grouping SELECT, and a filter on what says which set a row is of
-- the HAVING leaves the rows with an `id`: three rows, none NULL
CREATE FUNCTION public.s64_having_over_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id AS k FROM public.s62_items GROUP BY ROLLUP (id) HAVING id IS NOT NULL
$$;

-- `grouping(id)` is 0 in the rows that have an `id`: three rows, none NULL
CREATE FUNCTION public.s64_filter_on_grouping() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id)
  )
  SELECT id AS k FROM g WHERE sub = 0
$$;

-- ---- what a grouped output reads from a set that leaves it out
-- the control: the item itself, four rows, one NULL
CREATE FUNCTION public.s64_omitted_item() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, count(*) AS n FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id AS k FROM g
$$;

-- a strict operator and a conversion that keeps NULL read it as it is: four rows, one NULL each
CREATE FUNCTION public.s64_omitted_item_operator() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, count(*) AS n FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id + 1 AS k FROM g
$$;

CREATE FUNCTION public.s64_omitted_item_cast() RETURNS TABLE (k numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, count(*) AS n FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id::numeric AS k FROM g
$$;

-- a COALESCE over the items says no more than a NULL that may be made, which is made in the grand total: four rows, one NULL
CREATE FUNCTION public.s64_coalesce_over_omitted() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT id, account_id FROM public.s62_items GROUP BY GROUPING SETS ((id, account_id), ())
  )
  SELECT coalesce(id, account_id) AS k FROM g
$$;

GRANT EXECUTE ON FUNCTION
  public.s64_using_mixed_type(), public.s64_case_else_after_filter(),
  public.s64_join_over_sets_filter(), public.s64_named_rollup_set_filter(),
  public.s64_coalesce_null_converted(), public.s64_case_null_converted(),
  public.s64_except_removes_total(), public.s64_union_three_arms(),
  public.s64_typmod_identity_double(), public.s64_typmod_identity_single(),
  public.s64_having_over_sets(), public.s64_filter_on_grouping(),
  public.s64_omitted_item(), public.s64_omitted_item_operator(), public.s64_omitted_item_cast(),
  public.s64_coalesce_over_omitted()
TO anon, authenticated, service_role;
