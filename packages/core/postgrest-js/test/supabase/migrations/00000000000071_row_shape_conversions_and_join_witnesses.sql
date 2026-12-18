-- One decision for what a routine returns, for the rows a query is sure to return, for the operand a USING column and an
-- aggregate read through their implicit conversion, and for the outer join a column says it recovers. A domain over a
-- row type is one whole datum, however its attributes are named. A scalar subquery has a row for any data only where
-- nothing in its SELECT, sort, DISTINCT ON or window can return none. An aggregate that skips NULL inputs skips the ones
-- its conversion makes. An inner USING column of two types may be either side's value. A column that an outer join makes
-- NULL says so through a cast, a CTE and a subquery alike, and an outer join after an EXCEPT makes its own NULL. Object
-- prefix `s71_`. The types, casts and operators are the migration's own, except the `s70_` pair that two of the controls
-- of an implicit conversion read.

-- a row type, and a domain over it
CREATE TYPE public.s71_person AS (id integer, s71_label text);
CREATE DOMAIN public.s71_person_row AS public.s71_person;

-- an enum with implicit casts that return NULL for `no`: an implicit conversion of a value that is not NULL is NULL. The
-- casts make `=` ambiguous for it, so the functions compare through `enum_eq`
CREATE TYPE public.s71_flag AS ENUM ('yes', 'no');

CREATE FUNCTION public.s71_flag_bool(public.s71_flag) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN pg_catalog.enum_eq($1, 'yes'::public.s71_flag) THEN true END
$$;
CREATE CAST (public.s71_flag AS boolean)
  WITH FUNCTION public.s71_flag_bool(public.s71_flag) AS IMPLICIT;

CREATE FUNCTION public.s71_flag_text(public.s71_flag) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN pg_catalog.enum_eq($1, 'yes'::public.s71_flag) THEN 'y' END
$$;
CREATE CAST (public.s71_flag AS text)
  WITH FUNCTION public.s71_flag_text(public.s71_flag) AS IMPLICIT;

-- ---- a domain over a row type is one whole datum
-- `s71_person_row` is (`id` integer, `s71_label` text). The body is one whole row, `{ id: 1, s71_label: null }`, and the
-- function is named as an attribute: the name of the function is no column of the rows, and proves no attribute
CREATE FUNCTION public.s71_label() RETURNS TABLE (boxed public.s71_person_row)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,)'::public.s71_person_row
$$;

-- the control: the composite itself, whose body names each attribute, is read attribute by attribute
CREATE FUNCTION public.s71_label_of_composite() RETURNS TABLE (boxed public.s71_person)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, 'a'::pg_catalog.text
$$;

-- ---- a whole datum that is NULL gives every attribute its NULL
-- a row type of two attributes, and a body that is NULL: PostgreSQL expands it to a row of NULLs
CREATE FUNCTION public.s71_null_box() RETURNS TABLE (name public.out_domain_users)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.out_domain_users
$$;

CREATE FUNCTION public.s71_null_domain_box() RETURNS TABLE (boxed public.s71_person_row)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s71_person_row
$$;

-- a NULL that the query makes of the whole datum: a CASE whose condition is never true has no ELSE
CREATE FUNCTION public.s71_case_box() RETURNS TABLE (boxed public.out_domain_users)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 WHERE false) THEN '(1,a)'::public.out_domain_users END
$$;

-- ---- a scalar subquery that selects EXISTS has a row only where nothing hidden can return none
-- `generate_series(1, 0)` has no row, and a hidden column that takes it takes the subquery's only row with it
CREATE FUNCTION public.s71_exists_sorted_by_srf() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1) ORDER BY generate_series(1, 0))::pg_catalog.text
$$;

CREATE FUNCTION public.s71_exists_distinct_on_srf() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT DISTINCT ON (generate_series(1, 0)) EXISTS (SELECT 1))::pg_catalog.text
$$;

CREATE FUNCTION public.s71_exists_windowed_by_srf() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1) WINDOW w AS (PARTITION BY generate_series(1, 0)))::pg_catalog.text
$$;

-- the controls: the sort names the one column, and nothing is read
CREATE FUNCTION public.s71_exists_sorted() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1) ORDER BY 1)::pg_catalog.text
$$;

CREATE FUNCTION public.s71_exists_plain() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, (SELECT EXISTS (SELECT 1))::pg_catalog.text
$$;

-- ---- an aggregate that skips NULL inputs skips the ones its conversion makes
-- the group's only argument is `no`, which the implicit cast converts to NULL: the aggregate has no input and is NULL
CREATE FUNCTION public.s71_bool_and_converted() RETURNS TABLE (g integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT g, pg_catalog.bool_and(v)::pg_catalog.text
  FROM (VALUES (1, 'no'::public.s71_flag)) x(g, v)
  GROUP BY g
$$;

-- `string_agg` takes `text` or `bytea`: the converted argument has no one type to read it through
CREATE FUNCTION public.s71_string_agg_converted() RETURNS TABLE (g integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT g, pg_catalog.string_agg(v, ',')
  FROM (VALUES (1, 'no'::public.s71_flag)) x(g, v)
  GROUP BY g
$$;

-- the controls: nothing is converted
CREATE FUNCTION public.s71_bool_and_plain() RETURNS TABLE (g integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT g, pg_catalog.bool_and(v)::pg_catalog.text
  FROM (VALUES (1, true)) x(g, v)
  GROUP BY g
$$;

CREATE FUNCTION public.s71_string_agg_plain() RETURNS TABLE (g integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT g, pg_catalog.string_agg(v, ',')
  FROM (VALUES (1, 'a'::pg_catalog.text)) x(g, v)
  GROUP BY g
$$;

-- ---- an inner USING column of two types is the value of either side
-- an equality of an integer and a bigint that is not STRICT, and a NULL right key is the key 1. The operator is in a schema
-- of its own that only these functions reach, by their `SET search_path`. PostgreSQL converts the integer side to bigint,
-- prefers the unconverted right side for an inner join and so returns the right side's NULL
CREATE SCHEMA s71_ops;

CREATE FUNCTION s71_ops.int_eq_bigint(integer, bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT $1 OPERATOR(pg_catalog.=) coalesce($2, 1::pg_catalog.int8)
$$;
CREATE OPERATOR s71_ops.= (
  LEFTARG = integer, RIGHTARG = bigint, FUNCTION = s71_ops.int_eq_bigint
);

CREATE FUNCTION public.s71_using_right_null() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = s71_ops, pg_catalog AS $$
  SELECT k::pg_catalog.int4, 'x'::pg_catalog.text
  FROM (VALUES (1)) a(k)
  JOIN (VALUES (NULL::pg_catalog.int8)) b(k) USING (k)
$$;

-- the controls: both sides are not NULL, and a left join reads its left side only
CREATE FUNCTION public.s71_using_both_non_null() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = s71_ops, pg_catalog AS $$
  SELECT k::pg_catalog.int4, 'x'::pg_catalog.text
  FROM (VALUES (1)) a(k)
  JOIN (VALUES (1::pg_catalog.int8)) b(k) USING (k)
$$;

CREATE FUNCTION public.s71_using_left_null() RETURNS TABLE (id integer, name text)
LANGUAGE sql STABLE SET search_path = s71_ops, pg_catalog AS $$
  SELECT k::pg_catalog.int4, 'x'::pg_catalog.text
  FROM (VALUES (1)) a(k)
  LEFT JOIN (VALUES (NULL::pg_catalog.int8)) b(k) USING (k)
$$;

-- ---- a column that an outer join makes NULL says so through a cast, a CTE and a subquery
-- the only row is (1, '7'): the item 2 finds no row of `r`, and the filter keeps the rows the join matched
CREATE FUNCTION public.s71_cast_after_join() RETURNS TABLE (id integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, r.v::pg_catalog.text AS v
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 7)) r(id, v) ON r.id = l.n
  )
  SELECT id, v FROM j WHERE id IS NOT NULL
$$;

CREATE FUNCTION public.s71_cast_after_join_subquery() RETURNS TABLE (id integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.id, s.v
  FROM (
    SELECT r.id, r.v::pg_catalog.text AS v
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 7)) r(id, v) ON r.id = l.n
  ) s
  WHERE s.id IS NOT NULL
$$;

-- the control: no filter, so the item 2 has no `v`
CREATE FUNCTION public.s71_cast_after_join_all() RETURNS TABLE (id integer, v text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, r.v::pg_catalog.text AS v
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 7)) r(id, v) ON r.id = l.n
  )
  SELECT id, v FROM j
$$;

-- a cast that may return NULL for a value (`timestamptz` to `time` does for infinity) leaves no join to recover it: the
-- matched row has a NULL `t`
CREATE FUNCTION public.s71_cast_may_null() RETURNS TABLE (id integer, t time)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, r.t::pg_catalog.time AS t
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 'infinity'::pg_catalog.timestamptz)) r(id, t) ON r.id = l.n
  )
  SELECT id, t FROM j WHERE id IS NOT NULL
$$;

-- the control: the same cast of a finite value is a value, so the declaration that `t` is not NULL is valid and not refused
CREATE FUNCTION public.s71_cast_may_null_finite() RETURNS TABLE (id integer, t time)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id, r.t::pg_catalog.time AS t
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, '2024-01-02 03:04:05+00'::pg_catalog.timestamptz)) r(id, t) ON r.id = l.n
  )
  SELECT id, t FROM j WHERE id IS NOT NULL
$$;

-- ---- an outer join after an EXCEPT makes its own NULL
-- the EXCEPT removes the first join's NULL row and leaves `1`; the second left join makes a NULL for `b.n = 2`
CREATE FUNCTION public.s71_except_then_join() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id
    FROM (VALUES (1), (2)) a(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = a.n
    EXCEPT
    SELECT NULL::pg_catalog.int8
  )
  SELECT j.id
  FROM (VALUES (1), (2)) b(n)
  LEFT JOIN j ON j.id = b.n
$$;

-- the control: a filter on the column says both joins matched
CREATE FUNCTION public.s71_except_then_join_matched() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS (
    SELECT r.id
    FROM (VALUES (1), (2)) a(n)
    LEFT JOIN (VALUES (1)) r(id) ON r.id = a.n
    EXCEPT
    SELECT NULL::pg_catalog.int8
  )
  SELECT j.id
  FROM (VALUES (1), (2)) b(n)
  LEFT JOIN j ON j.id = b.n
  WHERE j.id IS NOT NULL
$$;

-- ---- a CASE and a COALESCE read their inputs through the conversion to their type
-- the body keeps the implicit conversion: `bad` of `s70_src` is NULL in `s70_dst`, and nothing here casts it
CREATE FUNCTION public.s71_case_implicit(flag boolean) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN $1 THEN 'bad'::public.s70_src ELSE 'ONLINE'::public.s70_dst END
$$;

CREATE FUNCTION public.s71_coalesce_implicit(p public.s70_dst) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE($1, 'bad'::public.s70_src)
$$;

-- the controls: both branches and both arguments are `s70_dst`
CREATE FUNCTION public.s71_case_same(flag boolean) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN $1 THEN 'OFFLINE'::public.s70_dst ELSE 'ONLINE'::public.s70_dst END
$$;

CREATE FUNCTION public.s71_coalesce_same(p public.s70_dst) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE($1, 'OFFLINE'::public.s70_dst)
$$;

GRANT USAGE ON SCHEMA s71_ops TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s71_flag_bool(public.s71_flag), public.s71_flag_text(public.s71_flag), s71_ops.int_eq_bigint(integer, bigint),
  public.s71_label(), public.s71_label_of_composite(), public.s71_null_box(), public.s71_null_domain_box(),
  public.s71_case_box(), public.s71_exists_sorted_by_srf(), public.s71_exists_distinct_on_srf(),
  public.s71_exists_windowed_by_srf(), public.s71_exists_sorted(), public.s71_exists_plain(),
  public.s71_bool_and_converted(), public.s71_string_agg_converted(), public.s71_bool_and_plain(),
  public.s71_string_agg_plain(), public.s71_using_right_null(), public.s71_using_both_non_null(),
  public.s71_using_left_null(), public.s71_cast_after_join(), public.s71_cast_after_join_subquery(),
  public.s71_cast_after_join_all(), public.s71_cast_may_null(), public.s71_cast_may_null_finite(),
  public.s71_except_then_join(),
  public.s71_except_then_join_matched(), public.s71_case_implicit(boolean), public.s71_coalesce_implicit(public.s70_dst),
  public.s71_case_same(boolean), public.s71_coalesce_same(public.s70_dst)
  TO anon, authenticated, service_role;
