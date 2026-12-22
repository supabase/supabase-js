-- Three tracer facts the previous round left open: the integer spellings of PostgreSQL 16 and later (underscores
-- between digits, 0x / 0o / 0b prefixes) that do not fit `int4`, a grouped expression that is a grouping item behind an
-- identity cast, and the comparison of a numeric value with a `bigint` literal. The tables are those of migration 20;
-- migration 39 made `personal.count(bigint)`, which returns NULL.

-- ---- count(bigint) over integer spellings
-- every operand is a bigint: personal.count(bigint) is called, NULL. `+ 1` keeps the type of the literal
CREATE FUNCTION public.s42_count_spelled_bigint()
RETURNS TABLE (separated bigint, hex bigint, octal bigint, bin bigint, negative bigint, sum_separated bigint, sum_hex bigint)
LANGUAGE sql STABLE SET search_path = personal, public AS $$
  SELECT count(2_147_483_648), count(0x80000000), count(0o20000000000),
         count(0b10000000000000000000000000000000), count(-0x80000001),
         count(2_147_483_648 + 1), count(0x80000000 + 1)
$$;

-- the controls: past bigint (separated or prefixed), with a separated fraction and with a separated exponent the
-- literal is numeric, which takes no bigint argument: the builtin count("any")
CREATE FUNCTION public.s42_count_spelled_numeric()
RETURNS TABLE (separated bigint, hex bigint, fraction bigint, exponent bigint, sum_fraction bigint)
LANGUAGE sql STABLE SET search_path = personal, public AS $$
  SELECT count(9_223_372_036_854_775_808), count(0x8000000000000000), count(1_0.5), count(1_0e1),
         count(1_0.5 + 1)
$$;

-- ---- a grouped expression that is a grouping item behind an identity cast
-- `a.id * 2.5` is numeric: the cast of the item is dropped, the selected product is the item, and the subtotal rows
-- (the empty set of the ROLLUP) have NULL for it
CREATE FUNCTION public.s42_grouped_identity_cast() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 2.5 AS amount
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP ((a.id * 2.5)::numeric)
$$;

-- the controls: the same spelling is the item (NULL in the subtotal rows too), and another product is not (`id` is in
-- every set)
CREATE FUNCTION public.s42_grouped_same_spelling() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 2.5 AS amount
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP (a.id * 2.5)
$$;

CREATE FUNCTION public.s42_grouped_other_arithmetic() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 3.5 AS amount
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP ((a.id * 2.5)::numeric)
$$;

-- ---- a numeric value compared with a bigint literal
-- account 2 matches no branch: the CASE is NULL, and so is the comparison. The literal is a bigint, converted to numeric
CREATE FUNCTION public.s42_case_numeric_vs_bigint() RETURNS TABLE (ok boolean, plain boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (CASE WHEN a.visible THEN 1::numeric END) < 2147483648 AS ok,
         a.id::numeric < 2147483648 AS plain
  FROM public.s20_accounts a
$$;

-- the WHERE is true only for a non-NULL x: every row left has one
CREATE FUNCTION public.s42_where_numeric_vs_bigint() RETURNS TABLE (x numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.x
  FROM (
    SELECT CASE WHEN a.visible THEN 1::numeric END AS x
    FROM public.s20_accounts a
  ) q
  WHERE q.x < 2147483648
$$;

GRANT EXECUTE ON FUNCTION
  public.s42_count_spelled_bigint(), public.s42_count_spelled_numeric(),
  public.s42_grouped_identity_cast(), public.s42_grouped_same_spelling(), public.s42_grouped_other_arithmetic(),
  public.s42_case_numeric_vs_bigint(), public.s42_where_numeric_vs_bigint()
TO anon, authenticated, service_role;
