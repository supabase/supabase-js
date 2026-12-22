-- Grouping-set items and selected expressions compared as typed expressions: a cast the operand's type makes no change
-- of is dropped on either side, and a cast that converts keeps the expression another one. The tables are those of
-- migrations 0, 20 and 28.

-- ---- a cast on the selected side of an omitted item
-- the grand-total row has no `id`, and its text is NULL
CREATE FUNCTION public.s46_cast_selected_over_item() RETURNS TABLE (label text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id::text AS label, count(*) AS n FROM public.s20_accounts a GROUP BY ROLLUP (a.id)
$$;

-- `id` is already bigint: the selected cast is dropped, and the selected expression is the item
CREATE FUNCTION public.s46_identity_selected_over_item() RETURNS TABLE (id bigint, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id::bigint AS id, count(*) AS n FROM public.s20_accounts a GROUP BY ROLLUP (a.id)
$$;

-- the control: `id` is in every set, `a.id::varchar` is not the item `a.id::text`, and the label is never NULL
CREATE FUNCTION public.s46_cast_selected_other_item() RETURNS TABLE (id bigint, label character varying, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id::varchar AS label, count(*) AS n FROM public.s20_accounts a GROUP BY a.id, ROLLUP (a.id::text)
$$;

-- ---- an identity cast inside a grouping expression
-- `id` is bigint: the item is `a.id * 2.5`, which is the selected product, NULL in the rows that leave it out
CREATE FUNCTION public.s46_grouped_inner_identity_cast() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 2.5 AS amount FROM public.s20_accounts a GROUP BY a.id, ROLLUP (a.id::bigint * 2.5)
$$;

-- the control: `a.id::int4` converts, the item is another product, and `amount` is the product in every row
CREATE FUNCTION public.s46_grouped_inner_meaningful_cast() RETURNS TABLE (id bigint, amount numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.id, a.id * 2.5 AS amount FROM public.s20_accounts a GROUP BY a.id, ROLLUP (a.id::int4 * 2.5)
$$;

-- ---- an identity cast of a schema-qualified type
-- the item is the enum column itself, behind a subquery: the grand-total row has no `status`
CREATE FUNCTION public.s46_star_enum_identity() RETURNS TABLE (status public.user_status, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.*, count(*) AS n
  FROM (SELECT status FROM public.users WHERE status IS NOT NULL) s
  GROUP BY ROLLUP (s.status::public.user_status)
$$;

CREATE FUNCTION public.s46_enum_explicit_identity() RETURNS TABLE (status public.user_status, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.status, count(*) AS n
  FROM (SELECT status FROM public.users WHERE status IS NOT NULL) s
  GROUP BY ROLLUP (s.status::public.user_status)
$$;

-- the selected cast over an item with an identity cast: the enum is NULL, and so is its text
CREATE FUNCTION public.s46_enum_text_of_item() RETURNS TABLE (status text, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.status::text AS status, count(*) AS n
  FROM (SELECT status FROM public.users WHERE status IS NOT NULL) s
  GROUP BY ROLLUP (s.status::public.user_status)
$$;

-- ---- a cast that changes the type modifier
-- the item rounds the price, `id` fixes the original in every set, and the original price is never NULL
CREATE FUNCTION public.s46_star_scale_change()
RETURNS TABLE (id bigint, name text, description text, price numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.*, count(*) AS n FROM public.products p GROUP BY p.id, ROLLUP (p.price::numeric(10,0))
$$;

CREATE FUNCTION public.s46_explicit_scale_change() RETURNS TABLE (id bigint, price numeric, n bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, p.price, count(*) AS n FROM public.products p GROUP BY p.id, ROLLUP (p.price::numeric(10,0))
$$;

GRANT EXECUTE ON FUNCTION
  public.s46_cast_selected_over_item(), public.s46_identity_selected_over_item(), public.s46_cast_selected_other_item(),
  public.s46_grouped_inner_identity_cast(), public.s46_grouped_inner_meaningful_cast(),
  public.s46_star_enum_identity(), public.s46_enum_explicit_identity(), public.s46_enum_text_of_item(),
  public.s46_star_scale_change(), public.s46_explicit_scale_change()
TO anon, authenticated, service_role;
