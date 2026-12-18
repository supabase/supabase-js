-- Controls for the types a domain chain of the covered schemas ends in. `s81_private` is no exposed schema, so the types
-- it holds are no part of the API, and PostgreSQL reads a domain over them as the type itself: a cast of the domain is the
-- cast of the composite or the range. Object prefix `s81_`.

CREATE SCHEMA s81_private;

CREATE TYPE s81_private.span AS RANGE (subtype = integer);
CREATE TYPE s81_private.pair AS (a integer, b integer);
-- the control: a composite with a cast function of its own, which may return NULL for a value that is not
CREATE TYPE s81_private.tagged AS (tag pg_catalog.text);
CREATE FUNCTION s81_private.tagged_text(s81_private.tagged) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT NULL::pg_catalog.text $$;
CREATE CAST (s81_private.tagged AS pg_catalog.text) WITH FUNCTION s81_private.tagged_text(s81_private.tagged);

CREATE DOMAIN public.s81_span AS s81_private.span;
CREATE DOMAIN public.s81_pair AS s81_private.pair;
CREATE DOMAIN public.s81_tagged AS s81_private.tagged;

CREATE TABLE public.s81_boxes (
  id integer PRIMARY KEY,
  span public.s81_span NOT NULL,
  pair public.s81_pair NOT NULL,
  tagged public.s81_tagged NOT NULL,
  -- the type under the domain of `span`, which a body reads next to it
  raw s81_private.span NOT NULL
);
INSERT INTO public.s81_boxes VALUES (1, '[1,5)', ROW(1, 2), ROW('x'), '[1,5)');

GRANT ALL ON public.s81_boxes TO anon, authenticated, service_role;
