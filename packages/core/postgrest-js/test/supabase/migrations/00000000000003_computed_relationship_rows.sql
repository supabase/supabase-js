-- A computed relationship from the rows of another computed relationship: each function is traced for its own rows
-- (`users` -> `get_messages(users)` -> `message_channel(messages)`).
CREATE FUNCTION public.message_channel(message_row public.messages)
RETURNS SETOF public.channels ROWS 1 LANGUAGE sql STABLE AS $$
  SELECT * FROM public.channels WHERE id = message_row.channel_id;
$$;

GRANT EXECUTE ON FUNCTION public.message_channel(public.messages) TO anon, authenticated, service_role;
