-- Twenty-third conformance round of the planner's result shape (`s101_*`).
-- A set-returning computed field in the select list of an embed removes the row when its set is empty, whichever way
-- the planner resolves its name; a computed relationship that returns one composite yields a row of NULLs when the
-- statement that writes the row of its argument cannot see it.

-- ---- set-returning computed fields of `users` that return an empty set (a row of `users` that selects one is removed):
-- the planner cannot tell a candidate that takes its row type through VARIADIC or a polymorphic argument
CREATE OR REPLACE FUNCTION public.s101_empty_values(VARIADIC public.users[]) RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT 'x'::text WHERE false $$;

CREATE OR REPLACE FUNCTION public.s101_poly_values(anyelement) RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT 'x'::text WHERE false $$;

-- ---- a computed relationship that returns ONE `channels` composite and reads `channel_details`: the statement that
-- writes a detail cannot see it, so the composite has only NULL attributes
CREATE OR REPLACE FUNCTION public.s101_single_channel(public.channel_details) RETURNS public.channels
LANGUAGE sql STABLE AS $$
  SELECT c FROM public.channels AS c JOIN public.channel_details AS d ON d.id = c.id WHERE d.id = $1.id
$$;

-- ---- a set-returning computed field named like a query parameter the planner reads (`columns`): the order probe of
-- an embed gets no `is.null` filter for it
CREATE OR REPLACE FUNCTION public."columns"(public.users) RETURNS SETOF text
LANGUAGE sql STABLE AS $$ SELECT 'x'::text WHERE false $$;
