-- Grouping-set items that PostgreSQL matches with a selected expression however they are written: an integer constant
-- spelled another way, and a cast to the type the expression has. The tables are those of migrations 20 and 28.

-- ---- an integer constant is its value, not its spelling
-- `2_147_483_648` and `2147483648` are one bigint: the comparison is the grouping item, NULL in the subtotal row
CREATE FUNCTION public.s44_grouped_integer_spelling() RETURNS TABLE (id bigint, ok boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id::numeric < 2147483648 AS ok
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP (a.id::numeric < 2_147_483_648)
$$;

-- the control: another integer is another expression, and `id` is in every set
CREATE FUNCTION public.s44_grouped_other_integer() RETURNS TABLE (id bigint, ok boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id::numeric < 2147483648 AS ok
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP (a.id::numeric < 2_147_483_649)
$$;

-- ---- a cast that changes the type is no identity
-- the item converts the numeric product to bigint: it is another expression, and `amount` is the product in every row
CREATE FUNCTION public.s44_grouped_meaningful_cast() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 2.5 AS amount
  FROM public.s20_accounts a
  GROUP BY a.id, ROLLUP ((a.id * 2.5)::bigint)
$$;

-- ---- `*` columns behind a cast
-- `id` is already bigint: the cast is dropped, and the grand-total row has no `id`
CREATE FUNCTION public.s44_star_rollup_identity_cast() RETURNS TABLE (id bigint, bio text, n bigint)
LANGUAGE sql STABLE AS $$
  SELECT a.*, count(*) AS n FROM public.s28_authors a GROUP BY ROLLUP (a.id::bigint, a.bio)
$$;

-- the control: `name` is text and `varchar` is another type, so the item is not `name`, which `id` fixes in every row
CREATE FUNCTION public.s44_star_rollup_meaningful_cast()
RETURNS TABLE (id bigint, name text, secret text, visible boolean, metadata jsonb, n bigint)
LANGUAGE sql STABLE AS $$
  SELECT a.*, count(*) AS n FROM public.s20_accounts a GROUP BY a.id, ROLLUP (a.name::varchar)
$$;

GRANT EXECUTE ON FUNCTION
  public.s44_grouped_integer_spelling(), public.s44_grouped_other_integer(), public.s44_grouped_meaningful_cast(),
  public.s44_star_rollup_identity_cast(), public.s44_star_rollup_meaningful_cast()
TO anon, authenticated, service_role;
