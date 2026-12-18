-- Routine results, one shape for everyone who reads them. A routine returns a declared type, its body reaches that type
-- in one of a few ways, and PostgREST exposes some columns of the result: the tracer, `Database[...]['Functions']`, a call
-- of the routine, a computed relationship and the override file all read the same three layers of it. The functions here
-- are the cases of that shape that no earlier migration has, with the rows PostgreSQL returns and the control of each.
-- Object prefix `s74_`.

CREATE TABLE public.s74_owner (id integer PRIMARY KEY, label text NOT NULL);
CREATE TABLE public.s74_item (
  id integer PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES public.s74_owner (id),
  tag text
);
INSERT INTO public.s74_owner VALUES (1, 'one'), (2, 'two');
INSERT INTO public.s74_item VALUES (1, 1, 'x'), (2, 1, NULL);

-- ---- a domain chain is one datum however long it is
-- ten domains over `text`: a function that returns one answers one value, which is nullable for every length (a domain is
-- another type than its base type, so what the body selects is converted)
CREATE DOMAIN public.s74_t01 AS text;
CREATE DOMAIN public.s74_t02 AS public.s74_t01;
CREATE DOMAIN public.s74_t03 AS public.s74_t02;
CREATE DOMAIN public.s74_t04 AS public.s74_t03;
CREATE DOMAIN public.s74_t05 AS public.s74_t04;
CREATE DOMAIN public.s74_t06 AS public.s74_t05;
CREATE DOMAIN public.s74_t07 AS public.s74_t06;
CREATE DOMAIN public.s74_t08 AS public.s74_t07;
CREATE DOMAIN public.s74_t09 AS public.s74_t08;
CREATE DOMAIN public.s74_t10 AS public.s74_t09;

CREATE FUNCTION public.s74_chain_value() RETURNS public.s74_t10
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT 'a'::pg_catalog.text $$;

-- the control: eight links
CREATE FUNCTION public.s74_chain_near() RETURNS public.s74_t08
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT 'a'::pg_catalog.text $$;

-- the control that must stay nullable: the value is NULL
CREATE FUNCTION public.s74_chain_null() RETURNS public.s74_t10
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.text $$;

CREATE FUNCTION public.s74_chain_set() RETURNS SETOF public.s74_t10
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT v.x FROM (VALUES ('a'::pg_catalog.text), ('b')) v(x)
$$;

-- the columns of `RETURNS TABLE` are converted to their declared types too: a stored NOT NULL text column is the same
-- value in a domain over text, however many links it has
CREATE FUNCTION public.s74_chain_table() RETURNS TABLE (v public.s74_t10, tag pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o.label, i.tag FROM public.s74_owner o JOIN public.s74_item i ON i.owner_id = o.id
$$;

CREATE FUNCTION public.s74_chain_table_near() RETURNS TABLE (v public.s74_t08, tag pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o.label, i.tag FROM public.s74_owner o JOIN public.s74_item i ON i.owner_id = o.id
$$;

-- ---- a NOT NULL column of a domain chain, however long, is the value of its base type
-- a UNION reads the domain as its base type (a relabel, no function runs), so what the column is crosses it. The tracer
-- used to follow seven links of a chain and read a longer one as a type it cannot tell, where a cast function of a user
-- may be the conversion: `short` is the control it always proved
CREATE TABLE public.s74_deep (
  id integer PRIMARY KEY,
  far public.s74_t10 NOT NULL,
  near public.s74_t08 NOT NULL,
  short public.s74_t07 NOT NULL
);
INSERT INTO public.s74_deep VALUES (1, 'a', 'a', 'a'), (2, 'b', 'b', 'a');

CREATE FUNCTION public.s74_deep_far() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d UNION ALL SELECT 'x'::pg_catalog.text
$$;

CREATE FUNCTION public.s74_deep_near() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.near FROM public.s74_deep d UNION ALL SELECT 'x'::pg_catalog.text
$$;

-- the control that always held, seven links
CREATE FUNCTION public.s74_deep_short() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.short FROM public.s74_deep d UNION ALL SELECT 'x'::pg_catalog.text
$$;

-- the control that must stay nullable: the other arm is NULL
CREATE FUNCTION public.s74_deep_null() RETURNS TABLE (v pg_catalog.text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d UNION ALL SELECT NULL::pg_catalog.text
$$;

-- a scalar set reads the same way: each element is the value of a returned row
CREATE FUNCTION public.s74_deep_set() RETURNS SETOF pg_catalog.text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d.far FROM public.s74_deep d UNION ALL SELECT 'x'::pg_catalog.text
$$;

GRANT SELECT ON public.s74_deep TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s74_deep_far(), public.s74_deep_near(), public.s74_deep_short(), public.s74_deep_null(), public.s74_deep_set()
  TO anon, authenticated, service_role;

-- ---- a domain over the row type of a table: the body is one whole datum, however many links the chain has
-- nine domains over `s74_item`. The attributes are those of the table, whatever the function is called
CREATE DOMAIN public.s74_r1 AS public.s74_item;
CREATE DOMAIN public.s74_r2 AS public.s74_r1;
CREATE DOMAIN public.s74_r3 AS public.s74_r2;
CREATE DOMAIN public.s74_r4 AS public.s74_r3;
CREATE DOMAIN public.s74_r5 AS public.s74_r4;
CREATE DOMAIN public.s74_r6 AS public.s74_r5;
CREATE DOMAIN public.s74_r7 AS public.s74_r6;
CREATE DOMAIN public.s74_r8 AS public.s74_r7;
CREATE DOMAIN public.s74_r9 AS public.s74_r8;

-- a NULL whole datum is a row of NULLs, and a datum that is not NULL says nothing of its attributes
CREATE FUNCTION public.s74_boxed_item_null() RETURNS public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NULL::public.s74_item $$;

CREATE FUNCTION public.s74_boxed_item_value() RETURNS public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT ROW(1, 1, 'x')::public.s74_item $$;

CREATE FUNCTION public.s74_boxed_items() RETURNS SETOF public.s74_r9
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT i FROM public.s74_item i $$;

-- ---- the computed relationships of `s74_owner`, which read the rows of a function the same way a call does
-- a set of rows of the table: the attributes are traced one by one
CREATE FUNCTION public.s74_owner_items(o public.s74_owner) RETURNS SETOF public.s74_item
ROWS 10 LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT * FROM public.s74_item i WHERE i.owner_id = o.id
$$;

-- one row of the table, or the NULL composite that PostgreSQL expands to a row of NULLs where the owner has no item
-- (the second owner): the body proves `id` is the primary key, and the result can still be NULL
CREATE FUNCTION public.s74_owner_first_item(o public.s74_owner) RETURNS public.s74_item
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT * FROM public.s74_item i WHERE i.owner_id = o.id ORDER BY i.id LIMIT 1
$$;

-- a set of NULL composites: every row has NULL attributes, whatever the table's columns are
CREATE FUNCTION public.s74_owner_nulls(o public.s74_owner) RETURNS SETOF public.s74_item
ROWS 10 LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NULL::public.s74_item
$$;

GRANT SELECT ON public.s74_owner, public.s74_item TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.s74_chain_value(), public.s74_chain_near(), public.s74_chain_null(), public.s74_chain_set(),
  public.s74_chain_table(), public.s74_chain_table_near(),
  public.s74_boxed_item_null(), public.s74_boxed_item_value(), public.s74_boxed_items(),
  public.s74_owner_items(public.s74_owner), public.s74_owner_first_item(public.s74_owner),
  public.s74_owner_nulls(public.s74_owner)
  TO anon, authenticated, service_role;
