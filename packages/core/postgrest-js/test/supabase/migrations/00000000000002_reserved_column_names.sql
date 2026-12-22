-- Tables whose columns have names that PostgREST reads as request options
-- when they appear bare as a query key (`limit`, `order`, `offset`).
CREATE TABLE public.reserved_column_plans (
  id int PRIMARY KEY,
  "limit" int NOT NULL,
  "order" int NOT NULL,
  "offset" int NOT NULL
);

CREATE TABLE public.reserved_column_items (
  id int PRIMARY KEY,
  plan_id int NOT NULL REFERENCES public.reserved_column_plans (id),
  "order" int NOT NULL
);

GRANT ALL ON public.reserved_column_plans TO anon, authenticated, service_role;
GRANT ALL ON public.reserved_column_items TO anon, authenticated, service_role;
