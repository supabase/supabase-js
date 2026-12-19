-- Sixteenth conformance round of the routine descriptor and the refusal certifier (`s94_*`).
-- A foreign key proves a join only where its equality is the join's, and a CTE that reads a column of the query around it
-- gives the join no key to prove.

-- ---- a foreign key between two types compares them with one equality, and the join with another
-- `char(1)` = `char(1)` ignores the trailing spaces, so the key accepts the child 'A ' for the parent 'A'. The join of a `text`
-- column to the `char(1)` one resolves to `text` equality, which tells 'A ' from 'A': the child finds no parent
CREATE TABLE public.s94_char_parent (
  id pg_catalog.bpchar(1) PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s94_text_child (
  parent_id pg_catalog.text NOT NULL REFERENCES public.s94_char_parent (id)
);
INSERT INTO public.s94_char_parent (id, label) VALUES ('A', 'one');
INSERT INTO public.s94_text_child (parent_id) VALUES ('A ');

-- the key reaches the join through a CTE that reads a column of the query around it
CREATE FUNCTION public.s94_cte_char_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s94_text_child AS c
  CROSS JOIN LATERAL (
    WITH k AS (SELECT c.parent_id AS id)
    SELECT k.id FROM k
  ) AS fk
  LEFT JOIN public.s94_char_parent AS p ON fk.id = p.id
$$;

-- the key reaches the join directly
CREATE FUNCTION public.s94_direct_char_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s94_text_child AS c
  LEFT JOIN public.s94_char_parent AS p ON c.parent_id = p.id
$$;

-- the control: the same type on both sides, so the key's equality is the join's and every child finds its parent
CREATE TABLE public.s94_same_parent (
  id pg_catalog.text PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s94_same_child (
  parent_id pg_catalog.text NOT NULL REFERENCES public.s94_same_parent (id)
);
INSERT INTO public.s94_same_parent (id, label) VALUES ('A', 'one');
INSERT INTO public.s94_same_child (parent_id) VALUES ('A');

CREATE FUNCTION public.s94_same_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s94_same_child AS c
  LEFT JOIN public.s94_same_parent AS p ON c.parent_id = p.id
$$;

-- ---- a declaration about one stored column is no declaration about the join of another, through a CTE too
-- `s73_children.parent_id` can be NULL, and the CTE still gives that child one row with a NULL `id`: the left join finds
-- no parent and the label is NULL. A declaration that `s73_parent.label` is never NULL is valid, and removes the NULL of
-- the column, not that of the join
CREATE FUNCTION public.s94_cte_s73_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s73_children AS c
  CROSS JOIN LATERAL (
    WITH k AS (SELECT c.parent_id AS id)
    SELECT k.id FROM k
  ) AS fk
  LEFT JOIN public.s73_parent AS p ON fk.id = p.id
$$;
