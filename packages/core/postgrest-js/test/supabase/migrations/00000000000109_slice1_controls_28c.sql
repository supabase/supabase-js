-- Twenty-eighth conformance round, consumer (`s109_*`).
-- A text column whose name is the operand syntax of an embed whose `id` is an integer: `"s109_ref.id"` on `s109_dotted`
-- is a physical text column, and `s109_ref` is the embed of its foreign key. A filter on `s109_ref.id` tests the
-- embedded integer, never the text column. `"s109_colⒶ"` is a physical column whose name ends in a circled symbol, which
-- PostgREST's `letter` parser does not read as part of an identifier.

CREATE TABLE IF NOT EXISTS public.s109_ref (id integer PRIMARY KEY);

CREATE TABLE IF NOT EXISTS public.s109_dotted (
  id integer PRIMARY KEY,
  "s109_ref.id" text,
  "s109_colⒶ" text,
  ref_id integer NOT NULL REFERENCES public.s109_ref (id)
);

INSERT INTO public.s109_ref (id) VALUES (1) ON CONFLICT DO NOTHING;
INSERT INTO public.s109_dotted (id, "s109_ref.id", "s109_colⒶ", ref_id) VALUES (1, 'x', 'y', 1) ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';
