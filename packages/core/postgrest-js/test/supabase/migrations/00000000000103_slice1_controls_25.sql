-- Twenty-fifth conformance round (`s103_*`).
-- A volatile function that writes takes a snapshot of its own for each of its statements, so the rows it returns and
-- the functions it calls afterwards can disagree with the joins of the statement that calls it: the deletion-side
-- witness of the snapshot controls of `s100_*`.

-- ---- a volatile function that deletes a row of `channel_details` and returns it: the statement that calls it still
-- sees the row (its snapshot was taken before the delete), a volatile function it calls afterwards does not
CREATE OR REPLACE FUNCTION public.s103_delete_detail() RETURNS SETOF public.channel_details
LANGUAGE sql VOLATILE AS $$
  DELETE FROM public.channel_details WHERE id = 1 RETURNING id, details
$$;
