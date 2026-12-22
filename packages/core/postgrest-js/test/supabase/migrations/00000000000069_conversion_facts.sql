-- A value that crosses a type conversion keeps what the query knows of it only when the conversion cannot change it. The
-- identity of a stored column (which row of which table a value is) survives a conversion between two equal types and
-- nothing else, and a NULL the query makes survives it only when every cast it runs leaves a NULL a NULL. A type the tracer
-- does not read, on either side of the conversion, keeps neither. The functions read the tables `s69_accounts` and
-- `s69_notes` (the key of the second note is the one `real` rounds to a number no account has) and the table of migration
-- 61 (`s61_items`, ids 10160-10162). Object prefix `s69_`.
CREATE TABLE public.s69_accounts (
  id bigint PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE public.s69_notes (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES public.s69_accounts (id),
  body text NOT NULL
);

-- 33554433 is the first whole number a `real` cannot hold: it becomes 33554432
INSERT INTO public.s69_accounts (id, name) VALUES (10190, 'near'), (33554433, 'far');
INSERT INTO public.s69_notes (id, account_id, body) VALUES (10190, 10190, 'a'), (10191, 33554433, 'b');

-- ---- a stored column that meets a value of another type is not the stored column
-- the second column is `bigint` in the first arm and `real` in the second (a function the tracer does not read, a call of
-- `abs`), so the arms meet in `real`: the key 33554433 of the second note is 33554432 in the rows, and no account has it
CREATE FUNCTION public.s69_except_unread_arm() RETURNS SETOF public.s69_notes
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id, account_id, body FROM public.s69_notes
  EXCEPT
  SELECT 0::bigint, abs(0::real), ''::text
$$;

-- the same with a parameter, whose type the catalog declares
CREATE FUNCTION public.s69_except_real_param(r real DEFAULT 0) RETURNS SETOF public.s69_notes
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id, account_id, body FROM public.s69_notes
  EXCEPT
  SELECT 0::bigint, $1, ''::text
$$;

-- the control: the arms have one type, nothing converts, and the key of every note is the key of an account
CREATE FUNCTION public.s69_except_same_type() RETURNS SETOF public.s69_notes
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT id, account_id, body FROM public.s69_notes
  EXCEPT
  SELECT 0::bigint, 0::bigint, ''::text
$$;

-- ---- a cast the tracer cannot read is a cast
-- PostgreSQL spells `varbit[]` as `bit varying[]`. This one is implicit, is not STRICT, and returns `{ONLINE}` for every
-- input, a NULL one too
CREATE FUNCTION public.s69_varbits_to_statuses(bit varying[]) RETURNS public.user_status[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT '{ONLINE}'::public.user_status[] $$;
CREATE CAST (bit varying[] AS public.user_status[])
  WITH FUNCTION public.s69_varbits_to_statuses(bit varying[]) AS IMPLICIT;

-- the item without a status finds no row of `r`: its `marker` and `id` are NULL. The EXCEPT meets `varbit[]` and
-- `user_status[]` in `user_status[]`, whose cast turns that NULL marker into `{ONLINE}`, so the row passes the filter with
-- its `id` still NULL
CREATE FUNCTION public.s69_except_array_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.marker, r.id
    FROM public.s61_items i
    LEFT JOIN (
      SELECT ARRAY[B'1'::pg_catalog.varbit] AS marker, m.id FROM public.s61_items m WHERE m.status IS NOT NULL
    ) r ON r.id = i.id
    EXCEPT
    SELECT '{ONLINE}'::public.user_status[], 10160::bigint
  )
  SELECT id AS k FROM j WHERE marker IS NOT NULL
$$;

-- the control: both arms are `public.bytea[]`, nothing converts, and a marker that is not NULL is one the join matched
CREATE FUNCTION public.s69_except_array_marker_same_type() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.marker, r.id
    FROM public.s61_items i
    LEFT JOIN (
      SELECT '{a}'::public.bytea[] AS marker, m.id FROM public.s61_items m WHERE m.status IS NOT NULL
    ) r ON r.id = i.id
    EXCEPT
    SELECT '{b}'::public.bytea[], 10160::bigint
  )
  SELECT id AS k FROM j WHERE marker IS NOT NULL
$$;

-- a CASE with no ELSE is NULL for the items it does not name, and the output cast turns that NULL into `{ONLINE}`: no row
-- has a NULL. The control declares the type of the CASE, so the NULL stays one
CREATE FUNCTION public.s69_case_to_statuses() RETURNS TABLE (k public.user_status[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.id = 10160 THEN '{1}'::pg_catalog.varbit[] END AS k FROM public.s61_items i
$$;

CREATE FUNCTION public.s69_case_to_varbits() RETURNS TABLE (k bit varying[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN i.id = 10160 THEN '{1}'::pg_catalog.varbit[] END AS k FROM public.s61_items i
$$;

-- ---- a USING column of two types, and the join that makes it
-- `rid` of the first join is NULL where it found no row, so the filter keeps the rows it matched, and the merged `marker`
-- (the integer converted to `bigint`) is then a value
CREATE FUNCTION public.s69_using_converted_rid() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT marker AS k
  FROM (VALUES (1), (2)) l(n)
  LEFT JOIN (VALUES (1, 1)) r(rid, marker) ON r.rid = l.n
  LEFT JOIN (VALUES (1::bigint)) d(marker) USING (marker)
  WHERE r.rid IS NOT NULL
$$;

-- ---- two user types that meet in the one a cast converts to
-- `public.bytea` converts to `public.user_status` (migration 59) and not the other way, so the rows are `user_status`, the
-- first one NULL and the second `ONLINE`
CREATE FUNCTION public.s69_values_user_types() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.k FROM (VALUES (NULL::public.user_status), ('a'::public.bytea)) v(k)
$$;

CREATE FUNCTION public.s69_union_user_types() RETURNS TABLE (k public.user_status)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.user_status AS k UNION ALL SELECT 'a'::public.bytea
$$;

-- ---- numeric arrays meet in the wider one
-- `integer[]` and `bigint[]` meet in `bigint[]`: no NULL in either arm, so none in the rows (migration 68 has the NULL one)
CREATE FUNCTION public.s69_union_array_widening_non_null() RETURNS TABLE (k bigint[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '{1}'::pg_catalog.int4[] AS k
  UNION ALL SELECT '{2}'::pg_catalog.int8[]
$$;

GRANT SELECT ON public.s69_accounts, public.s69_notes TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s69_except_unread_arm(), public.s69_except_real_param(real), public.s69_except_same_type(),
  public.s69_varbits_to_statuses(bit varying[]),
  public.s69_except_array_marker(), public.s69_except_array_marker_same_type(),
  public.s69_case_to_statuses(), public.s69_case_to_varbits(),
  public.s69_using_converted_rid(),
  public.s69_values_user_types(), public.s69_union_user_types(),
  public.s69_union_array_widening_non_null()
TO anon, authenticated, service_role;
