-- What a value keeps when a conversion may call a cast function, and what a routine's output is. A conversion that runs no
-- function of a user keeps whatever tells that a value is non-null or NULL; a cast function can return NULL for a value
-- that is not, so a non-null value that may meet one is only nullable. A routine that returns a composite type is read
-- attribute by attribute, and PostgreSQL tries the whole composite first when the body selects one expression. A query
-- that sorts by a set-returning function has no row for an empty set, so it guarantees none. Object prefix `s70_`. The
-- types and casts are the migration's own: no other fixture uses them.
CREATE TYPE public.s70_src AS ENUM ('ok', 'bad');
CREATE TYPE public.s70_dst AS ENUM ('ONLINE', 'OFFLINE');

-- not STRICT, and a NULL for `bad`: the cast of a value that is not NULL returns NULL
CREATE FUNCTION public.s70_dst_of_src(public.s70_src) RETURNS public.s70_dst
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE $1 WHEN 'ok' THEN 'ONLINE'::public.s70_dst END
$$;
CREATE CAST (public.s70_src AS public.s70_dst)
  WITH FUNCTION public.s70_dst_of_src(public.s70_src) AS IMPLICIT;

-- ---- a non-null value that a cast function converts is nullable
-- Each view meets `s70_src` and `s70_dst` in `s70_dst`: `bad` of the first becomes NULL. A view's column has the exact type
-- it declares, so a function that reads it gets the verdict of the expression as it is. `kept` converts nothing.
-- UNION: the first arm is `s70_src`, the second `s70_dst`
CREATE VIEW public.s70_statuses AS
  SELECT 'bad'::public.s70_src AS k
  UNION ALL
  SELECT 'ONLINE'::public.s70_dst;

CREATE VIEW public.s70_statuses_same AS
  SELECT 'ONLINE'::public.s70_dst AS k
  UNION ALL
  SELECT 'OFFLINE'::public.s70_dst;

CREATE VIEW public.s70_values_view AS
  SELECT v.k, v.kept
  FROM (VALUES
    ('bad'::public.s70_src, 'OFFLINE'::public.s70_dst),
    ('ONLINE'::public.s70_dst, 'ONLINE'::public.s70_dst)
  ) v(k, kept);

CREATE VIEW public.s70_case_view AS
  SELECT
    CASE WHEN o.n > 0 THEN 'bad'::public.s70_src ELSE 'ONLINE'::public.s70_dst END AS k,
    CASE WHEN o.n > 0 THEN 'OFFLINE'::public.s70_dst ELSE 'ONLINE'::public.s70_dst END AS kept
  FROM (VALUES (1), (0)) o(n);

-- the parameter is NULL, and the second argument is the value: `bad` read as `s70_dst` is NULL
CREATE VIEW public.s70_coalesce_view AS
  SELECT
    COALESCE(o.p, 'bad'::public.s70_src) AS k,
    COALESCE(o.p, 'ONLINE'::public.s70_dst) AS kept
  FROM (VALUES (NULL::public.s70_dst)) o(p);

-- the left arm is NULL once converted, and the right one is NULL: INTERSECT keeps the NULL row. EXCEPT keeps the NULL row
-- of the left arm, which the right arm has no row to remove
CREATE VIEW public.s70_intersect_view AS
  SELECT 'bad'::public.s70_src AS k INTERSECT SELECT NULL::public.s70_dst;

CREATE VIEW public.s70_intersect_same AS
  SELECT 'ONLINE'::public.s70_dst AS k INTERSECT SELECT 'ONLINE'::public.s70_dst;

CREATE VIEW public.s70_except_view AS
  SELECT 'bad'::public.s70_src AS k EXCEPT SELECT 'ONLINE'::public.s70_dst;

CREATE VIEW public.s70_except_same AS
  SELECT 'OFFLINE'::public.s70_dst AS k EXCEPT SELECT 'ONLINE'::public.s70_dst;

-- a USING column of two types is the left value converted, and the left join keeps the row whose conversion is NULL. The
-- join compares the two as they are, by an operator of their own that no row satisfies
CREATE FUNCTION public.s70_src_eq_dst(public.s70_src, public.s70_dst) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT false $$;
CREATE OPERATOR public.= (
  LEFTARG = public.s70_src, RIGHTARG = public.s70_dst, FUNCTION = public.s70_src_eq_dst
);

CREATE VIEW public.s70_using_view AS
  SELECT k
  FROM (VALUES ('bad'::public.s70_src)) a(k)
  LEFT JOIN (VALUES ('ONLINE'::public.s70_dst)) b(k) USING (k);

-- the control: both sides are `s70_dst`, and the merged column is the left one
CREATE VIEW public.s70_using_same AS
  SELECT k
  FROM (VALUES ('ONLINE'::public.s70_dst)) a(k)
  LEFT JOIN (VALUES ('OFFLINE'::public.s70_dst)) b(k) USING (k);

CREATE FUNCTION public.s70_read_statuses() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_statuses $$;
CREATE FUNCTION public.s70_read_statuses_same() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_statuses_same $$;
CREATE FUNCTION public.s70_read_values() RETURNS TABLE (k public.s70_dst, kept public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k, kept FROM public.s70_values_view $$;
CREATE FUNCTION public.s70_read_case() RETURNS TABLE (k public.s70_dst, kept public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k, kept FROM public.s70_case_view $$;
CREATE FUNCTION public.s70_read_coalesce() RETURNS TABLE (k public.s70_dst, kept public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k, kept FROM public.s70_coalesce_view $$;
CREATE FUNCTION public.s70_read_intersect() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_intersect_view $$;
CREATE FUNCTION public.s70_read_intersect_same() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_intersect_same $$;
CREATE FUNCTION public.s70_read_except() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_except_view $$;
CREATE FUNCTION public.s70_read_except_same() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_except_same $$;
CREATE FUNCTION public.s70_read_using() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_using_view $$;
CREATE FUNCTION public.s70_read_using_same() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT k FROM public.s70_using_same $$;

-- ---- the marker of an outer join that an EXCEPT converts
-- the item 2 finds no row of `r`: its `rid` and `marker` are NULL, and the filter keeps the rows the join matched. The
-- integer is converted to `bigint`, which keeps NULL and a value, so the filter still says the join matched
CREATE FUNCTION public.s70_except_recovered_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.rid, r.marker
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 1)) r(rid, marker) ON r.rid = l.n
    EXCEPT
    SELECT 0, 0::bigint
  )
  SELECT marker AS k FROM j WHERE rid IS NOT NULL
$$;

-- the other way: the filter is on the converted marker, and `rid` is the value
CREATE FUNCTION public.s70_except_recovered_rid() RETURNS TABLE (k integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.rid, r.marker
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 1)) r(rid, marker) ON r.rid = l.n
    EXCEPT
    SELECT 0, 0::bigint
  )
  SELECT rid AS k FROM j WHERE marker IS NOT NULL
$$;

-- a cast function converts the marker: its NULL, the join's, is the cast's to answer, and the tracer tells of none. Nothing
-- proves the value and nothing refuses a declaration of it (the one marker the join matches is `ok`, which is `ONLINE`)
CREATE FUNCTION public.s70_except_user_cast_marker() RETURNS TABLE (k public.s70_dst)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.rid, r.marker
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 'ok'::public.s70_src)) r(rid, marker) ON r.rid = l.n
    EXCEPT
    SELECT 0, 'OFFLINE'::public.s70_dst
  )
  SELECT marker AS k FROM j WHERE rid IS NOT NULL
$$;

-- ---- a routine that returns a composite type is read attribute by attribute
-- `public.out_domain_users` is (`id` integer, `name` text). The only output is a whole row: `{ id: 1, name: null }`, and
-- the `name` of the output is no `name` attribute
CREATE FUNCTION public.s70_boxed_name() RETURNS TABLE (name public.out_domain_users)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,)'::public.out_domain_users
$$;

-- the same with an output name that is no attribute's
CREATE FUNCTION public.s70_boxed_row() RETURNS TABLE (boxed public.out_domain_users)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '(1,)'::public.out_domain_users
$$;

-- the controls: the body names every attribute, as the rows of the composite type or of its single output
CREATE FUNCTION public.s70_rows_of_composite() RETURNS SETOF public.out_domain_users
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, 'a'::pg_catalog.text
$$;

CREATE FUNCTION public.s70_table_of_composite() RETURNS TABLE (boxed public.out_domain_users)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1, 'a'::pg_catalog.text
$$;

-- ---- the whole composite is converted first
-- one attribute, and a cast of an `s70_dst` to the row type that gives it a row of NULL: PostgreSQL converts the one
-- expression to the whole row type before it reads it as an attribute
CREATE TABLE public.s70_box (k public.s70_dst);
CREATE TABLE public.s70_plain_box (k public.s70_dst);

CREATE FUNCTION public.s70_box_of(public.s70_dst) RETURNS public.s70_box
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ROW(NULL::public.s70_dst)::public.s70_box
$$;
CREATE CAST (public.s70_dst AS public.s70_box)
  WITH FUNCTION public.s70_box_of(public.s70_dst) AS ASSIGNMENT;

CREATE FUNCTION public.s70_boxed_status() RETURNS SETOF public.s70_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'OFFLINE'::public.s70_dst
$$;

-- the control: the same body, and no cast to the row type, so the expression is the attribute
CREATE FUNCTION public.s70_plain_boxed_status() RETURNS SETOF public.s70_plain_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'OFFLINE'::public.s70_dst
$$;

-- ---- a query that sorts by a set-returning function has no row for an empty set
-- `generate_series(1, 0)` has no row, and the hidden column it sorts by takes the query's only row with it
CREATE FUNCTION public.s70_status_for(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst ORDER BY generate_series(1, $1)
$$;

CREATE FUNCTION public.s70_int_for(n integer) RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1 ORDER BY generate_series(1, $1)
$$;

CREATE FUNCTION public.s70_count_for(n integer) RETURNS bigint
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*) ORDER BY generate_series(1, $1)
$$;

CREATE FUNCTION public.s70_status_for_distinct(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT DISTINCT ON (generate_series(1, $1)) 'ONLINE'::public.s70_dst
$$;

-- the same through the PARTITION BY of a window, named and read by nothing: no row, so no value
CREATE FUNCTION public.s70_status_windowed(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst WINDOW w AS (PARTITION BY generate_series(1, $1))
$$;

-- the controls: the sort names the one column, and no set-returning function is read
CREATE FUNCTION public.s70_status_ordered(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst ORDER BY 1
$$;

CREATE FUNCTION public.s70_count_ordered(n integer) RETURNS bigint
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*) ORDER BY 1
$$;

CREATE FUNCTION public.s70_status_windowed_plain(n integer) RETURNS public.s70_dst
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'ONLINE'::public.s70_dst WINDOW w AS (PARTITION BY $1)
$$;

GRANT SELECT ON
  public.s70_statuses, public.s70_statuses_same, public.s70_values_view, public.s70_case_view,
  public.s70_coalesce_view, public.s70_intersect_view, public.s70_intersect_same, public.s70_except_view,
  public.s70_except_same, public.s70_using_view, public.s70_using_same, public.s70_box, public.s70_plain_box
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s70_dst_of_src(public.s70_src), public.s70_src_eq_dst(public.s70_src, public.s70_dst),
  public.s70_read_statuses(), public.s70_read_statuses_same(), public.s70_read_values(), public.s70_read_case(),
  public.s70_read_coalesce(), public.s70_read_intersect(), public.s70_read_intersect_same(), public.s70_read_except(),
  public.s70_read_except_same(), public.s70_read_using(), public.s70_read_using_same(),
  public.s70_except_recovered_marker(), public.s70_except_recovered_rid(), public.s70_except_user_cast_marker(),
  public.s70_boxed_name(), public.s70_boxed_row(), public.s70_rows_of_composite(), public.s70_table_of_composite(),
  public.s70_box_of(public.s70_dst), public.s70_boxed_status(), public.s70_plain_boxed_status(),
  public.s70_status_for(integer), public.s70_int_for(integer), public.s70_count_for(integer),
  public.s70_status_for_distinct(integer), public.s70_status_windowed(integer),
  public.s70_status_ordered(integer), public.s70_count_ordered(integer), public.s70_status_windowed_plain(integer)
  TO anon, authenticated, service_role;
