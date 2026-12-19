-- Controls of the tenth conformance round of the routine descriptor. Object prefix `s88_`.

-- ---- a recursive CTE with SEARCH or CYCLE has columns its query does not list
-- SEARCH adds the sequence column, so `r.*` is `n, seq` and `q.tag` is the third column, the NULL
CREATE FUNCTION public.s88_cte_search() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    WITH RECURSIVE r(n) AS (
      SELECT 1
      UNION ALL
      SELECT n + 1 FROM r WHERE n < 2
    ) SEARCH DEPTH FIRST BY n SET seq
    SELECT r.*, NULL::pg_catalog.text, 'ok'::pg_catalog.text
    FROM r
  ) AS q(n, seq, tag)
$$;

-- CYCLE adds the mark and the path: `r.*` is `n, c, p`, so the sixth expression is `ok` and the fourth, which `q.tag`
-- names, is the NULL
CREATE FUNCTION public.s88_cte_cycle() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    WITH RECURSIVE r(n) AS (
      SELECT 1
      UNION ALL
      SELECT n + 1 FROM r WHERE n < 2
    ) CYCLE n SET c USING p
    SELECT r.*, NULL::pg_catalog.text, 'pad'::pg_catalog.text, 'ok'::pg_catalog.text
    FROM r
  ) AS q(n, c, p, tag)
$$;

-- the control: no clause, so `r.*` is `n` and `q.tag` is the second column, `ok`
CREATE FUNCTION public.s88_cte_plain() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.tag
  FROM (
    WITH RECURSIVE r(n) AS (
      SELECT 1
      UNION ALL
      SELECT n + 1 FROM r WHERE n < 2
    )
    SELECT r.*, 'ok'::pg_catalog.text
    FROM r
  ) AS q(n, tag)
$$;

-- ---- the name PostgreSQL gives an expression of a select list: a cast names its value, an outer cast renames it
-- the columns are `varchar` and `text`: an inner cast's name is weak and the outer cast replaces it, so `q."text"` is the
-- second expression, the NULL
CREATE FUNCTION public.s88_name_cast_chain() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q."text"
  FROM (
    SELECT 'ok'::pg_catalog.text::pg_catalog.varchar,
           NULL::pg_catalog.varchar::pg_catalog.text
  ) AS q
$$;

-- the control: an explicit alias is the name of its column
CREATE FUNCTION public.s88_name_alias() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q.a
  FROM (
    SELECT 'ok'::pg_catalog.text::pg_catalog.varchar AS a,
           NULL::pg_catalog.varchar::pg_catalog.text AS "text"
  ) AS q
$$;

-- the control: a single cast names its value, so `q."text"` is the first expression, `ok`
CREATE FUNCTION public.s88_name_single_cast() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT q."text"
  FROM (
    SELECT 'ok'::pg_catalog.text, NULL::pg_catalog.int4
  ) AS q
$$;

-- ---- an outer join NULL-extends a preserved row only where the other side has no match
-- the right side returns one row for every owner (an ungrouped aggregate returns a row, a zero where its input is empty)
CREATE FUNCTION public.s88_join_count() RETURNS TABLE (n pg_catalog.int8)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.n
  FROM public.s74_owner o
  LEFT JOIN LATERAL (
    SELECT pg_catalog.count(*) AS n
    FROM pg_catalog.generate_series(1, o.id)
  ) r ON true
$$;

-- the right side is one row, whatever the data holds
CREATE FUNCTION public.s88_join_limit() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM public.s74_owner o
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label LIMIT 1) r ON true
$$;

-- the control: the right side reads a table, which has no row in some state, and every owner is then NULL-extended
CREATE FUNCTION public.s88_join_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM public.s74_owner o
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label FROM public.s74_item) r ON true
$$;

-- the control: the same where the right side reads the owner
CREATE FUNCTION public.s88_join_lateral() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM public.s74_owner o
  LEFT JOIN LATERAL (
    SELECT 'b'::pg_catalog.text AS label FROM public.s74_item i WHERE i.owner_id = o.id
  ) r ON true
$$;

-- a missed refusal, accepted: the right side is one row, and the owner `2` does not match its condition, so its label
-- is NULL
CREATE FUNCTION public.s88_join_on_data() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.label
  FROM public.s74_owner o
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) r ON o.id = 1
$$;

-- ---- a NULL of a partial row combines with another NULL only where one row has both
-- the first arm has the owner's label, which is not NULL, and the second arm's label meets the fallback `b`
CREATE FUNCTION public.s88_union_like_join() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    SELECT o.label, i.tag
    FROM public.s74_owner o
    LEFT JOIN public.s74_item i ON i.owner_id = o.id
    WHERE i.tag LIKE 'x%'
    UNION ALL
    SELECT NULL::pg_catalog.text, 'other'::pg_catalog.text
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the same with one column: the NULL of the second arm is no NULL of the first
CREATE FUNCTION public.s88_union_one_column() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    SELECT 'a'::public.s74_t10 AS label FROM public.s86_day_spans
    UNION ALL
    SELECT NULL::pg_catalog.text
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label) f
    ON q.label IS NULL
$$;

-- the control: the fallback reads a table that has no row in some state, and the NULL of the second arm is then the
-- NULL of the fallback too
CREATE FUNCTION public.s88_union_fallback_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(q.label, f.label)
  FROM (
    SELECT 'a'::public.s74_t10 AS label FROM public.s86_day_spans
    UNION ALL
    SELECT NULL::pg_catalog.text
  ) q
  LEFT JOIN (SELECT 'b'::pg_catalog.text AS label FROM public.s74_item LIMIT 1) f
    ON q.label IS NULL
$$;

-- ---- a filter keeps a row by its own columns, whatever the evidence its columns carry after the filter
-- the interval is read through a conversion that keeps its NULL: every label returned is `b`
CREATE FUNCTION public.s88_filter_probe() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.label
  FROM (
    SELECT r.label, r.d::pg_catalog.text AS probe
    FROM (VALUES (1)) l(n)
    LEFT JOIN (
      SELECT d, 'b'::pg_catalog.text AS label
      FROM public.s86_day_spans
    ) r ON true
  ) q
  WHERE q.probe IS NOT NULL
$$;

-- the second row has the NULL label and the NULL key, which the filter rejects
CREATE FUNCTION public.s88_filter_not_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v
  FROM (
    VALUES ('ok'::public.s74_t10, 1),
           (NULL::pg_catalog.text, NULL::pg_catalog.int4)
  ) t(v, k)
  WHERE k IS NOT NULL
$$;

-- the same over stored columns: the owner `2` has no item, so its label and its key are the join's NULLs, and the filter
-- rejects its row (the label of the item without a tag is `b`)
CREATE FUNCTION public.s88_filter_join_not_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.label
  FROM public.s74_owner o
  LEFT JOIN (
    SELECT i.owner_id AS oid, i.tag AS k, 'b'::pg_catalog.text AS label FROM public.s74_item i
  ) j ON j.oid = o.id
  WHERE j.k IS NOT NULL
$$;

-- the NULL label has a key, and the filter keeps the rows whose key is NULL
CREATE FUNCTION public.s88_filter_is_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v
  FROM (
    VALUES ('ok'::public.s74_t10, NULL::pg_catalog.int4),
           (NULL::pg_catalog.text, 1)
  ) t(v, k)
  WHERE k IS NULL
$$;

-- an OR keeps a row that one of its branches keeps: the join's NULL key keeps none, and both branches prove the key,
-- which is what the filter's facts then hold of it
CREATE FUNCTION public.s88_filter_or() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.label
  FROM public.s74_owner o
  LEFT JOIN (
    SELECT i.owner_id AS oid, i.tag AS k, 'b'::pg_catalog.text AS label FROM public.s74_item i
  ) j ON j.oid = o.id
  WHERE j.k IS NOT NULL OR j.k LIKE 'x%'
$$;

-- the control: the filter reads a stored key that no owner lacks, so it keeps the NULL-extended row of the owner `2`
CREATE FUNCTION public.s88_filter_keeps() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.label
  FROM public.s74_owner o
  LEFT JOIN (
    SELECT i.owner_id AS oid, 'b'::pg_catalog.text AS label FROM public.s74_item i
  ) j ON j.oid = o.id
  WHERE o.id > 0
$$;

-- the control: the same with the NULL test, which no owner's id fails
CREATE FUNCTION public.s88_filter_not_null_keeps() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.label
  FROM public.s74_owner o
  LEFT JOIN (
    SELECT i.owner_id AS oid, 'b'::pg_catalog.text AS label FROM public.s74_item i
  ) j ON j.oid = o.id
  WHERE o.id IS NOT NULL
$$;

-- ---- a CASE with no ELSE is a NULL of the query only where a row takes no branch
-- the aggregate is never NULL, so the one branch is taken: the value is `ok`
CREATE FUNCTION public.s88_case_count_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN pg_catalog.count(*) IS NOT NULL THEN 'ok'::public.s74_t10 END
  FROM public.s74_item
$$;

CREATE FUNCTION public.s88_case_count_scalar() RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN pg_catalog.count(*) IS NOT NULL THEN 'ok'::public.s74_t10 END
  FROM public.s74_item
$$;

-- the key is the table's primary key: every row takes the branch
CREATE FUNCTION public.s88_case_key_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.id IS NOT NULL THEN 'ok'::public.s74_t10 END
  FROM public.s74_item i
$$;

-- a missed refusal, accepted: the tag is NULL for an item, which takes no branch
CREATE FUNCTION public.s88_case_tag_table() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.tag IS NOT NULL THEN 'ok'::public.s74_t10 END
  FROM public.s74_item i
$$;

-- ---- an intersection or a difference keeps a row by its whole tuple
-- no row of the left is the right's row `(NULL, NULL)`: each column is NULL in a row of the left, but not both
CREATE FUNCTION public.s88_intersect_columns() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text
  FROM (
    VALUES (NULL::pg_catalog.int4, 1::pg_catalog.int4), (1, NULL::pg_catalog.int4)
    INTERSECT
    SELECT NULL::pg_catalog.int4, NULL::pg_catalog.int4
  ) q
$$;

-- the difference of a row and itself is empty
CREATE FUNCTION public.s88_except_same() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text
  FROM (SELECT NULL::pg_catalog.int4 EXCEPT SELECT NULL::pg_catalog.int4) q
$$;

CREATE FUNCTION public.s88_except_top() RETURNS TABLE (n pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4 EXCEPT SELECT NULL::pg_catalog.int4
$$;

-- the control: the difference keeps the NULL row, which the right arm (a column that is never NULL) cannot have
CREATE FUNCTION public.s88_except_keeps() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT NULL::pg_catalog.text
  FROM (SELECT NULL::pg_catalog.int4 EXCEPT SELECT 1::pg_catalog.int4) q
$$;

-- ---- DISTINCT ON selects a row of each group; a set-returning call in a select list removes the row that generates none
-- the group of the key `1` returns its first row, `ok`: the ORDER BY puts the NULL last
CREATE FUNCTION public.s88_distinct_on() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  (
    SELECT DISTINCT ON (k) v
    FROM (VALUES (1, 'ok'::pg_catalog.text), (1, NULL::pg_catalog.text)) t(k, v)
    ORDER BY k, v NULLS LAST
  )
$$;

-- the NULL row generates no row of the series, and is removed
CREATE FUNCTION public.s88_srf_column() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.v
  FROM (
    SELECT v, pg_catalog.generate_series(1, n)
    FROM (VALUES ('ok'::pg_catalog.text, 1), (NULL::pg_catalog.text, 0)) t(v, n)
  ) q
$$;

-- the control: DISTINCT keeps the NULL
CREATE FUNCTION public.s88_distinct_plain() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  SELECT DISTINCT v FROM (VALUES ('ok'::pg_catalog.text), (NULL::pg_catalog.text)) t(v)
$$;

-- a missed refusal, accepted: a series of constant bounds generates a row for every input row, and the NULL row is one,
-- but a call is a set the tracer cannot tell from a function that returns one value
CREATE FUNCTION public.s88_srf_constant() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.v
  FROM (
    SELECT v, pg_catalog.generate_series(1, 2)
    FROM (VALUES ('ok'::pg_catalog.text), (NULL::pg_catalog.text)) t(v)
  ) q
$$;

-- a missed refusal, accepted: the first row of the group is the NULL
CREATE FUNCTION public.s88_distinct_on_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10
  UNION ALL
  (
    SELECT DISTINCT ON (k) v
    FROM (VALUES (1, 'ok'::pg_catalog.text), (1, NULL::pg_catalog.text)) t(k, v)
    ORDER BY k, v NULLS FIRST
  )
$$;

-- a missed refusal, accepted: the NULL row generates a row of the series
CREATE FUNCTION public.s88_srf_column_keeps() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.v
  FROM (
    SELECT v, pg_catalog.generate_series(1, n)
    FROM (VALUES ('ok'::pg_catalog.text, 1), (NULL::pg_catalog.text, 1)) t(v, n)
  ) q
$$;

GRANT EXECUTE ON FUNCTION
  public.s88_cte_search(), public.s88_cte_cycle(), public.s88_cte_plain(),
  public.s88_name_cast_chain(), public.s88_name_alias(), public.s88_name_single_cast(),
  public.s88_join_count(), public.s88_join_limit(), public.s88_join_table(), public.s88_join_lateral(),
  public.s88_join_on_data(),
  public.s88_union_like_join(), public.s88_union_one_column(), public.s88_union_fallback_table(),
  public.s88_filter_probe(), public.s88_filter_not_null(), public.s88_filter_join_not_null(),
  public.s88_filter_is_null(), public.s88_filter_or(),
  public.s88_filter_keeps(), public.s88_filter_not_null_keeps(),
  public.s88_case_count_table(), public.s88_case_count_scalar(), public.s88_case_key_table(),
  public.s88_case_tag_table(),
  public.s88_intersect_columns(), public.s88_except_same(), public.s88_except_top(), public.s88_except_keeps(),
  public.s88_distinct_on(), public.s88_srf_column(), public.s88_distinct_plain(), public.s88_srf_constant(),
  public.s88_distinct_on_null(), public.s88_srf_column_keeps()
  TO anon, authenticated, service_role;
