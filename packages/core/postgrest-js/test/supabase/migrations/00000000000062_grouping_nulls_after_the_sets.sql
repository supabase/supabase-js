-- Which NULLs a grouping makes, and which one an outer join, a CASE or a conversion makes of the rows after it, as PostgreSQL
-- does it: a NULL an outer join makes after the sets that a COALESCE has a value for, a filter on a column the sets omit, a
-- CASE and a COALESCE over arguments a cast function converts, a CASE-made key that every set keeps, and a named
-- projection of a matched LEFT JOIN over a grouping that keeps some of its columns.
-- The rows of this migration are the ids 10170-10179: 10170-10172 (s62_items).
-- `s62_items.note` is nullable and has a value in every row. The implicit cast of `public.bytea` to `user_status` is the one
-- of migration 59 (`s59_status_of_bytea`), a function that is called for NULL and maps it to a value.

CREATE TABLE public.s62_items (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  status public.user_status,
  name text,
  note text
);
INSERT INTO public.s62_items (id, account_id, status, name, note) VALUES
  (10170, 1, 'ONLINE', 'a', 'p'), (10171, 1, NULL, NULL, 'q'), (10172, 2, 'OFFLINE', 'c', 'r');

-- ---- a NULL an outer join makes after the sets is no NULL of a set
-- the grand total has no `id` and `n` is 3 there, so the CASE is NULL in it, and the join gives it `0` in exactly that row:
-- four rows, none NULL
CREATE FUNCTION public.s62_join_after_sets_value() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT coalesce(CASE WHEN n > 1 THEN id ELSE account_id END, d.v) AS k
  FROM g LEFT JOIN (VALUES (0::bigint)) d(v) ON g.id IS NULL
$$;

-- the control: a NULL fallback leaves the grand total NULL
CREATE FUNCTION public.s62_join_after_sets_null() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT coalesce(CASE WHEN n > 1 THEN id ELSE account_id END, NULL::bigint) AS k
  FROM g LEFT JOIN (VALUES (0::bigint)) d(v) ON g.id IS NULL
$$;

-- ---- a filter that proves a column of the sets non-NULL leaves no set that omits it
-- the status is omitted from the grand total alone, which the filter removes: two rows, none NULL
CREATE FUNCTION public.s62_where_status_case() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT CASE WHEN n > 1 THEN id ELSE account_id END AS k FROM g WHERE status IS NOT NULL
$$;

CREATE FUNCTION public.s62_where_status_coalesce() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT coalesce(id, account_id) AS k FROM g WHERE status IS NOT NULL
$$;

-- the control: the grand total has no status, and `IS NULL` keeps it: two rows, one NULL
CREATE FUNCTION public.s62_where_status_null() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT CASE WHEN n > 1 THEN id ELSE account_id END AS k FROM g WHERE status IS NULL
$$;

-- the control: no filter, four rows, one NULL
CREATE FUNCTION public.s62_where_none() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, s.status, count(*) AS n FROM public.s62_items s
    GROUP BY GROUPING SETS ((s.id, s.account_id, s.status), ())
  )
  SELECT CASE WHEN n > 1 THEN id ELSE account_id END AS k FROM g
$$;

-- ---- a CASE and a COALESCE import the NULL of a set only across a conversion that keeps NULL
-- `tag` is a `public.bytea` and the cast function returns `ONLINE` for NULL: the grand total omits both, and has `ONLINE`
-- from the argument that converts. Three rows, none NULL
CREATE FUNCTION public.s62_case_converted_arm() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, 'a'::public.bytea AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  h AS MATERIALIZED (
    SELECT status, tag, grouping(status) AS subtotal FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT CASE WHEN subtotal = 1 THEN tag ELSE status END AS k FROM h
$$;

CREATE FUNCTION public.s62_coalesce_converted_arm() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, 'a'::public.bytea AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  h AS MATERIALIZED (
    SELECT status, tag FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT coalesce(tag, status) AS k FROM h
$$;

-- the control: both arguments are of one type, nothing converts, and the grand total is NULL
CREATE FUNCTION public.s62_case_same_type_arm() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, 'ONLINE'::public.user_status AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  h AS MATERIALIZED (
    SELECT status, tag, grouping(status) AS subtotal FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT CASE WHEN subtotal = 1 THEN tag ELSE status END AS k FROM h
$$;

CREATE FUNCTION public.s62_coalesce_same_type_arm() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH src AS MATERIALIZED (
    SELECT s.status, 'ONLINE'::public.user_status AS tag FROM public.s62_items s WHERE s.status IS NOT NULL
  ),
  h AS MATERIALIZED (
    SELECT status, tag FROM src GROUP BY GROUPING SETS ((status, tag), ())
  )
  SELECT coalesce(tag, status) AS k FROM h
$$;

-- ---- a NULL a CASE made below the grouping stays one in a key every set keeps
-- `a` is NULL in the two rows with a status and has no `c` in its subtotals: five rows, one NULL (the subtotal of the NULL
-- group)
CREATE FUNCTION public.s62_case_key_kept() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a, s.id::text AS c FROM public.s62_items s
  ),
  g AS MATERIALIZED (SELECT a, c FROM labels GROUP BY a, ROLLUP (c))
  SELECT coalesce(a, c) AS k FROM g
$$;

-- the same through a `*`
CREATE FUNCTION public.s62_case_key_kept_star() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a, s.id::text AS c FROM public.s62_items s
  ),
  g AS MATERIALIZED (SELECT * FROM labels GROUP BY a, ROLLUP (c))
  SELECT coalesce(a, c) AS k FROM g
$$;

-- the control: the key is a stored column, the NULL of the data and no NULL of the query (the rows have a note each): six
-- rows, none NULL
CREATE FUNCTION public.s62_case_key_stored() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH kept AS MATERIALIZED (SELECT s.note AS d, s.id::text AS c FROM public.s62_items s),
  g AS MATERIALIZED (SELECT d, c FROM kept GROUP BY d, ROLLUP (c))
  SELECT coalesce(d, c) AS k FROM g
$$;

-- the control: a value in every row next to the NULL group
CREATE FUNCTION public.s62_case_key_fallback() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH labels AS MATERIALIZED (
    SELECT CASE WHEN s.status IS NULL THEN 'none'::text END AS a, s.id::text AS c FROM public.s62_items s
  ),
  g AS MATERIALIZED (SELECT a, c FROM labels GROUP BY a, ROLLUP (c))
  SELECT coalesce(a, 'x'::text) AS k FROM g
$$;

-- ---- a named projection recovers the columns a set keeps where the filter says the join matched
-- every set keeps both columns of `r`, and the rollup is of `l.id`: the row of `l` without a status matches nothing (the
-- condition needs one), and the filter leaves the others: four rows, none NULL
CREATE FUNCTION public.s62_named_keys_kept() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY r.id, r.account_id, ROLLUP (l.id)
  )
  SELECT acct AS k FROM j WHERE rid IS NOT NULL
$$;

-- the column that is rolled up proves the match for the one the sets keep, as the star does: two rows, none NULL
CREATE FUNCTION public.s62_named_rollup_kept() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY r.account_id, ROLLUP (r.id)
  )
  SELECT acct AS k FROM j WHERE rid IS NOT NULL
$$;

-- the control: no filter says the join matched, and the row of `l` that matched nothing has no `r`: six rows, two NULL
CREATE FUNCTION public.s62_named_keys_unmatched() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY r.id, r.account_id, ROLLUP (l.id)
  )
  SELECT acct AS k FROM j
$$;

-- the control: the match gives no value to the column a set leaves out: its subtotals have no `id`, four rows, two NULL
CREATE FUNCTION public.s62_named_rollup_omitted() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id AS acct
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY r.account_id, ROLLUP (r.id)
  )
  SELECT rid AS k FROM j WHERE acct IS NOT NULL
$$;

GRANT SELECT ON public.s62_items TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s62_join_after_sets_value(), public.s62_join_after_sets_null(),
  public.s62_where_status_case(), public.s62_where_status_coalesce(), public.s62_where_status_null(),
  public.s62_where_none(),
  public.s62_case_converted_arm(), public.s62_coalesce_converted_arm(),
  public.s62_case_same_type_arm(), public.s62_coalesce_same_type_arm(),
  public.s62_case_key_kept(), public.s62_case_key_kept_star(), public.s62_case_key_stored(),
  public.s62_case_key_fallback(),
  public.s62_named_keys_kept(), public.s62_named_rollup_kept(),
  public.s62_named_keys_unmatched(), public.s62_named_rollup_omitted()
TO anon, authenticated, service_role;
