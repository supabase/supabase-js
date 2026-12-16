-- A foreign key is not inherited: a table that INHERITS a table with a key is not checked against it, yet a scan of
-- the parent returns the rows of the child too. The declarative partitions of a partitioned table are enforced by the
-- key of the parent, so a partitioned table is the control.
CREATE TABLE public.inh_orgs (
  id int PRIMARY KEY,
  slug text NOT NULL
);

CREATE TABLE public.inh_projects (
  id int PRIMARY KEY,
  org_id int NOT NULL REFERENCES public.inh_orgs (id),
  name text NOT NULL DEFAULT ''
);

CREATE TABLE public.inh_archived_projects () INHERITS (public.inh_projects);

CREATE TABLE public.inh_part_projects (
  id int PRIMARY KEY,
  org_id int NOT NULL REFERENCES public.inh_orgs (id),
  name text NOT NULL DEFAULT ''
) PARTITION BY RANGE (id);

CREATE TABLE public.inh_part_projects_low PARTITION OF public.inh_part_projects FOR VALUES FROM (0) TO (100);

-- a parent outside the exposed schemas, which a view reads
CREATE SCHEMA inh_private;

CREATE TABLE inh_private.projects (
  id int PRIMARY KEY,
  org_id int NOT NULL REFERENCES public.inh_orgs (id)
);

CREATE TABLE inh_private.archived_projects () INHERITS (inh_private.projects);

INSERT INTO public.inh_orgs (id, slug) VALUES (1, 'acme');
INSERT INTO public.inh_projects (id, org_id) VALUES (1, 1);
-- organization 99 does not exist: the child does not carry the key of its parent
INSERT INTO public.inh_archived_projects (id, org_id) VALUES (4, 99);
INSERT INTO public.inh_part_projects (id, org_id) VALUES (1, 1);
INSERT INTO inh_private.projects (id, org_id) VALUES (1, 1);
INSERT INTO inh_private.archived_projects (id, org_id) VALUES (4, 99);

-- the rows of the parent, the rows of the child included
CREATE VIEW public.inh_all_projects AS
  SELECT id, org_id FROM public.inh_projects;

CREATE VIEW public.inh_private_projects AS
  SELECT id, org_id FROM inh_private.projects;

GRANT ALL ON public.inh_orgs, public.inh_projects, public.inh_archived_projects, public.inh_part_projects,
  public.inh_part_projects_low, public.inh_all_projects, public.inh_private_projects TO anon, authenticated, service_role;
