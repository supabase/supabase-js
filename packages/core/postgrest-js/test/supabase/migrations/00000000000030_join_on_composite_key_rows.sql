-- A LEFT JOIN on a foreign key of several columns finds a row only when the columns it equates are those of one row of
-- the table that holds the key: the pair of two rows need not be in the referenced table. The tables are those of
-- migration 29 (`s29_pair_connections` holds the key `(org_id, repo_id)` of `s29_pair_repositories`).

-- both columns are read from one alias, next to a second alias of the same table: the join always finds its row
CREATE FUNCTION public.s30_cross_join_one_alias() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_pair_connections c1
  CROSS JOIN s29_integrations.s29_pair_connections c2
  LEFT JOIN s29_integrations.s29_pair_repositories r ON c1.org_id = r.org_id AND c1.repo_id = r.repo_id
$$;

-- one column from each alias: the pair (c1.org_id, c2.repo_id) need not be a repository
CREATE FUNCTION public.s30_split_aliases() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM s29_integrations.s29_pair_connections c1
  CROSS JOIN s29_integrations.s29_pair_connections c2
  LEFT JOIN s29_integrations.s29_pair_repositories r ON c1.org_id = r.org_id AND c2.repo_id = r.repo_id
$$;

-- the columns of a subquery that joins the table to itself come from two rows
CREATE FUNCTION public.s30_self_join_subquery() RETURNS TABLE (repo_name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.name FROM (
    SELECT a.org_id, b.repo_id FROM s29_integrations.s29_pair_connections a
    JOIN s29_integrations.s29_pair_connections b ON true
  ) c
  LEFT JOIN s29_integrations.s29_pair_repositories r ON c.org_id = r.org_id AND c.repo_id = r.repo_id
$$;
