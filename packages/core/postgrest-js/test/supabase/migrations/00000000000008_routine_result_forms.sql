-- The result forms no other fixture has: a set of plain scalars, and `record` without OUT columns, one and a set.
-- A routine descriptor types the `Functions` entry and the planned call of each from the same facts.
CREATE FUNCTION public.result_form_ints()
RETURNS SETOF integer LANGUAGE sql STABLE AS $$ SELECT 1; $$;

CREATE FUNCTION public.result_form_record()
RETURNS record LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN ROW(1, 'x'::text); END; $$;

CREATE FUNCTION public.result_form_records()
RETURNS SETOF record LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN NEXT ROW(1, 'x'::text); RETURN; END; $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
