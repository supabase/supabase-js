-- What a grouping makes a NULL of, and what the conversions of a result keep, under the conservative rules: two grouping items
-- are one only when their trees are equal (a cast is compared as it is written, and no cast is dropped), a grouping NULL
-- refuses a declaration only on a path no filter, join, HAVING, LIMIT, DISTINCT, set operation or aggregate is on, and a
-- conversion keeps a NULL where PostgreSQL does. The functions use the tables of migrations 52, 57, 59 and 62 and make no rows
-- of their own (the ids 10170-10172); `public.s52_tag` and `public.s57_tag` are the domains of migrations 52 and 57, and the
-- `public.bytea` cast function that is called for NULL is the one of migration 59. Object prefix `s66_`.

-- ---- an untyped arm of a UNION makes the column its base type, and `x::public.s52_tag` is another expression than `x`
-- the item `x::public.s52_tag IS NOT NULL` is not the item `x IS NOT NULL`, and the subtotal omits the second: two rows, one NULL
CREATE FUNCTION public.s66_union_literal_domain() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (SELECT 'a'::public.s52_tag UNION ALL SELECT 'b')
  SELECT x IS NOT NULL AS present, count(*) AS n FROM s
  GROUP BY (x::public.s52_tag IS NOT NULL), ROLLUP (x IS NOT NULL)
$$;

-- the control: both sets keep the item, as the trees are equal: two rows, none NULL
CREATE FUNCTION public.s66_union_literal_domain_same_tree() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s(x) AS MATERIALIZED (SELECT 'a'::public.s52_tag UNION ALL SELECT 'b')
  SELECT x IS NOT NULL AS present, count(*) AS n FROM s
  GROUP BY (x IS NOT NULL), ROLLUP (x IS NOT NULL)
$$;

-- ---- an integer cast to the unmodified `bit` and then to `bit(8)` is no cast of the integer to `bit(8)`
-- the subtotal omits `id::bit(8) IS NOT NULL`: two rows, one NULL
CREATE FUNCTION public.s66_int_to_bit_typmod() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id::bit(8) IS NOT NULL AS present, count(*) AS n FROM public.s62_items
  GROUP BY (id::pg_catalog."bit"::bit(8) IS NOT NULL), ROLLUP (id::bit(8) IS NOT NULL)
$$;

-- the control: the same tree twice: two rows, none NULL
CREATE FUNCTION public.s66_int_to_bit_same_tree() RETURNS TABLE (present boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id::bit(8) IS NOT NULL AS present, count(*) AS n FROM public.s62_items
  GROUP BY (id::bit(8) IS NOT NULL), ROLLUP (id::bit(8) IS NOT NULL)
$$;

-- ---- a USING column that is the unchanged column of one side
-- the common type is `bigint`, the right operand is converted and the left `bigint` column is the merged one: `id` is `a.id`,
-- and both sets keep it: six rows, none NULL (the tracer takes a merged column for another expression than either side's
-- column, so it proves nothing, and refuses nothing)
CREATE FUNCTION public.s66_using_unchanged_side() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id AS k FROM public.s62_items a LEFT JOIN (VALUES (10170::integer)) b(id) USING (id)
  GROUP BY a.id, ROLLUP (id)
$$;

-- a USING column that is a conversion of a column, and a filter on it (no grouping): the predicate proves the merged column:
-- one row
CREATE FUNCTION public.s66_using_converted_filter() RETURNS TABLE (k numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id AS k FROM (VALUES (NULL::bigint), (1::bigint)) a(id)
  LEFT JOIN (VALUES (1::numeric)) b(id) USING (id)
  WHERE id IS NOT NULL
$$;

-- ---- a grouping NULL that a filter, a join or a HAVING above the grouping removes
-- an enclosing HAVING leaves the sets that have an `id`: three rows, none NULL
CREATE FUNCTION public.s66_having_above_grouping() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id AS k FROM g GROUP BY id, sub HAVING sub = 0
$$;

-- the ON of an outer join reads the grouping, and the filter keeps the rows that matched: three rows, none NULL
CREATE FUNCTION public.s66_outer_join_on_grouping() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT g.id AS k FROM g LEFT JOIN (VALUES (0)) d(flag) ON d.flag = g.sub WHERE d.flag IS NOT NULL
$$;

-- an inner join USING the `sub` of the grouping: three rows, none NULL
CREATE FUNCTION public.s66_using_join_on_grouping() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT g.id AS k FROM g JOIN (VALUES (0)) d(sub) USING (sub)
$$;

-- a join NULL below the grouping, read through an operator, and a filter that removes the groups the join did not match:
-- the groups that stay have an account: four rows (two matched ids, in the set that keeps `l.id` and in the one that omits
-- it), none NULL
CREATE FUNCTION public.s66_join_null_in_operator() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.id AS rid, r.account_id + 1 AS k
    FROM public.s62_items l LEFT JOIN public.s62_items r ON r.id = l.id AND l.status IS NOT NULL
    GROUP BY r.id, r.account_id, ROLLUP (l.id)
  )
  SELECT k FROM j WHERE rid IS NOT NULL
$$;

-- a projection over two origins of the grouping, and the filter on the second: twelve rows, none NULL
CREATE FUNCTION public.s66_projection_two_origins() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub, count(*) AS n FROM public.s62_items GROUP BY ROLLUP (id)),
  p AS MATERIALIZED (SELECT a.n + b.id AS k, b.sub FROM g a CROSS JOIN g b)
  SELECT k FROM p WHERE sub = 0
$$;

-- a lateral projection of a column of the grouping, and the filter on it: three rows, none NULL
CREATE FUNCTION public.s66_lateral_projection() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT p.k FROM g CROSS JOIN LATERAL (SELECT g.id AS k) p WHERE g.sub = 0
$$;

-- a filter that reads nothing of the grouping leaves the grand total: four rows, one NULL (an accepted limit: a filter above
-- the grouping withholds the refusal)
CREATE FUNCTION public.s66_exists_filter_over_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id FROM public.s62_items GROUP BY ROLLUP (id))
  SELECT id AS k FROM g WHERE EXISTS (SELECT 1 FROM (VALUES (1)) v(id) WHERE id = 1)
$$;

-- a set operation above the grouping, and a filter that removes the grand total: four rows, none NULL
CREATE FUNCTION public.s66_union_arm_over_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (SELECT id, grouping(id) AS sub FROM public.s62_items GROUP BY ROLLUP (id)),
  u AS MATERIALIZED (SELECT id, sub FROM g UNION ALL SELECT 0::bigint, 0)
  SELECT id AS k FROM u WHERE sub = 0
$$;

-- the control of the path with no filter: the grouping SELECT is the body, and an ORDER BY does not remove a row: four rows,
-- one NULL
CREATE FUNCTION public.s66_order_by_over_sets() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id AS k FROM public.s62_items GROUP BY ROLLUP (id) ORDER BY 1
$$;

-- ---- the type of a set operation column is resolved once
-- `text` and `varchar` are `text`, and the NULL of the first arm is the NULL of the next: three rows, one NULL
CREATE FUNCTION public.s66_textual_three_arms() RETURNS TABLE (k text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::text AS k UNION ALL SELECT 'a'::varchar UNION ALL SELECT 'b'::text
$$;

-- ---- a conversion of the elements of an array keeps a NULL array NULL
-- both arguments are NULL arrays, and the elements of the second are converted to `text`: one row, NULL
CREATE FUNCTION public.s66_coalesce_array_elements() RETURNS TABLE (k text[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(NULL::text[], NULL::public.s57_tag[]) AS k
$$;

-- ---- VALUES rows and a routine output that a cast function converts for NULL
-- the cast function of migration 59 maps the first NULL to `ONLINE`: two rows, none NULL
CREATE FUNCTION public.s66_values_converted_null() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.k FROM (VALUES (NULL::public.bytea), ('OFFLINE'::public.user_status)) v(k)
$$;

-- the declared output type converts every result, the NULL of the subtotal included, through the same function: two rows,
-- none NULL
CREATE FUNCTION public.s66_output_converted_null() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT 'a'::public.bytea AS tag)
  SELECT tag AS k FROM s GROUP BY ROLLUP (tag)
$$;

GRANT EXECUTE ON FUNCTION
  public.s66_union_literal_domain(), public.s66_union_literal_domain_same_tree(),
  public.s66_int_to_bit_typmod(), public.s66_int_to_bit_same_tree(),
  public.s66_using_unchanged_side(), public.s66_using_converted_filter(),
  public.s66_having_above_grouping(), public.s66_outer_join_on_grouping(), public.s66_using_join_on_grouping(),
  public.s66_join_null_in_operator(), public.s66_projection_two_origins(), public.s66_lateral_projection(),
  public.s66_exists_filter_over_sets(), public.s66_union_arm_over_sets(), public.s66_order_by_over_sets(),
  public.s66_textual_three_arms(), public.s66_coalesce_array_elements(),
  public.s66_values_converted_null(), public.s66_output_converted_null()
TO anon, authenticated, service_role;
