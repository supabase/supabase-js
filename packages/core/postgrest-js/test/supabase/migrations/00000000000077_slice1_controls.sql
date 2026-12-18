-- Controls for two defects that the shared routine descriptor (migration 74) made reachable: a domain chain of any length
-- now lets a UNION settle on its common type, so what its arms prove (or make NULL) reaches the result. Each function has
-- the rows PostgreSQL returns, and the control that must stay as it is. Object prefix `s77_`. The operator and the type
-- of `s73_ops` and the domain chain `s74_t10` over `s74_deep` are the ones of migrations 73 and 74.

-- ---- `IS DISTINCT FROM` over a user equality operator behind a UNION
-- the second arm is NULL: the equality operator of `s73_ops` returns NULL for two values that are not NULL, and
-- `IS DISTINCT FROM` returns that NULL (execExprInterp.c, EEOP_DISTINCT). The first arm is a stored NOT NULL column of the
-- ten-link domain, which a UNION reads as its base type
CREATE FUNCTION public.s77_distinct_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = s73_ops, pg_catalog AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT ('a'::s73_ops.tag IS DISTINCT FROM 'a'::s73_ops.tag)::pg_catalog.text
$$;

-- the control: the builtin operators, whose `IS DISTINCT FROM` is true or false whatever the operands are
CREATE FUNCTION public.s77_distinct_builtin_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d
  UNION ALL
  SELECT ('a'::pg_catalog.text IS DISTINCT FROM 'a'::pg_catalog.text)::pg_catalog.text
$$;

-- the control: a type of the application whose equality is the builtin one (the search path reaches no operator `=` of
-- the application) is as true or false as any
CREATE FUNCTION public.s77_distinct_enum() RETURNS TABLE (differs boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'a'::s73_ops.tag IS DISTINCT FROM 'b'::s73_ops.tag
$$;

-- ---- a NULL arm that the ORDER BY and the LIMIT of the whole UNION leave out
-- the NULL arm sorts last and the LIMIT keeps the first row: `'x'` is the only row. A declaration that `v` is never NULL is
-- valid, and the same query without the LIMIT returns the NULL
CREATE FUNCTION public.s77_limited_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text ORDER BY 1 NULLS LAST LIMIT 1
$$;

-- the same with OFFSET, the NULL sorted first and skipped
CREATE FUNCTION public.s77_offset_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.text UNION ALL SELECT 'x'::public.s74_t10 ORDER BY 1 NULLS FIRST OFFSET 1
$$;

-- the same with FETCH
CREATE FUNCTION public.s77_fetch_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text
  ORDER BY 1 NULLS LAST FETCH FIRST 1 ROW ONLY
$$;

-- the control: the sort alone removes no row, so the NULL is returned and a declaration that `v` is never NULL is false
CREATE FUNCTION public.s77_ordered_union() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text ORDER BY 1 NULLS LAST
$$;

-- the control: the LIMIT keeps the NULL row, which is the one row returned
CREATE FUNCTION public.s77_limited_null_first() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'x'::public.s74_t10 UNION ALL SELECT NULL::pg_catalog.text ORDER BY 1 NULLS FIRST LIMIT 1
$$;

-- a VALUES list with a NULL row, and the NULL of an outer join, that the LIMIT leaves out the same way
CREATE FUNCTION public.s77_limited_values() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  VALUES ('x'::pg_catalog.text), (NULL::pg_catalog.text) ORDER BY 1 NULLS LAST LIMIT 1
$$;

CREATE FUNCTION public.s77_limited_outer_join() RETURNS TABLE (id integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.id FROM public.s74_owner o LEFT JOIN public.s74_item i ON i.owner_id = o.id ORDER BY i.id NULLS LAST LIMIT 1
$$;

GRANT EXECUTE ON FUNCTION
  public.s77_distinct_union(), public.s77_distinct_builtin_union(), public.s77_distinct_enum(),
  public.s77_limited_union(), public.s77_offset_union(), public.s77_fetch_union(), public.s77_ordered_union(),
  public.s77_limited_null_first(), public.s77_limited_values(), public.s77_limited_outer_join()
  TO anon, authenticated, service_role;
