-- Scalar SQL functions whose result the generator proves is never NULL (the tracer's bounded proofs), and the shapes
-- it must leave nullable. The proven ones are typed `T`, the others `T | null`, in `Database['public']['Functions']`
-- and in the result of the call.

-- ---- proven: the value cannot be NULL, and the body returns a row for any data

-- an ungrouped count(*), over any filter
CREATE FUNCTION public.proof_count_messages(search_username text)
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.messages WHERE username = search_username;
$$;

-- an unconditional EXISTS
CREATE FUNCTION public.proof_has_messages()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.messages);
$$;

-- a COALESCE with a non-null fallback, whatever the argument
CREATE FUNCTION public.proof_coalesce_default(n integer)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(n, 0);
$$;

-- a CASE whose every branch is non-null
CREATE FUNCTION public.proof_size_label(n integer)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN n > 100 THEN 'large' ELSE 'small' END;
$$;

-- a boolean expression that no NULL operand can turn into NULL
CREATE FUNCTION public.proof_is_not_three(n integer)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT n IS DISTINCT FROM 3;
$$;

-- a set of scalars: each element is the value of a row, and the set may be empty
CREATE FUNCTION public.proof_message_ids()
RETURNS SETOF bigint LANGUAGE sql STABLE AS $$
  SELECT id FROM public.messages ORDER BY id;
$$;

-- ---- not proven

-- STRICT with an argument: a NULL argument returns NULL without running the body
CREATE FUNCTION public.proof_strict_count(n integer)
RETURNS bigint LANGUAGE sql STABLE STRICT AS $$
  SELECT count(*) FROM public.messages;
$$;

-- another language than sql is not traced
CREATE FUNCTION public.proof_plpgsql_count()
RETURNS bigint LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN (SELECT count(*) FROM public.messages);
END;
$$;

-- a grouped query returns a row per group, none for an empty table
CREATE FUNCTION public.proof_grouped_count()
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.messages GROUP BY channel_id;
$$;

-- HAVING can suppress the only row
CREATE FUNCTION public.proof_having_count()
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.messages HAVING count(*) > 100;
$$;

-- LIMIT is not read as one that keeps the row
CREATE FUNCTION public.proof_limited_count()
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.messages LIMIT 1;
$$;

-- an EXISTS combined with a flag that can be NULL
CREATE FUNCTION public.proof_exists_and_flag(flag boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.messages) AND flag;
$$;

-- a set whose elements can be NULL
CREATE FUNCTION public.proof_message_texts()
RETURNS SETOF text LANGUAGE sql STABLE AS $$
  SELECT message FROM public.messages ORDER BY id;
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
