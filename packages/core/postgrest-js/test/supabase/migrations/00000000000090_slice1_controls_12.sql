-- Controls of the refusal certifier, the only producer of the NULL a query makes (`src/tracer/refusal.ts`). Object prefix
-- `s90_`. A certificate is given only to a statement of literals the grammar recognizes as a whole, read the way the
-- function's consumer reads it; each control pairs a statement the certifier tells with one it leaves alone, a valid
-- declaration or a missed refusal.

-- ---- the grammar: literals, alone, in a VALUES list, in a UNION ALL, behind one derived table or one WITH query
-- a set function reads every row, so the NULL row is the call's
CREATE FUNCTION public.s90_union_literals() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1 UNION ALL SELECT NULL::pg_catalog.int4
$$;

CREATE FUNCTION public.s90_values_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  VALUES ('a'::pg_catalog.text), (NULL)
$$;

CREATE FUNCTION public.s90_derived_null() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.v FROM (SELECT 1 AS v UNION ALL SELECT NULL::pg_catalog.int4) d
$$;

CREATE FUNCTION public.s90_cte_null() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH c AS (SELECT NULL::pg_catalog.int4 AS v) SELECT v FROM c
$$;

CREATE FUNCTION public.s90_ordered_null() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.v FROM (VALUES (2), (NULL::pg_catalog.int4), (1)) t(v) ORDER BY t.v
$$;

-- the controls: the same wrappers over no row. The query returns nothing, so no call returns a NULL and the declaration
-- that the column is never NULL is valid
CREATE FUNCTION public.s90_derived_filtered() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.v FROM (SELECT NULL::pg_catalog.int4 AS v) d WHERE false
$$;

CREATE FUNCTION public.s90_cte_limited() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH c AS (SELECT NULL::pg_catalog.int4 AS v LIMIT 0) SELECT v FROM c
$$;

-- the controls: a type the certifier does not read. The conversion of the NULL to a domain that is NOT NULL raises, and a
-- call that raises returns no NULL
CREATE DOMAIN public.s90_required AS pg_catalog.text NOT NULL;
CREATE FUNCTION public.s90_domain_cast() RETURNS TABLE (v public.s90_required)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_required
$$;

-- a join the certifier does not read: every row of the child matches itself through the scan of its parent, which
-- `public.inh_archived_projects` inherits, and no key says so. The tracer cannot prove it either, so the column is nullable
-- and the declaration that it is not is valid
CREATE FUNCTION public.s90_inherited_join() RETURNS TABLE (name pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.name
  FROM public.inh_archived_projects c
  LEFT JOIN public.inh_projects p ON p.id = c.id
$$;

-- ---- what the consumer reads
-- the rows of a set are all returned: the NULL row refuses
CREATE FUNCTION public.s90_set_rows() RETURNS SETOF pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1 UNION ALL SELECT NULL::pg_catalog.int4
$$;

-- a scalar function returns the first row of its query, and without an ORDER BY which row that is not guaranteed: the
-- result is `1` or NULL, so a declaration over it is neither refused nor true (a withheld certificate, not a control)
CREATE FUNCTION public.s90_scalar_rows() RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1 UNION ALL SELECT NULL::pg_catalog.int4
$$;

-- a scalar function over exactly one row, which is NULL: the call's
CREATE FUNCTION public.s90_scalar_one_row() RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4
$$;

-- the control: the sort puts the NULL last, so the first row is `1`
CREATE FUNCTION public.s90_scalar_ordered() RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v FROM (VALUES (NULL::pg_catalog.int4), (1)) t(v) ORDER BY v
$$;

-- a row type of two attributes
CREATE TYPE public.s90_pair AS (a pg_catalog.int4, b pg_catalog.text);

-- the first row is `(1, x)`: the NULL attribute is in the second
CREATE FUNCTION public.s90_pair_ordered() RETURNS public.s90_pair
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT t.a, t.b FROM (VALUES (2, NULL::pg_catalog.text), (1, 'x'::pg_catalog.text)) t(a, b) ORDER BY t.a
$$;

-- a single composite that is one row of the literals: the NULL attribute is its first row's
CREATE FUNCTION public.s90_pair_one_row() RETURNS public.s90_pair
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4, 'x'::pg_catalog.text
$$;

-- ---- a whole datum that is NULL: PostgreSQL expands it to a row of NULLs
-- the row type of a table, which the catalog the tracer reads lists with its attributes
CREATE TABLE public.s90_box (id pg_catalog.int4, label pg_catalog.text);

CREATE FUNCTION public.s90_null_box() RETURNS public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;

CREATE FUNCTION public.s90_null_boxes() RETURNS SETOF public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;

CREATE FUNCTION public.s90_null_box_table() RETURNS TABLE (id pg_catalog.int4, label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;

-- the control: the datum is behind a filter no row passes, so the set is empty
CREATE FUNCTION public.s90_no_boxes() RETURNS SETOF public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box WHERE false
$$;

-- a composite type made with CREATE TYPE: the catalog the tracer reads does not list it, so its attributes are not
-- positively known and the NULL datum has no certificate (a missed refusal)
CREATE FUNCTION public.s90_null_pair() RETURNS public.s90_pair
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_pair
$$;

CREATE FUNCTION public.s90_null_pairs() RETURNS SETOF public.s90_pair
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_pair
$$;

CREATE FUNCTION public.s90_null_pair_table() RETURNS TABLE (a pg_catalog.int4, b pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_pair
$$;

-- a row type of one attribute: the one column of the body is the datum or its attribute, which the certifier leaves alone
CREATE TYPE public.s90_solo AS (a pg_catalog.int4);
CREATE FUNCTION public.s90_null_solos() RETURNS SETOF public.s90_solo
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_solo
$$;

-- ---- the proof side does not depend on the refusal
-- `r` is the one row of its subquery whatever `i` is, and the tracer does not know it: `r.tag` is a stored nullable
-- column, so a row it is not NULL in is one where the join matched, and `r.id` is recovered with it
CREATE FUNCTION public.s90_lateral_recovered() RETURNS TABLE (id pg_catalog.int4, maybe pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.id, r.maybe
  FROM public.s74_item i
  LEFT JOIN LATERAL (SELECT i.id, i.tag, NULLIF(i.id, 1) AS maybe) r ON r.id = i.id
  WHERE r.tag IS NOT NULL
$$;

-- the control: no filter, so the join may not have matched
CREATE FUNCTION public.s90_lateral_unfiltered() RETURNS TABLE (id pg_catalog.int4, maybe pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.id, r.maybe
  FROM public.s74_item i
  LEFT JOIN LATERAL (SELECT i.id, i.tag, NULLIF(i.id, 1) AS maybe) r ON r.id = i.id
$$;

-- two instances of one CTE are two relations: the filter on `x` proves `x` matched and says nothing of `y`, which no
-- row of `c` matches, so `y.id` is NULL in the one row returned
CREATE FUNCTION public.s90_cte_instances() RETURNS TABLE (xid pg_catalog.int4, yid pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH c AS (SELECT i.id, i.tag FROM public.s74_item i)
  SELECT x.id, y.id
  FROM public.s74_owner o
  LEFT JOIN c x ON x.id = o.id
  LEFT JOIN c y ON y.id = o.id + 10
  WHERE x.tag IS NOT NULL
$$;

-- a conversion that may return NULL for a value is no recovery of the join that made it: the matched row has a NULL `t`
CREATE FUNCTION public.s90_conversion_barrier() RETURNS TABLE (id pg_catalog.int4, t pg_catalog.time)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.id, j.t
  FROM (
    SELECT r.id, r.t::pg_catalog.time AS t
    FROM (VALUES (1), (2)) l(n)
    LEFT JOIN (VALUES (1, 'infinity'::pg_catalog.timestamptz)) r(id, t) ON r.id = l.n
  ) j
  WHERE j.id IS NOT NULL
$$;

-- ---- what a declaration over the rows of a view, a computed relationship and a missed refusal does
-- a view that is the literals: the NULL of its rows is the query's
CREATE VIEW public.s90_literal_view AS
  SELECT 1 AS id, 'x'::pg_catalog.text AS label
  UNION ALL
  SELECT 2, NULL::pg_catalog.text;

-- the control: a view of a join, which the certifier leaves alone, whose declaration is accepted and applied
CREATE VIEW public.s90_missed_view AS
  SELECT o.id, i.tag AS label
  FROM public.s74_owner o
  LEFT JOIN public.s74_item i ON i.owner_id = o.id AND i.tag IS NULL;

-- a set whose NULL no certificate tells: one row of a NULL from a relation. The declaration that its column is never NULL
-- is accepted and narrows every type the column is printed in, true of no call
CREATE FUNCTION public.s90_missed_set() RETURNS TABLE (v pg_catalog.int4)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::pg_catalog.int4 FROM (SELECT 1) q
$$;

-- the rows a computed relationship returns, from a function that makes a whole row of NULLs
CREATE FUNCTION public.s90_boxes(o public.s74_owner) RETURNS SETOF public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box
$$;

-- the control: the same rows, behind a relation the certifier does not read
CREATE FUNCTION public.s90_boxes_missed(o public.s74_owner) RETURNS SETOF public.s90_box
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s90_box FROM public.s74_owner w WHERE w.id = o.id
$$;

GRANT SELECT ON public.s90_literal_view, public.s90_missed_view, public.s90_box
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s90_union_literals(), public.s90_values_null(), public.s90_derived_null(), public.s90_cte_null(),
  public.s90_ordered_null(), public.s90_derived_filtered(), public.s90_cte_limited(), public.s90_domain_cast(),
  public.s90_inherited_join(), public.s90_set_rows(), public.s90_scalar_rows(), public.s90_scalar_one_row(),
  public.s90_scalar_ordered(), public.s90_pair_ordered(), public.s90_pair_one_row(), public.s90_null_box(),
  public.s90_null_boxes(), public.s90_null_box_table(), public.s90_no_boxes(), public.s90_null_pair(),
  public.s90_null_pairs(), public.s90_null_pair_table(), public.s90_null_solos(),
  public.s90_lateral_recovered(), public.s90_lateral_unfiltered(), public.s90_cte_instances(),
  public.s90_conversion_barrier(), public.s90_missed_set(), public.s90_boxes(public.s74_owner),
  public.s90_boxes_missed(public.s74_owner)
  TO anon, authenticated, service_role;
