-- Twenty-seventh conformance round, printer (`s108_*`).
-- A function named like the builtin aggregate `count` that takes `bigint` and returns no rows. With `s108_agg` on the
-- search path PostgreSQL prefers it to `count("any")` for `id.count()` over a bigint column, and as a set-returning
-- function in the select list of a lateral join it removes the row of the embed that selects it. The schema is on no
-- default path: only a request that lists it in `db-extra-search-path` calls it.

CREATE SCHEMA IF NOT EXISTS s108_agg;
GRANT USAGE ON SCHEMA s108_agg TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION s108_agg.count(bigint) RETURNS SETOF bigint
LANGUAGE sql IMMUTABLE AS $$ SELECT 1::bigint WHERE false $$;

GRANT EXECUTE ON FUNCTION s108_agg.count(bigint) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
