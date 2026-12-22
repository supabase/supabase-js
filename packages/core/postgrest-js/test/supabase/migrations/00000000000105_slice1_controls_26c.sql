-- Twenty-sixth conformance round, consumer (`s105_*`).
-- A column whose name is the operand syntax of an embed: `"s105_ref.id"` on `s105_dotted` is a physical column, and
-- `s105_ref` is the embed of its foreign key. A filter on `s105_ref.id` tests the embedded row, never the column.

CREATE TABLE IF NOT EXISTS public.s105_ref (id integer PRIMARY KEY);

CREATE TABLE IF NOT EXISTS public.s105_dotted (
  id integer PRIMARY KEY,
  "s105_ref.id" integer,
  ref_id integer NOT NULL REFERENCES public.s105_ref (id)
);

INSERT INTO public.s105_ref (id) VALUES (1) ON CONFLICT DO NOTHING;
INSERT INTO public.s105_dotted (id, "s105_ref.id", ref_id) VALUES (1, NULL, 1) ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';
