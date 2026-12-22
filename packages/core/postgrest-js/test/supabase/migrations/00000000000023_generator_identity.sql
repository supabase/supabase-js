-- Fixtures of the generator's identity checks: overloads told apart by the schema of a row argument, and a relation
-- whose name needs quoting.

-- two overloads of one name, the same argument name, the row types of two tables of one name (`public.users`,
-- `personal.users`): the body of one is traced (SQL over a stored column), the other's is not (PL/pgSQL). Found by the
-- unqualified table name alone, the traced body would speak for the overload it is not the body of
CREATE FUNCTION public.s23_rows(p public.users)
RETURNS SETOF public.messages LANGUAGE sql STABLE AS $$
  SELECT * FROM public.messages WHERE username = p.username;
$$;

CREATE FUNCTION public.s23_rows(p personal.users)
RETURNS SETOF public.messages LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.messages WHERE username = p.username;
END;
$$;

GRANT EXECUTE ON FUNCTION public.s23_rows(public.users) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s23_rows(personal.users) TO anon, authenticated, service_role;

-- a relation named after a reserved word, and a computed relationship of it: `public.s23_owner(public."order")`
CREATE TABLE public."order" (
  id bigint PRIMARY KEY,
  owner text NOT NULL
);

GRANT ALL ON public."order" TO anon, authenticated, service_role;

CREATE FUNCTION public.s23_owner(o public."order")
RETURNS public.users LANGUAGE sql STABLE AS $$
  SELECT * FROM public.users WHERE username = o.owner;
$$;

GRANT EXECUTE ON FUNCTION public.s23_owner(public."order") TO anon, authenticated, service_role;
