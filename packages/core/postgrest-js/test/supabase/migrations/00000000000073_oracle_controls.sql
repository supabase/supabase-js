-- Controls for three defects of the NULL tracer that no earlier migration shows with executed rows. Each has the function
-- that reproduces it, with the rows PostgreSQL returns, and the control that must stay as it is when the defect is fixed.
-- Object prefix `s73_`. The operator is the migration's own, in a schema that only the functions that name it reach.

-- ---- F1: `IS DISTINCT FROM` is not true or false for every operand
-- It calls the equality operator of the two types, and a NULL that operator returns for two values that are not NULL is the
-- NULL of the expression (execExprInterp.c, EEOP_DISTINCT: the result is NULL where the function returned NULL). The
-- operator is no STRICT function, so it is called for any operand and says NULL for every pair.
CREATE SCHEMA s73_ops;
CREATE TYPE s73_ops.tag AS ENUM ('a', 'b');

CREATE FUNCTION s73_ops.tag_eq(s73_ops.tag, s73_ops.tag) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.bool $$;
CREATE OPERATOR s73_ops.= (
  LEFTARG = s73_ops.tag, RIGHTARG = s73_ops.tag, FUNCTION = s73_ops.tag_eq
);

-- the only row has no NULL operand, and its `differs` is NULL
CREATE FUNCTION public.s73_distinct_user_equality() RETURNS TABLE (differs boolean)
LANGUAGE sql STABLE SET search_path = s73_ops, pg_catalog AS $$
  SELECT v.a IS DISTINCT FROM v.b
  FROM (VALUES ('a'::s73_ops.tag, 'a'::s73_ops.tag)) v(a, b)
$$;

-- the control: the same query with the builtin operators is true or false whatever the operands
CREATE FUNCTION public.s73_distinct_builtin() RETURNS TABLE (differs boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.a IS DISTINCT FROM v.b
  FROM (VALUES ('a'::pg_catalog.text, 'a'::pg_catalog.text)) v(a, b)
$$;

-- ---- F2: a declaration about one stored column is no declaration about the join of another
-- `s73_children.parent_id` can be NULL (a NULL key is legal: ri_triggers.c skips the check), so the left join finds no
-- parent for the second child and its label is NULL. `s73_parent.label` can be NULL as well, and a declaration that it
-- never is (the data of the application says so) is valid: it removes the NULL of the column, not that of the join.
CREATE TABLE public.s73_parent (
  id bigint PRIMARY KEY,
  label text
);
CREATE TABLE public.s73_children (
  id bigint PRIMARY KEY,
  parent_id bigint REFERENCES public.s73_parent (id)
);
INSERT INTO public.s73_parent (id, label) VALUES (1, 'one');
INSERT INTO public.s73_children (id, parent_id) VALUES (1, 1), (2, NULL);

CREATE FUNCTION public.s73_child_labels() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label FROM public.s73_children c LEFT JOIN public.s73_parent p ON c.parent_id = p.id
$$;

-- the control: the key is NOT NULL, the join finds a parent for every child, and the label is NULL only where the stored
-- column is, so the same declaration removes the NULL of this function
CREATE TABLE public.s73_required_children (
  id bigint PRIMARY KEY,
  parent_id bigint NOT NULL REFERENCES public.s73_parent (id)
);
INSERT INTO public.s73_required_children (id, parent_id) VALUES (1, 1), (2, 1);

CREATE FUNCTION public.s73_required_child_labels() RETURNS TABLE (label text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label FROM public.s73_required_children c LEFT JOIN public.s73_parent p ON c.parent_id = p.id
$$;

-- ---- F4: a scalar SQL function returns the first row of its query, whatever the others hold
-- the second row is NULL, and the function is never called for it (functions.c fetches one row of a function that does
-- not return a set): `1` is what it returns
CREATE FUNCTION public.s73_scalar_first_row() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT x FROM (VALUES (1), (NULL::pg_catalog.int4)) v(x) ORDER BY x NULLS LAST
$$;

-- the controls: the NULL is the first row, and the same query as a set holds the NULL row
CREATE FUNCTION public.s73_scalar_first_null() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT x FROM (VALUES (1), (NULL::pg_catalog.int4)) v(x) ORDER BY x NULLS FIRST
$$;

CREATE FUNCTION public.s73_table_all_rows() RETURNS TABLE (x integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.x FROM (VALUES (1), (NULL::pg_catalog.int4)) v(x) ORDER BY v.x NULLS LAST
$$;

GRANT SELECT ON public.s73_parent, public.s73_children, public.s73_required_children
  TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA s73_ops TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s73_distinct_user_equality(), public.s73_distinct_builtin(),
  public.s73_child_labels(), public.s73_required_child_labels(),
  public.s73_scalar_first_row(), public.s73_scalar_first_null(), public.s73_table_all_rows()
  TO anon, authenticated, service_role;
