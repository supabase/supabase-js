-- Eighteenth conformance round of the routine descriptor and the refusal certifier (`s96_*`).
-- A foreign key proves that a join or an embed finds its row only where the equality it checks the pair with
-- (`pg_constraint.conpfeqop`) is the `pg_catalog` operator of the two columns' declared types: the ordinary `=` PostgREST
-- joins with is then the key's. The tables of migrations 94 and 95 are the data where they are enough.

-- ---- a `text` key checked by `bpchar` equality (an index of the referenced column with a non-default operator class)
-- `bpchar_ops` is binary compatible with `text`, so PostgreSQL accepts the key: it ignores trailing blanks, and the
-- parent 'A' is the one the child 'A ' names. The ordinary join of the two `text` columns tells 'A ' from 'A'
CREATE TABLE public.s96_ops_parent (
  id pg_catalog.text NOT NULL,
  label pg_catalog.text NOT NULL
);
CREATE UNIQUE INDEX s96_ops_parent_id ON public.s96_ops_parent (id pg_catalog.bpchar_ops);
CREATE TABLE public.s96_ops_child (
  parent_id pg_catalog.text NOT NULL REFERENCES public.s96_ops_parent (id)
);
-- the rows of the query around the correlated difference
CREATE TABLE public.s96_ops_other (
  parent_id pg_catalog.text NOT NULL
);
INSERT INTO public.s96_ops_parent (id, label) VALUES ('A', 'one');
INSERT INTO public.s96_ops_child (parent_id) VALUES ('A ');
INSERT INTO public.s96_ops_other (parent_id) VALUES ('A');

-- the difference leaves 'A ' (the left arm keeps its stored origin), which finds no parent
CREATE FUNCTION public.s96_ops_except_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s96_ops_other AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s96_ops_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
  LEFT JOIN public.s96_ops_parent AS p ON fk.parent_id = p.id
$$;

CREATE FUNCTION public.s96_ops_except_children() RETURNS SETOF public.s96_ops_child
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT fk.parent_id
  FROM public.s96_ops_other AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s96_ops_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
$$;

-- ---- the embed of a table and of a view over it, and under another embed
-- `s94_text_child` (migration 94) is a `text` key of a `char(1)` column: its equality is `bpchar`'s
CREATE TABLE public.s96_nest_root (
  id pg_catalog.int4 PRIMARY KEY
);
CREATE TABLE public.s96_nest_child (
  root_id pg_catalog.int4 NOT NULL REFERENCES public.s96_nest_root (id),
  parent_id pg_catalog.text NOT NULL REFERENCES public.s94_char_parent (id)
);
INSERT INTO public.s96_nest_root (id) VALUES (1);
INSERT INTO public.s96_nest_child (root_id, parent_id) VALUES (1, 'A ');

CREATE VIEW public.s96_text_child_view AS
SELECT parent_id FROM public.s94_text_child;
CREATE VIEW public.s96_text_child_renamed AS
SELECT parent_id AS pid FROM public.s94_text_child;

-- ---- a `varchar` key is checked by `text` equality, no operator of `varchar` itself
CREATE TABLE public.s96_vc_parent (
  id pg_catalog.varchar PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s96_vc_child (
  parent_id pg_catalog.varchar NOT NULL REFERENCES public.s96_vc_parent (id)
);
CREATE TABLE public.s96_vc_other (
  parent_id pg_catalog.varchar NOT NULL
);
INSERT INTO public.s96_vc_parent (id, label) VALUES ('A', 'one');
INSERT INTO public.s96_vc_child (parent_id) VALUES ('A');
INSERT INTO public.s96_vc_other (parent_id) VALUES ('B');

CREATE FUNCTION public.s96_vc_except_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s96_vc_other AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s96_vc_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
  LEFT JOIN public.s96_vc_parent AS p ON fk.parent_id = p.id
$$;

CREATE FUNCTION public.s96_vc_except_children() RETURNS SETOF public.s96_vc_child
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT fk.parent_id
  FROM public.s96_vc_other AS c
  CROSS JOIN LATERAL (
    WITH k AS (
      SELECT d.parent_id FROM public.s96_vc_child AS d
      EXCEPT SELECT c.parent_id
    )
    SELECT k.parent_id FROM k
  ) AS fk
$$;

-- ---- the controls: `bigint` and `text` keys of the same type on both sides, which every proof keeps
CREATE TABLE public.s96_big_parent (
  id pg_catalog.int8 PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s96_big_child (
  parent_id pg_catalog.int8 NOT NULL REFERENCES public.s96_big_parent (id)
);
INSERT INTO public.s96_big_parent (id, label) VALUES (1, 'one'), (2, 'two');
INSERT INTO public.s96_big_child (parent_id) VALUES (1), (2);

CREATE FUNCTION public.s96_big_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s96_big_child AS c
  LEFT JOIN public.s96_big_parent AS p ON c.parent_id = p.id
$$;

CREATE FUNCTION public.s96_big_children() RETURNS SETOF public.s96_big_child
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.parent_id FROM public.s96_big_child AS c
$$;

CREATE VIEW public.s96_big_child_view AS
SELECT parent_id FROM public.s96_big_child;
CREATE VIEW public.s96_same_child_renamed AS
SELECT parent_id AS pid FROM public.s95_same_child;
