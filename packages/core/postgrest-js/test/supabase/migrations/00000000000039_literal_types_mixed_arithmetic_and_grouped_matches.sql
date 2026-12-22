-- Three tracer facts the previous round got wrong: the type of an integer literal that does not fit `int4` (it is
-- `bigint`, or `numeric` past `bigint`), the NULL a CASE with no ELSE makes through arithmetic between two numeric
-- types, and a non-null grouped output that says the outer join matched. The tables are those of migrations 20 and 28.

-- ---- count(bigint) of an exposed schema
-- an out-of-int4 integer literal is a `bigint`, which this function takes and which PostgreSQL prefers to the builtin
-- count("any"); a `numeric` literal fits no argument of it
CREATE FUNCTION personal.count(bigint) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT NULL::bigint $$;

-- the literals are bigint (the minimum of int4 is not: it is int4), and so is the CASE of one with an int4:
-- personal.count(bigint) is called, NULL
CREATE FUNCTION public.s39_count_bigint_literal() RETURNS TABLE (bare bigint, via_case bigint, negative bigint)
LANGUAGE sql STABLE SET search_path = personal, public AS $$
  SELECT count(2147483648), count(CASE WHEN true THEN 2147483648 ELSE 0 END), count(-2147483649)
$$;

-- the controls: past bigint, with a fraction and with an exponent the literal is numeric, which takes no bigint
-- argument: the builtin count("any")
CREATE FUNCTION public.s39_count_numeric_literal() RETURNS TABLE (huge bigint, fraction bigint, exponent bigint)
LANGUAGE sql STABLE SET search_path = personal, public AS $$
  SELECT count(9223372036854775808), count(CASE WHEN true THEN 1.5 ELSE 0 END), count(1e3)
$$;

-- ---- a CASE with no ELSE, numeric against an integer
-- the CASE is numeric, `+ 1` is numeric + int4, and account 2 matches no branch: NULL. The ELSE of `kept` leaves none,
-- and `plain` is a mixed pair of non-null operands
CREATE FUNCTION public.s39_case_mixed_family() RETURNS TABLE (v numeric, kept numeric, plain numeric, floats float8)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN a.id = 1 THEN a.id WHEN a.id = 3 THEN 0::numeric END) + 1,
         (CASE WHEN a.id = 1 THEN a.id WHEN a.id = 3 THEN 0::numeric ELSE 5 END) + 1,
         a.id * 2.5,
         (CASE WHEN a.id = 1 THEN 1::float4 END) + a.id
  FROM public.s20_accounts a
$$;

-- ---- a grouped output that says the join matched
-- `bio` is left out of the subtotal rows and the WHERE on it drops them, and drops the authors no book matched: every
-- row left has `id`, a column of every grouping set, from a matched author
CREATE FUNCTION public.s39_star_matched_by_omitted() RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT g.id, g.bio
  FROM (
    SELECT a.*
    FROM public.s28_books b
    LEFT JOIN public.s28_authors a ON a.id = b.author_id
    GROUP BY a.id, ROLLUP (a.bio)
  ) g
  WHERE g.bio IS NOT NULL
$$;

GRANT EXECUTE ON FUNCTION
  personal.count(bigint),
  public.s39_count_bigint_literal(), public.s39_count_numeric_literal(), public.s39_case_mixed_family(),
  public.s39_star_matched_by_omitted()
TO anon, authenticated, service_role;
