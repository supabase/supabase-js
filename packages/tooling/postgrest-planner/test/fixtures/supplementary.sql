-- Supplementary catalog for postgrest-planner (format 1). Run with the extra search path of the PostgREST
-- configuration (db-extra-search-path) as a psql variable, in array literal form:
--   psql -v extra_search_path='{public,extensions}' -f supplementary.sql
-- The exposed schemas below must match the db-schemas config. The catalog covers the exposed schemas and every
-- schema of the extra search path: that list is recorded as `schemas`.
-- search_path is emptied so format_type() qualifies every non-pg_catalog type, matching the schema dump.
set search_path = '';
with recursive s as (
  select '{public,personal,graphql_public}'::text[] as exposed,
         array(select distinct x from unnest('{public,personal,graphql_public}'::text[] || :'extra_search_path'::text[]) x
               where x <> 'pg_catalog' order by x) as covered
),
-- the types a function returns as a row: a composite, record, or a domain over one (transitively): PostgreSQL
-- expands such a domain like its composite (funcapi.c), so it is not a scalar whatever its own typtype says
composite_types(oid) as (
  select t.oid from pg_type t where t.typtype = 'c' or t.oid = 'pg_catalog.record'::regtype
  union
  select t.oid from pg_type t join composite_types c on t.typtype = 'd' and t.typbasetype = c.oid
),
-- the functions and aggregates of the covered schemas named like a builtin aggregate that a call with one argument may
-- reach: count(x) prefers one whose argument fits x to the builtin count(any)
overloads as (
  select p.oid, p.proargtypes
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.proname in ('count', 'sum', 'avg', 'min', 'max')
    and p.prokind in ('f', 'a')
    and p.pronargs >= 1 and p.pronargs - p.pronargdefaults <= 1
    and n.nspname = any ((select covered from s)::text[])
),
-- the types an implicit cast matters for: the first argument of those, the element type of an array (the argument
-- may be VARIADIC) and the base type of a domain (a domain is resolved as its base), transitively
overload_targets(oid) as (
  select o.proargtypes[0] from overloads o
  union
  select case when t.typtype = 'd' then t.typbasetype else t.typelem end
  from overload_targets ot
  join pg_type t on t.oid = ot.oid
  where t.typtype = 'd' or (t.typcategory = 'A' and t.typelem <> 0)
),
exposed as (
  select oid from pg_namespace where nspname = any ((select exposed from s)::text[])
),
-- the functions of the exposed schemas that functions lists (an extension's members are left out)
exposed_functions as (
  select p.oid, p.prorettype, p.proargtypes, p.proallargtypes
  from pg_proc p
  where p.prokind = 'f' and p.pronamespace in (select oid from exposed)
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
-- the types an exposed relation, composite type or function names: a column, an attribute, an argument or a result, and
-- the domains of the covered schemas, which a body may cast to whether an exposed object names them or not
type_roots(oid) as (
  select a.atttypid
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  where c.relnamespace in (select oid from exposed) and c.relkind in ('r', 'v', 'm', 'p', 'f', 'c')
    and a.attnum > 0 and not a.attisdropped
  union
  select t.oid from pg_type t join pg_namespace n on n.oid = t.typnamespace
  where t.typtype = 'd' and n.nspname = any ((select covered from s)::text[])
  union
  select f.prorettype from exposed_functions f
  union
  select unnest(coalesce(f.proargtypes::oid[], '{}')) from exposed_functions f
  union
  select unnest(f.proallargtypes) from exposed_functions f
),
-- those types and the ones they are made of, transitively: the base type of a domain, the element type of an array
reachable_types(oid) as (
  select oid from type_roots
  union
  select case when t.typtype = 'd' then t.typbasetype else t.typelem end
  from reachable_types r
  join pg_type t on t.oid = r.oid
  where t.typtype = 'd' or (t.typcategory = 'A' and t.typelem <> 0)
)
select jsonb_pretty(jsonb_build_object(
  'format', 1,
  'schemas', to_jsonb((select covered from s)),
  'relations', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', c.relname, 'kind', c.relkind,
      'columns', (select coalesce(jsonb_agg(jsonb_build_object('name', a.attname, 'attnum', a.attnum) order by a.attnum), '[]')
                  from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
    ) order by n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'v', 'm', 'p', 'f')
      and n.nspname = any ((select exposed from s)::text[])
  ), '[]'),
  'composites', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', c.relname,
      'attributes', (select coalesce(jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'attnum', a.attnum) order by a.attnum), '[]')
                     from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
    ) order by n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'c' and n.nspname = any ((select exposed from s)::text[])
  ), '[]'),
  'foreignKeys', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'table', c.relname, 'constraint', k.conname, 'validated', k.convalidated,
      -- every pair is compared by the pg_catalog equality of one shared type (same rule as the mapper's acquisition)
      'comparable', not exists (
        select 1
        from unnest(k.conkey, k.confkey, k.conpfeqop) as u(r, f, o)
        left join pg_attribute ra on ra.attrelid = k.conrelid and ra.attnum = u.r
        left join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = u.f
        left join pg_operator op on op.oid = u.o
        where op.oid is null or op.oprnamespace <> 'pg_catalog'::regnamespace
          or ra.atttypid is distinct from fa.atttypid
          or op.oprleft is distinct from ra.atttypid or op.oprright is distinct from ra.atttypid)
    ) order by n.nspname, c.relname, k.conname)
    from pg_constraint k
    join pg_class c on c.oid = k.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where k.contype = 'f' and n.nspname = any ((select exposed from s)::text[])
  ), '[]'),
  -- the tables that have children by ordinary inheritance (INHERITS; a partitioned table's partitions are no such
  -- children): a foreign key is not inherited, yet a scan of the parent returns the rows of its children
  'inheritanceParents', coalesce((
    select jsonb_agg(jsonb_build_object('schema', n.nspname, 'name', c.relname) order by n.nspname, c.relname)
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'f') and n.nspname = any ((select exposed from s)::text[])
      and exists (select 1 from pg_inherits i where i.inhparent = c.oid)
  ), '[]'),
  'functions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', p.proname,
      'argTypes', (select coalesce(jsonb_agg(format_type(t, null) order by o), '[]')
                   from unnest(coalesce(p.proargtypes::oid[], '{}')) with ordinality as u(t, o)),
      'volatility', p.provolatile,
      -- the trailing input arguments that have a default: a call may leave them out
      'defaults', p.pronargdefaults,
      'returns', jsonb_build_object(
        'kind', case when rt.oid in (select oid from composite_types) then 'composite' else 'scalar' end,
        'setof', p.proretset,
        'type', format_type(p.prorettype, null)),
      'outColumns', case when p.proallargtypes is not null and p.proargmodes is not null
                         and exists (select 1 from unnest(p.proargmodes) m where m in ('t', 'b', 'o')) then
                      (select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.proargnames[o.i], ''), case when o.total = 1 then 'pgrst_call' else 'column' || o.n end), 'type', format_type(p.proallargtypes[o.i], null)) order by o.i)
                       from (select i, row_number() over (order by i) as n, count(*) over () as total
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('t', 'b', 'o')) o)
                    end
    ) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type rt on rt.oid = p.prorettype
    where p.prokind = 'f'
      and n.nspname = any ((select exposed from s)::text[])
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  ), '[]'),
  'searchPathFunctions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', p.proname,
      'argTypes', (select coalesce(jsonb_agg(format_type(t, null) order by o), '[]')
                   from unnest(coalesce(p.proargtypes::oid[], '{}')) with ordinality as u(t, o)),
      'volatility', p.provolatile,
      -- the trailing input arguments that have a default: a call may leave them out
      'defaults', p.pronargdefaults,
      'returns', jsonb_build_object(
        'kind', case when rt.oid in (select oid from composite_types) then 'composite' else 'scalar' end,
        'setof', p.proretset,
        'type', format_type(p.prorettype, null)),
      'outColumns', case when p.proallargtypes is not null and p.proargmodes is not null
                         and exists (select 1 from unnest(p.proargmodes) m where m in ('t', 'b', 'o')) then
                      (select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.proargnames[o.i], ''), case when o.total = 1 then 'pgrst_call' else 'column' || o.n end), 'type', format_type(p.proallargtypes[o.i], null)) order by o.i)
                       from (select i, row_number() over (order by i) as n, count(*) over () as total
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('t', 'b', 'o')) o)
                    end
    ) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type rt on rt.oid = p.prorettype
    where p.prokind = 'f'
      and n.nspname = any ((select covered from s)::text[])
      and case when exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
               -- a member of an extension (postgis alone has hundreds): listed, in any covered schema, only where a
               -- lookup can reach it: the first argument of a computed field or relationship is the row type of a
               -- relation (or an array of one: VARIADIC) and the others, if any, have defaults, and a function with
               -- OUT columns describes the rows of an RPC
               then (p.pronargs >= 1 and p.pronargs - p.pronargdefaults <= 1
                    and (exists (select 1 from pg_class c where c.reltype = p.proargtypes[0])
                         -- or an array of one, which is a candidate when its argument is VARIADIC
                         or exists (select 1 from pg_type at join pg_class c on c.reltype = at.typelem
                                    where at.oid = p.proargtypes[0] and at.typcategory = 'A')))
                    or exists (select 1 from unnest(p.proargmodes) m where m in ('t', 'b', 'o'))
               else n.nspname <> all ((select exposed from s)::text[])
          end
  ), '[]'),
  'types', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname, 'kind', t.typtype,
      'base', case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end,
      'element', case when el.oid is not null then format_type(el.oid, null) end
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    left join pg_type el on el.typarray = t.oid
    where n.nspname = any ((select covered from s)::text[])
      and n.nspname <> 'pg_catalog'
      and t.typtype in ('b', 'c', 'd', 'e', 'm', 'r')
  ), '[]'),
  'casts', coalesce((
    select jsonb_agg(jsonb_build_object(
      'source', format_type(c.castsource, null), 'target', format_type(c.casttarget, null), 'method', c.castmethod
    ) order by format_type(c.castsource, null), format_type(c.casttarget, null), c.oid)
    from pg_cast c
    join pg_type st on st.oid = c.castsource
    join pg_type tt on tt.oid = c.casttarget
    where st.typnamespace <> 'pg_catalog'::regnamespace or tt.typnamespace <> 'pg_catalog'::regnamespace
  ), '[]'),
  'aggregates', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', p.proname,
      'argTypes', (select coalesce(jsonb_agg(format_type(t, null) order by o), '[]')
                   from unnest(coalesce(p.proargtypes::oid[], '{}')) with ordinality as u(t, o)),
      'defaults', p.pronargdefaults
    ) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.oid in (select oid from overloads) and p.prokind = 'a'
  ), '[]'),
  'implicitCasts', coalesce((
    select jsonb_agg(jsonb_build_object(
      'source', format_type(c.castsource, null), 'target', format_type(c.casttarget, null)
    ) order by format_type(c.castsource, null), format_type(c.casttarget, null), c.oid)
    from pg_cast c
    where c.castcontext = 'i' and c.casttarget in (select oid from overload_targets)
  ), '[]'),
  -- the enums the exposed schemas refer to from outside them: a column, an argument or a result of an exposed relation
  -- or function, directly, as an array element or through a domain. Without these two sections a domain chain that
  -- leaves the covered schemas is not followed to its end
  'referencedEnums', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname,
      'labels', (select coalesce(jsonb_agg(e.enumlabel order by e.enumsortorder), '[]') from pg_enum e where e.enumtypid = t.oid)
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where t.typtype = 'e' and t.oid in (select oid from reachable_types)
      and t.typnamespace not in (select oid from exposed) and n.nspname <> 'pg_catalog'
  ), '[]'),
  -- the types the reachable ones are made of: what types lists for the covered schemas, for the reachable ones outside
  -- them, of every kind but an enum (referencedEnums)
  'referencedTypes', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname, 'kind', t.typtype,
      'base', case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end,
      'notNull', t.typnotnull,
      'element', case when el.oid is not null then format_type(el.oid, null) end
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    left join pg_type el on el.typarray = t.oid
    where t.oid in (select oid from reachable_types) and t.typtype in ('b', 'c', 'd', 'm', 'r')
      and n.nspname <> all ((select covered from s)::text[]) and n.nspname <> 'pg_catalog'
  ), '[]')
));
