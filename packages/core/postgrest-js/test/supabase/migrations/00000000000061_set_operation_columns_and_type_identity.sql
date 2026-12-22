-- What the columns of a set operation say of their NULLs, and when two types are the same one, as PostgreSQL does it: an
-- EXCEPT whose left arm reaches the common type through a cast function that is called for NULL, an EXCEPT that removes the
-- grand total of a grouping, a cast of an array to its own type, a cast to an array type the catalog does not tell of, an
-- INTERSECT of an untyped NULL, and two casts that reach a type by another path.
-- The rows of this migration are the ids 10160-10169: 10160-10162 (s61_items).
-- `public.bytea` and `public.s59_status_of_bytea` (the implicit cast to `public.user_status`, which is called for NULL as
-- well, and returns a value) are those of migrations 57 and 59, `public.s57_tag` is the domain of migration 57, and
-- `public.s50_private_values` has the domain `s50_private.label_value` of migration 50, whose array type no relation holds.

CREATE TABLE public.s61_items (
  id bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  status public.user_status,
  name text
);
INSERT INTO public.s61_items (id, account_id, status, name) VALUES
  (10160, 1, 'ONLINE', 'a'), (10161, 1, NULL, NULL), (10162, 2, 'OFFLINE', 'c');

-- ---- an EXCEPT keeps what its left arm says of a column only where the arm reaches the common type as it is
-- `r` is the marker and the id of the items with a status: the item without one has none, so the join gives it NULL for both.
-- The cast function turns every marker (NULL too) into `ONLINE`, which the filter takes as a marker the join matched, and the
-- EXCEPT removes the row of the first item only: two rows, the id of one is NULL
CREATE FUNCTION public.s61_except_converting_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.marker, r.id
    FROM public.s61_items i
    LEFT JOIN (SELECT 'a'::public.bytea AS marker, m.id FROM public.s61_items m WHERE m.status IS NOT NULL) r ON r.id = i.id
    EXCEPT SELECT 'ONLINE'::public.user_status, 10160::bigint
  )
  SELECT id AS k FROM j WHERE marker IS NOT NULL
$$;

-- the control: the arms are of one type, and a marker that is not NULL is one the join matched: one row, with an id
CREATE FUNCTION public.s61_except_matching_marker() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH j AS MATERIALIZED (
    SELECT r.marker, r.id
    FROM public.s61_items i
    LEFT JOIN (SELECT 'a'::public.bytea AS marker, m.id FROM public.s61_items m WHERE m.status IS NOT NULL) r ON r.id = i.id
    EXCEPT SELECT 'a'::public.bytea, 10160::bigint
  )
  SELECT id AS k FROM j WHERE marker IS NOT NULL
$$;

-- ---- an EXCEPT carries no omission of a grouping set from its left arm
-- the right arm is the grand total of the grouping, so it removes the only row that has both columns NULL: three rows, none NULL
CREATE FUNCTION public.s61_except_grand_total() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s61_items s GROUP BY GROUPING SETS ((s.id, s.account_id), ())
  )
  SELECT coalesce(u.id, u.account_id) AS k
  FROM (SELECT id, account_id FROM g EXCEPT SELECT NULL::bigint, NULL::bigint) u
$$;

CREATE FUNCTION public.s61_except_grand_total_case() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s61_items s GROUP BY GROUPING SETS ((s.id, s.account_id), ())
  )
  SELECT CASE u.id WHEN 10160 THEN u.id ELSE u.account_id END AS k
  FROM (SELECT id, account_id FROM g EXCEPT SELECT NULL::bigint, NULL::bigint) u
$$;

-- the control: the right arm has no row of NULLs, so the grand total stays and the CASE gives it the `account_id` that is NULL
-- in it: four rows, one NULL
CREATE FUNCTION public.s61_except_grand_total_remains() RETURNS TABLE (k bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH g AS MATERIALIZED (
    SELECT s.id, s.account_id, count(*) AS n FROM public.s61_items s GROUP BY GROUPING SETS ((s.id, s.account_id), ())
  )
  SELECT CASE u.id WHEN 10160 THEN u.id ELSE u.account_id END AS k
  FROM (SELECT id, account_id FROM g EXCEPT SELECT 1::bigint, 1::bigint) u
$$;

-- ---- a cast of an array to its own type is no conversion
-- `_s57_tag` is `s57_tag[]`: the cast is the identity, and the NULL the ROLLUP makes of the grand total is the NULL of `k`
CREATE FUNCTION public.s61_array_identity_cast() RETURNS TABLE (k public.s57_tag[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH a AS MATERIALIZED (SELECT '{}'::public._s57_tag AS x),
       g AS MATERIALIZED (SELECT x FROM a GROUP BY ROLLUP (x))
  SELECT x::public._s57_tag AS k FROM g
$$;

-- the control: nothing makes the array NULL
CREATE FUNCTION public.s61_array_identity_cast_covered() RETURNS TABLE (k public.s57_tag[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH a AS MATERIALIZED (SELECT '{}'::public._s57_tag AS x),
       g AS MATERIALIZED (SELECT x FROM a GROUP BY x)
  SELECT x::public._s57_tag AS k FROM g
$$;

-- ---- an array type the catalog does not tell of may be the array of the element, which the cast is the identity for
-- `_label_value` is `s50_private.label_value[]`, the type `array_agg` returns for the domain: `missing` is the grouped
-- expression (twice, once through the identity cast) and is in every set, so it is never NULL: two rows, none NULL
CREATE FUNCTION public.s61_unlisted_array_name() RETURNS TABLE (missing boolean, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH s AS MATERIALIZED (SELECT array_agg(v.label) AS x FROM public.s50_private_values v GROUP BY v.id)
  SELECT x IS NULL AS missing, count(*) AS n FROM s GROUP BY (x::s50_private._label_value IS NULL), ROLLUP (x IS NULL)
$$;

-- ---- an INTERSECT resolves the type of an untyped NULL with the type of the other arm
-- the NULL is the array of the other arm, and the arms have it in common: one row, NULL
CREATE FUNCTION public.s61_intersect_untyped_null() RETURNS TABLE (k public.s57_tag[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL AS k INTERSECT SELECT NULL::public.s57_tag[]
$$;

-- the control: the left arm is a value, which the right one has next to its NULL: one row, no NULL
CREATE FUNCTION public.s61_intersect_untyped_value() RETURNS TABLE (k public.s57_tag[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT '{x}' AS k INTERSECT SELECT v.x FROM (VALUES ('{x}'::public.s57_tag[]), (NULL)) v(x)
$$;

-- ---- two casts that reach a type by different paths are two expressions, the one path the function supplies is not
-- `sin` takes `float8`: `id::float8` and `id::numeric::float8` are two conversions of the id, so the grouped expression is
-- another one than the selected one, and the rows of the grand total have no `k`: six rows, three NULL
CREATE FUNCTION public.s61_function_cast_path_differs() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT sin(t.id::numeric::float8) AS k, count(*) AS n
  FROM public.s61_items t GROUP BY sin(t.id::float8), ROLLUP (sin(t.id::numeric::float8))
$$;

-- the control: the grouped expression leaves the conversion of `numeric` to `float8` to `sin`, which makes the same one the
-- selected expression writes: the same expression, in every set, and six rows, none NULL
CREATE FUNCTION public.s61_function_cast_path_supplied() RETURNS TABLE (k float8, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT sin(t.id::numeric::float8) AS k, count(*) AS n
  FROM public.s61_items t GROUP BY sin(t.id::numeric), ROLLUP (sin(t.id::numeric::float8))
$$;

GRANT SELECT ON public.s61_items TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s61_except_converting_marker(), public.s61_except_matching_marker(),
  public.s61_except_grand_total(), public.s61_except_grand_total_case(), public.s61_except_grand_total_remains(),
  public.s61_array_identity_cast(), public.s61_array_identity_cast_covered(),
  public.s61_unlisted_array_name(),
  public.s61_intersect_untyped_null(), public.s61_intersect_untyped_value(),
  public.s61_function_cast_path_differs(), public.s61_function_cast_path_supplied()
TO anon, authenticated, service_role;
