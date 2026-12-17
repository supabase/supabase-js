-- A function whose result is a row of a catalog relation: the catalog spells the type without its schema
-- (`pg_class`), like every `pg_catalog` type, and the mapper reads no catalog relation as a printable one.
CREATE FUNCTION public.s37_class_rows()
RETURNS SETOF pg_catalog.pg_class
LANGUAGE sql STABLE AS $$
  SELECT * FROM pg_catalog.pg_class WHERE false
$$;

-- the same, one row
CREATE FUNCTION public.s37_class_row()
RETURNS pg_catalog.pg_class
LANGUAGE sql STABLE AS $$
  SELECT * FROM pg_catalog.pg_class WHERE false
$$;
