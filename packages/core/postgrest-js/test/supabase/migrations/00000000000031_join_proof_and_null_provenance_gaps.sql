-- The foreign-key join proof and the NULLs the query makes, where the tracer lost track of them: a referencing column
-- equated twice from two rows, a referenced table that is partitioned (read with ONLY, or through one of its
-- partitions), a `*` before a grouping ordinal and under grouping sets, a CASE with no ELSE under a strict operator, a
-- LEFT JOIN a stored nullable column of the joined table has matched. The tables are those of migrations 28 and 29.

-- ---- a referencing column equated twice
-- the cross product pairs connections of different repositories: `r` is NULL for the pair
CREATE FUNCTION public.s31_two_rows_one_column() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections a
  CROSS JOIN s29_integrations.s29_connections b
  LEFT JOIN s29_integrations.s29_repositories r ON a.repository_id = r.id AND b.repository_id = r.id
$$;

-- the control: both equalities read one row
CREATE FUNCTION public.s31_one_row_twice() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_connections a
  CROSS JOIN s29_integrations.s29_connections b
  LEFT JOIN s29_integrations.s29_repositories r ON a.repository_id = r.id AND a.repository_id = r.id
$$;

-- ---- a partitioned referenced table
CREATE SCHEMA s31_parts;

CREATE TABLE s31_parts.s31_repos (
  id bigint PRIMARY KEY,
  name text NOT NULL
) PARTITION BY RANGE (id);
CREATE TABLE s31_parts.s31_repos_low PARTITION OF s31_parts.s31_repos FOR VALUES FROM (0) TO (100);
CREATE TABLE s31_parts.s31_repos_high PARTITION OF s31_parts.s31_repos FOR VALUES FROM (100) TO (200);

-- every connection has a repository of one of the partitions
CREATE TABLE s31_parts.s31_conns (
  id bigint PRIMARY KEY,
  repository_id bigint NOT NULL REFERENCES s31_parts.s31_repos (id)
);

-- what puts the tables above in the catalog, the partitions too
CREATE VIEW public.s31_catalog_probe AS
  SELECT c.id FROM s31_parts.s31_conns c
  JOIN s31_parts.s31_repos r ON r.id = c.repository_id
  JOIN s31_parts.s31_repos_low l ON l.id = c.id
  JOIN s31_parts.s31_repos_high h ON h.id = c.id;

-- the control: the key names a row of the partitioned table, which the join reads whole
CREATE FUNCTION public.s31_partitioned_parent() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s31_parts.s31_conns c
  LEFT JOIN s31_parts.s31_repos r ON c.repository_id = r.id
$$;

-- ONLY reads the partitioned table without its partitions, which hold every row
CREATE FUNCTION public.s31_only_parent() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s31_parts.s31_conns c
  LEFT JOIN ONLY s31_parts.s31_repos r ON c.repository_id = r.id
$$;

-- one partition: the key names a row of the table, not necessarily of this partition
CREATE FUNCTION public.s31_partition_child() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT h.name FROM s31_parts.s31_conns c
  LEFT JOIN s31_parts.s31_repos_high h ON c.repository_id = h.id
$$;

-- ---- a `*` before a grouping ordinal, and under grouping sets
-- ordinal 3 is `marker`, once `a.*` is expanded: the subtotal rows have no marker
CREATE FUNCTION public.s31_star_ordinal() RETURNS TABLE (id bigint, bio text, marker integer, n bigint) LANGUAGE sql STABLE AS $$
  SELECT a.*, 7 AS marker, count(*) AS n FROM public.s28_authors a GROUP BY a.id, a.bio, ROLLUP (3)
$$;

-- the grand-total row has neither `id` nor `bio`
CREATE FUNCTION public.s31_star_rollup() RETURNS TABLE (id bigint, bio text, n bigint) LANGUAGE sql STABLE AS $$
  SELECT a.*, count(*) AS n FROM public.s28_authors a GROUP BY ROLLUP (a.id, a.bio)
$$;

-- the control: `id` is in every grouping set, `bio` is left out by one
CREATE FUNCTION public.s31_star_kept() RETURNS TABLE (id bigint, bio text, n bigint) LANGUAGE sql STABLE AS $$
  SELECT a.*, count(*) AS n FROM public.s28_authors a GROUP BY a.id, ROLLUP (a.bio)
$$;

-- ---- a CASE with no ELSE under a strict operator and under NOT
-- account 2 has neither a label nor a flag; `kept` has an ELSE, and `secret_label` is NULL by the data alone
CREATE FUNCTION public.s31_case_rows() RETURNS TABLE (id bigint, label text, flag boolean, kept text, secret_label text) LANGUAGE sql STABLE AS $$
  SELECT a.id,
         (CASE WHEN a.id = 1 THEN a.name END) || '!',
         NOT (CASE WHEN a.id = 1 THEN true END),
         (CASE WHEN a.id = 1 THEN a.name ELSE 'x' END) || '!',
         (CASE WHEN a.id = 1 THEN a.secret ELSE 'x' END) || '!'
  FROM public.s20_accounts a
$$;

-- ---- a LEFT JOIN matched by a stored nullable column of the joined table
-- `bio` is NULL by the data for an author without one, so its non-null value says the author matched
CREATE FUNCTION public.s31_bio_matched_rows() RETURNS TABLE (id bigint, bio text) LANGUAGE sql STABLE AS $$
  SELECT a.id, a.bio
  FROM public.s28_books b LEFT JOIN public.s28_authors a ON a.id = b.author_id
  WHERE a.bio IS NOT NULL
$$;

GRANT EXECUTE ON FUNCTION
  public.s31_two_rows_one_column(), public.s31_one_row_twice(), public.s31_partitioned_parent(),
  public.s31_only_parent(), public.s31_partition_child(), public.s31_star_ordinal(), public.s31_star_rollup(),
  public.s31_star_kept(), public.s31_case_rows(), public.s31_bio_matched_rows()
TO anon, authenticated, service_role;
