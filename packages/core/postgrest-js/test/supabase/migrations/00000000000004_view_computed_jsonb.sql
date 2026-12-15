-- A computed field over a VIEW's row type: single unnamed argument, jsonb return.
CREATE TABLE public.orb_invoices_raw (
  id bigint PRIMARY KEY,
  line_items jsonb NOT NULL DEFAULT '[]',
  metadata jsonb
);

CREATE VIEW public.orb_invoices AS
  SELECT id, line_items, metadata FROM public.orb_invoices_raw;

CREATE FUNCTION public.line_items_with_quantity(public.orb_invoices)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_path_query_array($1.line_items, '$[*] ? (@.quantity != 0)')
$$;

INSERT INTO public.orb_invoices_raw (id, line_items, metadata)
VALUES (1, '[{"sku":"a","quantity":0},{"sku":"b","quantity":2}]', '{"k":1}');

GRANT ALL ON public.orb_invoices_raw, public.orb_invoices TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.line_items_with_quantity(public.orb_invoices) TO anon, authenticated, service_role;
