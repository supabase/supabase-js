-- Nineteenth conformance round of the routine descriptor (`s97_*`).
-- A foreign key proves that a join or an embed finds its row only where both of its columns have one type and the key checks
-- every pair with the `pg_catalog` equality of it (`pg_constraint.conpfeqop` is PK = FK, both operands that type): a key
-- between two types proves nothing, `int4` to `int8` included (a precision loss: the integer equalities would be sound, a
-- `timestamp` to `timestamptz` one reads the time zone of the session).

-- ---- an `int4` column that references an `int8` one
CREATE TABLE public.s97_big_parent (
  id pg_catalog.int8 PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s97_small_child (
  parent_id pg_catalog.int4 NOT NULL REFERENCES public.s97_big_parent (id)
);
INSERT INTO public.s97_big_parent (id, label) VALUES (1, 'one');
INSERT INTO public.s97_small_child (parent_id) VALUES (1);

CREATE FUNCTION public.s97_small_label() RETURNS TABLE (label pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.label
  FROM public.s97_small_child AS c
  LEFT JOIN public.s97_big_parent AS p ON c.parent_id = p.id
$$;

-- ---- an `int8` column that references an `int4` one
CREATE TABLE public.s97_small_parent (
  id pg_catalog.int4 PRIMARY KEY,
  label pg_catalog.text NOT NULL
);
CREATE TABLE public.s97_big_child (
  parent_id pg_catalog.int8 NOT NULL REFERENCES public.s97_small_parent (id)
);
INSERT INTO public.s97_small_parent (id, label) VALUES (1, 'one');
INSERT INTO public.s97_big_child (parent_id) VALUES (1);
