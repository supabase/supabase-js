-- Routines the `Returns` of a function declares the rows of, where a declaration about a stored column must not reach.

-- two overloads of one name, the same argument name: the body of one is traced (SQL over a stored column), the other's
-- is not (PL/pgSQL). Found by argument names alone, the traced body would speak for the overload it is not the body of
CREATE FUNCTION public.s19_overloaded(p text)
RETURNS SETOF public.messages LANGUAGE sql STABLE AS $$
  SELECT * FROM public.messages WHERE message = p;
$$;

CREATE FUNCTION public.s19_overloaded(p bigint)
RETURNS SETOF public.messages LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.messages WHERE id = p;
END;
$$;

-- one row, not a set, through OUT arguments: the columns pass through, and a call that finds no row answers with a row
-- of nulls
CREATE FUNCTION public.s19_first_message(OUT id bigint, OUT message text)
LANGUAGE sql STABLE AS $$
  SELECT id, message FROM public.messages ORDER BY id LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.s19_overloaded(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s19_overloaded(bigint) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s19_first_message() TO anon, authenticated, service_role;
