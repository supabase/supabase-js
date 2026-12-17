-- A LEFT JOIN over a foreign key whose rows always match: the key is validated and not deferrable, its columns are
-- NOT NULL, and the referenced table has no row security. The tables live in a schema the API does not expose; an
-- exposed view over them is what puts them in the catalog.

CREATE SCHEMA s29_integrations;

CREATE TABLE s29_integrations.s29_repositories (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  owner text NOT NULL
);

-- every connection has a repository
CREATE TABLE s29_integrations.s29_connections (
  id bigint PRIMARY KEY,
  project_ref text,
  repository_id bigint NOT NULL REFERENCES s29_integrations.s29_repositories (id)
);

-- the same, but the column can be NULL: a NULL matches nothing
CREATE TABLE s29_integrations.s29_nullable_connections (
  id bigint PRIMARY KEY,
  repository_id bigint REFERENCES s29_integrations.s29_repositories (id)
);

-- the key was added NOT VALID: rows from before it need not satisfy it
CREATE TABLE s29_integrations.s29_unvalidated_connections (
  id bigint PRIMARY KEY,
  repository_id bigint NOT NULL
);
ALTER TABLE s29_integrations.s29_unvalidated_connections
  ADD FOREIGN KEY (repository_id) REFERENCES s29_integrations.s29_repositories (id) NOT VALID;

-- the key is checked at the end of the transaction, not of the statement
CREATE TABLE s29_integrations.s29_deferrable_connections (
  id bigint PRIMARY KEY,
  repository_id bigint NOT NULL REFERENCES s29_integrations.s29_repositories (id) DEFERRABLE INITIALLY IMMEDIATE
);

-- row security can hide the row a connection names
CREATE TABLE s29_integrations.s29_guarded_repositories (
  id bigint PRIMARY KEY,
  name text NOT NULL
);
ALTER TABLE s29_integrations.s29_guarded_repositories ENABLE ROW LEVEL SECURITY;
CREATE TABLE s29_integrations.s29_guarded_connections (
  id bigint PRIMARY KEY,
  repository_id bigint NOT NULL REFERENCES s29_integrations.s29_guarded_repositories (id)
);

-- a key of two columns
CREATE TABLE s29_integrations.s29_pair_repositories (
  org_id bigint NOT NULL,
  repo_id bigint NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, repo_id)
);
CREATE TABLE s29_integrations.s29_pair_connections (
  id bigint PRIMARY KEY,
  org_id bigint NOT NULL,
  repo_id bigint NOT NULL,
  FOREIGN KEY (org_id, repo_id) REFERENCES s29_integrations.s29_pair_repositories (org_id, repo_id)
);

-- a view over the referenced table: its rows are the table's, but the join is not to the table
CREATE VIEW s29_integrations.s29_repository_view AS
  SELECT id, name FROM s29_integrations.s29_repositories;

-- what puts the tables above in the catalog: the relations an exposed view selects from, transitively
CREATE VIEW public.s29_catalog_probe AS
  SELECT c.id FROM s29_integrations.s29_connections c
  JOIN s29_integrations.s29_nullable_connections n ON n.id = c.id
  JOIN s29_integrations.s29_unvalidated_connections u ON u.id = c.id
  JOIN s29_integrations.s29_deferrable_connections d ON d.id = c.id
  JOIN s29_integrations.s29_guarded_connections g ON g.id = c.id
  JOIN s29_integrations.s29_guarded_repositories gr ON gr.id = g.repository_id
  JOIN s29_integrations.s29_pair_connections p ON p.id = c.id
  JOIN s29_integrations.s29_pair_repositories pr ON pr.org_id = p.org_id AND pr.repo_id = p.repo_id
  JOIN s29_integrations.s29_repository_view v ON v.id = c.repository_id;

-- the name of the repository of every connection: the join always finds it. The functions run with no search path: an
-- unqualified `=` of a body may be an operator of an extension on it (postgis has one), which the tracer then reads as
-- one that may return NULL
CREATE FUNCTION public.s29_repo_names(p bigint) RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH gi AS (
    SELECT c.project_ref, r.name AS repo_name
    FROM s29_integrations.s29_connections c
    LEFT JOIN s29_integrations.s29_repositories r ON c.repository_id = r.id
    WHERE c.project_ref IS NOT NULL AND c.id > p
    GROUP BY c.project_ref, r.name
  )
  SELECT gi.repo_name FROM gi GROUP BY gi.repo_name
$$;

-- the same as above, mirrored, with the operands the other way round
CREATE FUNCTION public.s29_repo_names_right() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_repositories r
  RIGHT JOIN s29_integrations.s29_connections c ON r.id = c.repository_id
$$;

-- a key of two columns, both equated
CREATE FUNCTION public.s29_pair_names() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_pair_connections c
  LEFT JOIN s29_integrations.s29_pair_repositories r ON r.repo_id = c.repo_id AND c.org_id = r.org_id
$$;

-- the cases that stay NULL-extended
CREATE FUNCTION public.s29_nullable_key() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_nullable_connections c
  LEFT JOIN s29_integrations.s29_repositories r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_unvalidated_key() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_unvalidated_connections c
  LEFT JOIN s29_integrations.s29_repositories r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_deferrable_key() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_deferrable_connections c
  LEFT JOIN s29_integrations.s29_repositories r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_guarded_key() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_guarded_connections c
  LEFT JOIN s29_integrations.s29_guarded_repositories r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_extra_conjunct() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  LEFT JOIN s29_integrations.s29_repositories r ON c.repository_id = r.id AND c.project_ref IS NOT NULL
$$;

CREATE FUNCTION public.s29_other_column() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  LEFT JOIN s29_integrations.s29_repositories r ON c.id = r.id
$$;

CREATE FUNCTION public.s29_view_side() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  LEFT JOIN s29_integrations.s29_repository_view r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_subquery_side() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  LEFT JOIN (SELECT id, name FROM s29_integrations.s29_repositories) r ON c.repository_id = r.id
$$;

CREATE FUNCTION public.s29_one_of_two() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_pair_connections c
  LEFT JOIN s29_integrations.s29_pair_repositories r ON c.org_id = r.org_id
$$;

CREATE FUNCTION public.s29_after_outer_join() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  LEFT JOIN s29_integrations.s29_connections next ON next.id = c.id + 1
  LEFT JOIN s29_integrations.s29_repositories r ON next.repository_id = r.id
$$;

-- the preserved side of a join the key is on, whatever a join before it did to the other: the control of the case above
CREATE FUNCTION public.s29_after_inner_join() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections c
  JOIN s29_integrations.s29_connections next ON next.id = c.id + 1
  LEFT JOIN s29_integrations.s29_repositories r ON next.repository_id = r.id
$$;

-- a column the join only reads through an alias of the table
CREATE FUNCTION public.s29_aliased_columns() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.n FROM s29_integrations.s29_connections c
  LEFT JOIN s29_integrations.s29_repositories r (i, n, o) ON c.repository_id = r.i
$$;
