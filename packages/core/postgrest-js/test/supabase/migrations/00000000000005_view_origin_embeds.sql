-- To-one embeds off a view whose key columns come from a base table that lives outside the exposed schemas: the
-- view extends the base table's foreign key (PostgREST's view key dependencies), and the base table's NOT NULL and
-- validated key prove the embedded row exists. Each case has its own base table so that every embed name is
-- unambiguous.
CREATE SCHEMA view_origin_private;

CREATE TABLE public.vo_orgs (
  id bigint PRIMARY KEY,
  slug text NOT NULL
);

CREATE TABLE public.vo_pairs (
  a int NOT NULL,
  b int NOT NULL,
  label text NOT NULL,
  UNIQUE (a, b)
);

-- a NOT NULL, validated key
CREATE TABLE view_origin_private.projects (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES public.vo_orgs (id),
  name text NOT NULL
);

-- a NOT NULL key that is not validated
CREATE TABLE view_origin_private.checked_projects (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL
);
ALTER TABLE view_origin_private.checked_projects
  ADD CONSTRAINT checked_projects_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.vo_orgs (id) NOT VALID;

-- a composite key with a nullable column (MATCH SIMPLE: not enforced when one column is NULL)
CREATE TABLE view_origin_private.pair_projects (
  id bigint PRIMARY KEY,
  a int NOT NULL,
  b int,
  FOREIGN KEY (a, b) REFERENCES public.vo_pairs (a, b)
);

-- a composite NOT NULL, validated key that a view assembles from two different rows of its base table
CREATE TABLE view_origin_private.pair_refs (
  id bigint PRIMARY KEY,
  a int NOT NULL,
  b int NOT NULL,
  FOREIGN KEY (a, b) REFERENCES public.vo_pairs (a, b)
);

-- the key column of a view that reads it from the nullable side of an outer join
CREATE TABLE view_origin_private.members (
  id bigint PRIMARY KEY,
  project_id bigint
);

INSERT INTO public.vo_orgs (id, slug) VALUES (1, 'acme'), (2, 'globex');
INSERT INTO public.vo_pairs (a, b, label) VALUES (1, 1, 'one'), (2, 2, 'two');
INSERT INTO view_origin_private.projects (id, org_id, name) VALUES (1, 1, 'alpha'), (2, 2, 'beta');
INSERT INTO view_origin_private.checked_projects (id, org_id) VALUES (1, 1);
INSERT INTO view_origin_private.pair_projects (id, a, b) VALUES (1, 1, 1), (2, 1, NULL);
INSERT INTO view_origin_private.pair_refs (id, a, b) VALUES (1, 1, 1), (2, 2, 2);
INSERT INTO view_origin_private.members (id, project_id) VALUES (1, 1), (2, NULL);

-- a plain view that passes the key column through
CREATE VIEW public.vo_projects AS
  SELECT id, org_id, name FROM view_origin_private.projects WHERE name <> '';

-- the same rows in a materialized view: its stored rows can predate a constraint of the base table
CREATE MATERIALIZED VIEW public.vo_projects_mat AS
  SELECT id, org_id FROM view_origin_private.projects;

CREATE VIEW public.vo_checked_projects AS
  SELECT id, org_id FROM view_origin_private.checked_projects;

CREATE VIEW public.vo_pair_projects AS
  SELECT id, a, b FROM view_origin_private.pair_projects;

CREATE VIEW public.vo_members AS
  SELECT m.id, p.org_id
  FROM view_origin_private.members m
  LEFT JOIN view_origin_private.projects p ON p.id = m.project_id;

-- every pair of consecutive rows: (a, b) = (1, 2), which no row of vo_pairs holds
CREATE VIEW public.vo_pair_transitions AS
  SELECT l.a, r.b
  FROM view_origin_private.pair_refs l
  JOIN view_origin_private.pair_refs r ON r.id = l.id + 1;

-- a table whose key references the base table of a view: the view is the target of the embed, and the
-- embeds below it hang from the view
CREATE TABLE public.vo_branches (
  id bigint PRIMARY KEY,
  project_id bigint NOT NULL REFERENCES view_origin_private.projects (id),
  note text
);
INSERT INTO public.vo_branches (id, project_id, note) VALUES (1, 1, 'a'), (2, 2, 'b');

-- a view as the target of the embed
CREATE VIEW public.vo_orgs_view AS
  SELECT id, slug FROM public.vo_orgs;

GRANT ALL ON public.vo_orgs, public.vo_pairs, public.vo_projects, public.vo_projects_mat,
  public.vo_checked_projects, public.vo_pair_projects, public.vo_pair_transitions, public.vo_members, public.vo_branches,
  public.vo_orgs_view
  TO anon, authenticated, service_role;
