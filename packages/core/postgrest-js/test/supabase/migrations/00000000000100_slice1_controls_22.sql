-- Twenty-second conformance round of the routine descriptor and the foreign key proofs (`s100_*`).
-- A volatile set-returning function takes a snapshot of its own for each of its statements, which the joins of the
-- statement that calls it do not: the witnesses of the function-row snapshot control.

-- ---- a volatile function that writes a row of `channel_details` and returns it
CREATE FUNCTION public.s100_insert_detail() RETURNS SETOF public.channel_details
LANGUAGE sql VOLATILE AS $$
  INSERT INTO public.channel_details (id) VALUES (3) RETURNING id, details
$$;

-- ---- computed relationships of `channel_details` that read the detail of a row again: one reads a snapshot of its own,
-- the other the one of the statement that calls it
CREATE FUNCTION public.s100_reload_detail(public.channel_details) RETURNS SETOF public.channel_details
LANGUAGE sql VOLATILE ROWS 1 AS $$
  SELECT d.id, d.details FROM public.channel_details AS d WHERE d.id = $1.id
$$;

CREATE FUNCTION public.s100_stable_detail(public.channel_details) RETURNS SETOF public.channel_details
LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT d.id, d.details FROM public.channel_details AS d WHERE d.id = $1.id
$$;
