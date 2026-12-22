-- An argument whose default is NULL: leaving it out calls the function with NULL, which a STRICT function answers
-- with NULL. The catalog holds the number of defaults, the default expressions tell which of them is the NULL constant.

-- STRICT, an integer argument that defaults to NULL
CREATE FUNCTION public.s34_strict_null_default(n integer DEFAULT NULL)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 2;
$$;

-- the same function, whose result is not declared never NULL
CREATE FUNCTION public.s34_strict_open_default(n integer DEFAULT NULL)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 2;
$$;

-- the NULL of a user type is spelled with the type's schema, and a default may follow a required argument and a
-- default that is a value
CREATE TYPE public.s34_color AS ENUM ('red', 'green');

CREATE FUNCTION public.s34_strict_mixed(
  a integer,
  b integer DEFAULT NULL,
  c integer DEFAULT 3,
  d public.s34_color DEFAULT NULL
)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT a + b + c + CASE d WHEN 'red' THEN 100 ELSE 0 END;
$$;

-- controls: a default that is a value, and a function that is not STRICT
CREATE FUNCTION public.s34_strict_value_default(n integer DEFAULT 5)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT n * 2;
$$;

CREATE FUNCTION public.s34_plain_null_default(n integer DEFAULT NULL)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(n, -1);
$$;

GRANT EXECUTE ON FUNCTION public.s34_strict_null_default(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s34_strict_open_default(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s34_strict_mixed(integer, integer, integer, public.s34_color) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s34_strict_value_default(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.s34_plain_null_default(integer) TO anon, authenticated, service_role;

-- a domain of the schema, which a bare type name is never: its argument is read through it, to the base type
CREATE DOMAIN public.s34_amount AS integer;

CREATE FUNCTION public.s34_domain_amount(a public.s34_amount)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT a;
$$;

GRANT EXECUTE ON FUNCTION public.s34_domain_amount(public.s34_amount) TO anon, authenticated, service_role;
