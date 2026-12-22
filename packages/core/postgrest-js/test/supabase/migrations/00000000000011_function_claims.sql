-- Computed relationships whose rows a column claim reaches or does not reach. `public.get_messages(users)` is the traced
-- case: its body selects the columns of `messages` as they are stored. The functions below are what the trace does
-- not prove.

-- a body the tracer does not read: the rows are whatever it returns
CREATE FUNCTION public.claim_untraced_messages(user_row public.users)
RETURNS SETOF public.messages LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.messages WHERE username = user_row.username;
END;
$$;

-- the columns pass through, but a LEFT JOIN makes a row of NULLs of the side it null-extends
CREATE FUNCTION public.claim_joined_messages(user_row public.users)
RETURNS SETOF public.messages LANGUAGE sql STABLE AS $$
  SELECT m.* FROM public.users u LEFT JOIN public.messages m ON m.username = u.username WHERE u.username = user_row.username;
$$;

GRANT EXECUTE ON FUNCTION public.claim_untraced_messages(public.users) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_joined_messages(public.users) TO anon, authenticated, service_role;
