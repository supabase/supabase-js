-- Seventeenth conformance round of the routine descriptor and the refusal certifier (`s95_*`).
-- A foreign key proves a match only where its two columns are of one built-in type, whatever the body that reads them is:
-- a correlated set difference keeps the stored origin of its left arm, and the join after it is no more the key's than a
-- plain one. The tables of migrations 73 and 94 are the data.

-- ---- the embed of the rows of a function: `char(1)` key of a `text` column
-- `s94_same_child` holds 'A' and `s94_text_child` holds 'A ': the left arm of the difference keeps 'A ', which is no
-- `s94_char_parent` row for the `text` equality PostgREST joins with
CREATE FUNCTION public.s95_except_text_children() RETURNS SETOF public.s94_text_child
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT fk.parent_id
  FROM public.s94_same_child AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s94_text_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
$$;

-- the control: both columns are `text`, so the key finds the parent of every row
CREATE TABLE public.s95_same_parent (
  id pg_catalog.text PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s95_same_child (
  parent_id pg_catalog.text NOT NULL REFERENCES public.s95_same_parent (id)
);
INSERT INTO public.s95_same_parent (id, label) VALUES ('A', 'one'), ('B', 'two');
INSERT INTO public.s95_same_child (parent_id) VALUES ('A'), ('B');

CREATE FUNCTION public.s95_except_same_children() RETURNS SETOF public.s95_same_child
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT fk.parent_id
  FROM public.s95_same_child AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s95_same_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
$$;

-- ---- the key a declaration about a stored column makes up
-- `s73_children.parent_id` can be NULL. The difference leaves the NULL for the child of parent 1 (no parent: label NULL)
-- and the parent 1 for the child with no parent (label 'one'). A declaration that `s73_parent.label` is never NULL is
-- valid and removes the NULL of the column, not the one of the join
CREATE FUNCTION public.s95_except_s73_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s73_children AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id AS id FROM public.s73_children AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.id FROM k
  ) AS fk
  LEFT JOIN public.s73_parent AS p ON fk.id = p.id
$$;

-- the control: the key is NOT NULL and its two columns are one built-in type, so the join finds a parent for every row
CREATE FUNCTION public.s95_except_same_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s95_same_child AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id AS id FROM public.s95_same_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.id FROM k
  ) AS fk
  LEFT JOIN public.s95_same_parent AS p ON fk.id = p.id
$$;

-- ---- a type with an equality of its own: `citext`
-- The key compares case-insensitively (the default operator class of the type), a join of a function whose search path
-- does not reach the extension's schema compares the two as `text`. The parent 'A' is the one the child 'a' names
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA extensions;
CREATE TABLE public.s95_ci_parent (
  id extensions.citext PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s95_ci_child (
  parent_id extensions.citext NOT NULL REFERENCES public.s95_ci_parent (id)
);
INSERT INTO public.s95_ci_parent (id, label) VALUES ('A', 'one'), ('B', 'two');
INSERT INTO public.s95_ci_child (parent_id) VALUES ('a'), ('B');

CREATE FUNCTION public.s95_ci_except_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s95_ci_child AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id AS id FROM public.s95_ci_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.id FROM k
  ) AS fk
  LEFT JOIN public.s95_ci_parent AS p ON fk.id = p.id
$$;

CREATE FUNCTION public.s95_ci_direct_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s95_ci_child AS c
  LEFT JOIN public.s95_ci_parent AS p ON c.parent_id = p.id
$$;
