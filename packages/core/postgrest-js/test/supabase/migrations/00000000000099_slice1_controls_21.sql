-- Twenty-first conformance round of the planner's result shape (`s99_*`).
-- The embeds of a mutation read the physical tables under the snapshot of the statement, which cannot see the rows it
-- writes. Two ways a function or a table reaches those rows without naming the written relation: a computed
-- relationship whose body reads another table than the relation it returns, and a table scanned through its
-- ordinary inheritance parent.

-- ---- a to-one computed relationship that returns `channels` and reads `channel_details`: a channel has a detail only
-- once the detail is stored, and the statement that stores it cannot see it
CREATE FUNCTION public.s99_detail_channel(public.channel_details) RETURNS SETOF public.channels
LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT c.* FROM public.channels AS c
  JOIN public.channel_details AS d ON d.id = c.id
  WHERE d.id = $1.id
$$;

-- the same read from the channel: it returns the channel itself when that channel has a detail, so it is an
-- `!inner` descendant that reads `channel_details` and returns `channels`
CREATE FUNCTION public.s99_channel_marker(public.channels) RETURNS SETOF public.channels
LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT c.* FROM public.channels AS c
  JOIN public.channel_details AS d ON d.id = c.id
  WHERE c.id = $1.id
$$;

-- ---- an ordinary inheritance child with its own foreign key (PostgreSQL does not inherit them): a scan of the parent
-- returns the rows of the child
CREATE TABLE public.s99_inh_parent (id bigint PRIMARY KEY REFERENCES public.channels (id));
CREATE TABLE public.s99_inh_child () INHERITS (public.s99_inh_parent);
ALTER TABLE public.s99_inh_child
  ADD CONSTRAINT s99_inh_child_id_fkey FOREIGN KEY (id) REFERENCES public.channels (id);
