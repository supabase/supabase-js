-- The rows a query is sure to return, the NULL a query makes of an outer join, of a VALUES list and of a UNION, and what a
-- routine that returns one whole row is. A user operator is a function, and can return a set: it is no more a row for any
-- data in a hidden sort than a call of a set-returning function. An outer join whose NULL a refusal stands for is not one
-- that a proof needs matched, a column read from an enclosing query proves nothing about the join it came through, and
-- the NULLs of two VALUES columns or two UNION arms are one NULL only where one row has both. A record of declared columns
-- over one composite is one whole datum, and a domain chain of any length ends in its row. Object prefix `s72_`. The
-- operator is the migration's own, in a schema that only the functions that name it reach.

-- ---- a user operator can return a set
-- `1 ## 0` is `generate_series(1, 0)`: no row, and a hidden sort that has none takes the subquery's only row with it
CREATE SCHEMA s72_ops;

CREATE OPERATOR s72_ops.## (
  LEFTARG = integer, RIGHTARG = integer, FUNCTION = pg_catalog.generate_series
);

CREATE FUNCTION public.s72_exists_sorted_by_operator() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1) ORDER BY 1 OPERATOR(s72_ops.##) 0)::pg_catalog.text
$$;

-- the same sort of a scalar function: no row is NULL
CREATE FUNCTION public.s72_status_for_operator(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst ORDER BY 1 OPERATOR(s72_ops.##) $1
$$;

-- the controls: a builtin operator in the same position is a value
CREATE FUNCTION public.s72_exists_sorted_by_builtin() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1) ORDER BY 1 + 0)::pg_catalog.text
$$;

CREATE FUNCTION public.s72_status_for_builtin(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst ORDER BY 1 OPERATOR(pg_catalog.+) $1
$$;

-- ---- the join a refusal stands for is not the join a proof needs
-- the EXCEPT removes the first join's NULL row, `(NULL, 2)`: it leaves `(1, 1)`, and the second left join makes a NULL
-- for `b.n = 2`. `j.n` is not NULL where that join matched, and it is the only NULL the filter removes: `id` is never NULL
CREATE FUNCTION public.s72_except_then_join_filtered() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, a.n
    FROM (VALUES (1), (2)) a(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = a.n
    EXCEPT
    SELECT NULL::pg_catalog.int8, 2
  )
  SELECT j.id
  FROM (VALUES (1), (2)) b(n)
  LEFT JOIN j ON j.n = b.n
  WHERE j.n IS NOT NULL
$$;

-- the control: no filter, so the second join's NULL stays
CREATE FUNCTION public.s72_except_then_join_all() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, a.n
    FROM (VALUES (1), (2)) a(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = a.n
    EXCEPT
    SELECT NULL::pg_catalog.int8, 2
  )
  SELECT j.id
  FROM (VALUES (1), (2)) b(n)
  LEFT JOIN j ON j.n = b.n
$$;

-- ---- a column of an enclosing query is the join it came through
-- `r.p` is read in a lateral subquery. The filter says `r` matched, so the only row is `(1, Ada)`
CREATE FUNCTION public.s72_lateral_whole_row() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.p
  FROM (VALUES (1), (2)) l(n)
  LEFT JOIN (VALUES (1, '(1,Ada)'::public.s71_person)) r(id, p) ON r.id = l.n
  CROSS JOIN LATERAL (SELECT r.p) s
  WHERE r.id IS NOT NULL
$$;

-- the controls: the same without the lateral subquery. The filter recovers the column, and without it the row of `l.n = 2`
-- is a row of NULLs
CREATE FUNCTION public.s72_plain_whole_row_matched() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.p
  FROM (VALUES (1), (2)) l(n)
  LEFT JOIN (VALUES (1, '(1,Ada)'::public.s71_person)) r(id, p) ON r.id = l.n
  WHERE r.id IS NOT NULL
$$;

CREATE FUNCTION public.s72_plain_whole_row_all() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.p
  FROM (VALUES (1), (2)) l(n)
  LEFT JOIN (VALUES (1, '(1,Ada)'::public.s71_person)) r(id, p) ON r.id = l.n
$$;

-- ---- two NULLs are one NULL where one row has both
-- every row has a composite in one column: the NULL of `a` is the row of `b`, and the other way round
CREATE FUNCTION public.s72_coalesce_complementary() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a, b)
  FROM (VALUES
    ('(1,Ada)'::public.s71_person, NULL::public.s71_person),
    (NULL::public.s71_person, '(2,Lin)'::public.s71_person)
  ) v(a, b)
$$;

CREATE FUNCTION public.s72_coalesce_complementary_arms() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a, b)
  FROM (
    SELECT '(1,Ada)'::public.s71_person AS a, NULL::public.s71_person AS b
    UNION ALL
    SELECT NULL::public.s71_person, '(2,Lin)'::public.s71_person
  ) v
$$;

-- the controls: one row, and one arm, has both NULLs, so the COALESCE of that row is NULL and the declaration is refused
CREATE FUNCTION public.s72_coalesce_same_row() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a, b)
  FROM (VALUES
    ('(1,Ada)'::public.s71_person, NULL::public.s71_person),
    (NULL::public.s71_person, NULL::public.s71_person)
  ) v(a, b)
$$;

CREATE FUNCTION public.s72_coalesce_same_arm() RETURNS SETOF public.s71_person
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(a, b)
  FROM (
    SELECT '(1,Ada)'::public.s71_person AS a, NULL::public.s71_person AS b
    UNION ALL
    SELECT NULL::public.s71_person, NULL::public.s71_person
  ) v
$$;

-- ---- a record of declared columns over one composite is one whole datum
-- PostgreSQL expands a NULL of the composite to a row of NULLs. `out_domain_users` is (`id` integer, `name` text)
CREATE FUNCTION public.s72_null_users() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.out_domain_users
$$;

-- the control: the datum is a value, so the declaration is valid. The attributes are not followed, and no attribute is
-- proved
CREATE FUNCTION public.s72_value_users() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,Ada)'::public.out_domain_users
$$;

-- ---- a domain chain is followed to its row, however long it is
-- `s72_name` is an attribute of the row, and the name of the function that returns it. The body is one whole row and the
-- attribute is NULL. `s72_d9` is nine domains over the row type, `s72_d8` eight
CREATE TYPE public.s72_pair AS (id integer, s72_name text, s72_near text);
CREATE DOMAIN public.s72_d1 AS public.s72_pair;
CREATE DOMAIN public.s72_d2 AS public.s72_d1;
CREATE DOMAIN public.s72_d3 AS public.s72_d2;
CREATE DOMAIN public.s72_d4 AS public.s72_d3;
CREATE DOMAIN public.s72_d5 AS public.s72_d4;
CREATE DOMAIN public.s72_d6 AS public.s72_d5;
CREATE DOMAIN public.s72_d7 AS public.s72_d6;
CREATE DOMAIN public.s72_d8 AS public.s72_d7;
CREATE DOMAIN public.s72_d9 AS public.s72_d8;

CREATE FUNCTION public.s72_name() RETURNS TABLE (boxed public.s72_d9)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,,)'::public.s72_d9
$$;

-- the control: one link fewer than the limit the tracer had
CREATE FUNCTION public.s72_near() RETURNS TABLE (boxed public.s72_d8)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,,)'::public.s72_d8
$$;

GRANT USAGE ON SCHEMA s72_ops TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s72_exists_sorted_by_operator(), public.s72_status_for_operator(integer),
  public.s72_exists_sorted_by_builtin(), public.s72_status_for_builtin(integer),
  public.s72_except_then_join_filtered(), public.s72_except_then_join_all(),
  public.s72_lateral_whole_row(), public.s72_plain_whole_row_matched(), public.s72_plain_whole_row_all(),
  public.s72_coalesce_complementary(), public.s72_coalesce_complementary_arms(), public.s72_coalesce_same_row(),
  public.s72_coalesce_same_arm(), public.s72_null_users(), public.s72_value_users(), public.s72_name(),
  public.s72_near()
  TO anon, authenticated, service_role;
