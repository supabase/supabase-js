-- Overloads of one function told apart by an argument type of the same name in another schema, and the rows of a
-- function whose field a file declares directly.

-- a table named after a builtin type: `s27_personal.jsonb` is not `jsonb`
CREATE SCHEMA s27_personal;

CREATE TABLE s27_personal.jsonb (
  id bigint PRIMARY KEY
);

CREATE TABLE public.s27_items (
  id bigint PRIMARY KEY,
  label text NOT NULL,
  note text
);

INSERT INTO public.s27_items (id, label, note) VALUES (1, 'first', 'a');

-- two overloads of one name: the body of the first (SQL over stored columns) is traced, the body of the second
-- (PL/pgSQL) is not and returns rows of nulls. The row type of the first is `s27_personal.jsonb`, the second's `jsonb`:
-- found by the type's name alone, the traced body would speak for the overload it is not the body of
CREATE FUNCTION public.s27_f(s27_personal.jsonb)
RETURNS SETOF public.s27_items LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s27_items;
$$;

CREATE FUNCTION public.s27_f(jsonb)
RETURNS SETOF public.s27_items LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY SELECT 1::bigint, NULL::text, NULL::text;
END;
$$;

-- the control: a single SQL overload of a builtin type, traced
CREATE FUNCTION public.s27_g(jsonb)
RETURNS SETOF public.s27_items LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s27_items;
$$;

-- fields of the rows of a traced SQL function that nothing stored proves: an aggregate over no row is NULL, a computed
-- value is NULL for a NULL operand
CREATE FUNCTION public.s27_last_id()
RETURNS TABLE (last_id bigint) LANGUAGE sql STABLE AS $$
  SELECT max(id) FROM public.s27_items;
$$;

CREATE FUNCTION public.s27_notes()
RETURNS TABLE (id bigint, note_label text) LANGUAGE sql STABLE AS $$
  SELECT id, note || '!' FROM public.s27_items;
$$;

-- one composite, not a set: a call that finds no row returns a row of nulls
CREATE FUNCTION public.s27_one()
RETURNS public.s27_items LANGUAGE sql STABLE AS $$
  SELECT * FROM public.s27_items ORDER BY id LIMIT 1;
$$;

GRANT USAGE ON SCHEMA s27_personal TO anon, authenticated, service_role;
GRANT ALL ON public.s27_items TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s27_f(s27_personal.jsonb), public.s27_f(jsonb), public.s27_g(jsonb),
  public.s27_last_id(), public.s27_notes(), public.s27_one() TO anon, authenticated, service_role;
