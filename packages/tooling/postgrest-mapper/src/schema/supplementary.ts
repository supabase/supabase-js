import { relationKey } from '../keys'
import { TRUSTED_AGGREGATES } from '../tracer/trace'
import { SchemaAcquisitionError } from './errors'
import { withReadOnlyTransaction } from './db'
import { SUPPLEMENTARY_FORMAT } from './types'
import type { DbClient, Supplementary, SupplementaryRelation } from './types'
import { createWriteTargets } from './write-chain'

/** The names of the referencing (`conkey`) or the referenced (`confkey`) columns of the foreign key `k`, in key order */
const keyColumns = (k: string, side: 'referencing' | 'referenced'): string => {
  const [attnums, relation] =
    side === 'referencing' ? ['conkey', 'conrelid'] : ['confkey', 'confrelid']
  return `(select jsonb_agg(a.attname order by u.o)
           from unnest(${k}.${attnums}) with ordinality as u(n, o)
           join pg_attribute a on a.attrelid = ${k}.${relation} and a.attnum = u.n)`
}

/**
 * Whether the foreign key `k` compares every pair of its columns by the equality of one shared type: both columns have the
 * same type as declared (`atttypid`), and the operator the key checks the pair with (`conpfeqop`, PK = FK) is one of
 * `pg_catalog` whose two operands are that type. `text`/`text` with `texteq` and `int8`/`int8` with `int8eq` are;
 * `varchar`/`varchar` (checked by `texteq`), a domain, an enum, `citext`, and `text` columns whose referenced index uses
 * `bpchar_ops` (checked by `bpchareq`) are not, and neither is a key between two types (`int4` to `int8`, `timestamp` to
 * `timestamptz`, whose comparison reads the session time zone). The ordinary `=` of a join of the two columns, which is
 * what PostgREST writes, is the key's equality only then. It takes no operator resolution, and is the one fact every
 * proof that a key finds its row reads (`provesMatch`).
 */
const keyComparable = (k: string): string => `not exists (
  select 1
  from unnest(${k}.conkey, ${k}.confkey, ${k}.conpfeqop) as u(r, f, o)
  left join pg_attribute ra on ra.attrelid = ${k}.conrelid and ra.attnum = u.r
  left join pg_attribute fa on fa.attrelid = ${k}.confrelid and fa.attnum = u.f
  left join pg_operator op on op.oid = u.o
  where op.oid is null or op.oprnamespace <> 'pg_catalog'::regnamespace
    or ra.atttypid is distinct from fa.atttypid
    or op.oprleft is distinct from ra.atttypid or op.oprright is distinct from ra.atttypid)`

/**
 * The supplementary catalog query. `$1` is the exposed schema list (`text[]`), `$2` the `db-extra-search-path` list
 * (`text[]`); `search_path` must be empty so that `format_type`, `pg_get_viewdef` and `pg_get_constraintdef` qualify
 * every non-`pg_catalog` name.
 *
 * The planner part (`schemas` ... `casts`, minus the keys marked mapper-only) mirrors the planner's
 * `test/fixtures/supplementary.sql`. The SQL texts are not compared; `test/schema-acquire.test.ts` ("the planner part
 * equals the planner fixture") runs this query against the stack database and checks its output against the planner's
 * `supplementary.json`. Every array is ordered, so the output is deterministic.
 */
export const SUPPLEMENTARY_SQL = `
with recursive
exposed as (
  select oid from pg_namespace where nspname = any ($1::text[])
),
-- the schemas the planner looks a computed field or a cast type up in: exposed plus db-extra-search-path
covered as (
  select array(select distinct x from unnest($1::text[] || $2::text[]) x where x <> 'pg_catalog' order by x) as names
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
    and n.nspname = any ((select names from covered)::text[])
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
  where t.typtype = 'd' and n.nspname = any ((select names from covered)::text[])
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
),
-- every relation an exposed view selects from, transitively, through its rewrite rule
deps(oid) as (
  select c.oid from pg_class c where c.relkind in ('v', 'm') and c.relnamespace in (select oid from exposed)
  union
  select d.refobjid
  from deps
  join pg_rewrite r on r.ev_class = deps.oid
  join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass
                  and d.refclassid = 'pg_class'::regclass and d.refobjid <> deps.oid
),
-- the same, from each of them: the relations a view selects from, transitively, through its rewrite rule
reach(root, oid) as (
  select d.oid, d.oid from deps d
  union
  select reach.root, d.refobjid
  from reach
  join pg_rewrite r on r.ev_class = reach.oid and r.ev_type = '1'
  join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass
                  and d.refclassid = 'pg_class'::regclass and d.refobjid <> reach.oid
),
-- the statements a rule can take: the event of the rule (pg_rewrite.ev_type), the bit pg_relation_is_updatable sets for it
-- and the one pg_trigger.tgtype sets for the event of a trigger
statements(name, ev_type, event, trigger_bit) as (
  values ('insert', '3', 8, 4), ('update', '2', 4, 16), ('delete', '4', 16, 8)
),
-- the statements PostgreSQL refuses outright for a view: the view has a conditional INSTEAD rule for it and nothing that
-- takes the whole statement, neither an unconditional INSTEAD rule nor an INSTEAD OF trigger, and it does not rewrite a
-- statement to the table below when a qualified rule is there ("Views with conditional DO INSTEAD rules are not
-- automatically updatable", rewriteHandler.c, RewriteQuery). A table does: the rows the condition leaves out are written
-- to it. An unconditional rule has no qualification (ev_qual is the empty node tree '<>')
refused(oid, name) as (
  select distinct w.ev_class, s.name
  from pg_rewrite w
  join pg_class v on v.oid = w.ev_class and v.relkind = 'v'
  join statements s on s.ev_type = w.ev_type
  where w.is_instead and w.ev_enabled in ('O', 'A') and w.ev_qual::text <> '<>'
    and not exists (select 1 from pg_rewrite u
                    where u.ev_class = w.ev_class and u.ev_type = w.ev_type and u.is_instead
                      and u.ev_enabled in ('O', 'A') and u.ev_qual::text = '<>')
    and not exists (select 1 from pg_trigger t
                    where t.tgrelid = w.ev_class and not t.tgisinternal and t.tgenabled in ('O', 'A')
                      and (t.tgtype & 64) <> 0 and (t.tgtype & s.trigger_bit) <> 0)
),
rel as (
  select c.oid, n.nspname, c.relname, (c.relnamespace in (select oid from exposed)) as is_exposed,
    jsonb_build_object(
      'schema', n.nspname, 'name', c.relname,
      'kind', c.relkind,
      -- the type of a row of the relation as format_type writes it: how a function that takes the row names its argument
      'rowType', format_type(c.reltype, null),
      'columns', (select coalesce(jsonb_agg(jsonb_build_object(
                    'name', a.attname, 'attnum', a.attnum,
                    'type', format_type(a.atttypid, a.atttypmod),
                    'notNull', a.attnotnull, 'hasDefault', a.atthasdef,
                    'identity', case a.attidentity when 'a' then 'always' when 'd' then 'by default' end,
                    'generated', case a.attgenerated when 's' then 'stored' when 'v' then 'virtual' end,
                    'updatable', pg_column_is_updatable(c.oid, a.attnum, false)
                  ) order by a.attnum), '[]')
                  from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped),
      'viewDefinition', case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid) end,
      -- a statement PostgreSQL refuses outright (refused) is not one the view takes, whatever pg_relation_is_updatable says of
      -- the view without its rules
      'updatable', (select jsonb_build_object(
                      'insert', (u.ev & 8) <> 0 and not exists (select 1 from refused f where f.oid = c.oid and f.name = 'insert'),
                      'update', (u.ev & 4) <> 0 and not exists (select 1 from refused f where f.oid = c.oid and f.name = 'update'),
                      'delete', (u.ev & 16) <> 0 and not exists (select 1 from refused f where f.oid = c.oid and f.name = 'delete'))
                    from (select pg_relation_is_updatable(c.oid, false) as ev) u),
      -- mapper-only: what a write through a view can bypass (a view's predicates are enforced for the rows it returns,
      -- not for the rows a write produces)
      -- 'local' or 'cascaded' (the option a WITH CHECK OPTION without a kind stores), null for a view without one.
      -- PostgreSQL reads the value of the option in any case and stores the spelling it was given (check_option=CASCADED)
      'checkOption', (select lower(substring(o from length('check_option=') + 1))
                      from unnest(c.reloptions) o where o like 'check_option=%'),
      -- only a trigger that fires in a normal session counts: 'O' (origin) and 'A' (always), not 'D' (disabled) or 'R'
      -- (replica only)
      'insteadTriggers', jsonb_build_object(
        'insert', exists (select 1 from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal
                          and t.tgenabled in ('O', 'A') and (t.tgtype & 64) <> 0 and (t.tgtype & 4) <> 0),
        'update', exists (select 1 from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal
                          and t.tgenabled in ('O', 'A') and (t.tgtype & 64) <> 0 and (t.tgtype & 16) <> 0)),
      -- the same for the triggers of the views and tables the view selects from, transitively: a write to the view is
      -- rewritten to a write to one of them, which an INSTEAD OF trigger there takes. Only a view PostgreSQL can
      -- rewrite the write of (pg_relation_is_updatable, triggers counted: an aggregate or a join is not) has one, and
      -- none for a statement the view refuses itself (refused): PostgreSQL stops there and never rewrites it to the views below.
      -- reach also holds what a predicate reads: querySupplementary narrows this to the views a write is rewritten
      -- through, from the one relation each selects from
      'insteadTriggersBelow', jsonb_build_object(
        'insert', (pg_relation_is_updatable(c.oid, true) & 8) <> 0
                  and not exists (select 1 from refused f where f.oid = c.oid and f.name = 'insert')
                  and exists (select 1 from reach x join pg_trigger t on t.tgrelid = x.oid
                              where x.root = c.oid and x.oid <> c.oid and not t.tgisinternal
                                and t.tgenabled in ('O', 'A') and (t.tgtype & 64) <> 0 and (t.tgtype & 4) <> 0),
        'update', (pg_relation_is_updatable(c.oid, true) & 4) <> 0
                  and not exists (select 1 from refused f where f.oid = c.oid and f.name = 'update')
                  and exists (select 1 from reach x join pg_trigger t on t.tgrelid = x.oid
                              where x.root = c.oid and x.oid <> c.oid and not t.tgisinternal
                                and t.tgenabled in ('O', 'A') and (t.tgtype & 64) <> 0 and (t.tgtype & 16) <> 0)),
      -- only a rule that fires in a normal session counts, as a trigger does: 'O' (origin) and 'A' (always), not 'D'
      -- (disabled) or 'R' (replica only; rewriteHandler.c, matchLocks). A rule of the relation takes the statement before
      -- any view is rewritten, and answers it with its own RETURNING list. A conditional rule counts: whether it takes a
      -- given row is not known. A view's only rule for a statement that is conditional takes nothing: PostgreSQL refuses
      -- the statement (refused)
      'insteadRules', (select jsonb_object_agg(s.name, exists (
                         select 1 from pg_rewrite w
                         where w.ev_class = c.oid and w.is_instead and w.ev_enabled in ('O', 'A') and w.ev_type = s.ev_type)
                         and not exists (select 1 from refused f where f.oid = c.oid and f.name = s.name))
                       from statements s),
      -- the same for the relations the view selects from, transitively: a write to the view is rewritten to a write to
      -- one of them, which a rule there takes, and PostgreSQL then ignores every check option of the query (an INSTEAD OF
      -- trigger does not: it runs first, then the tuple it returns is checked against the options of the views above
      -- it). Only a view PostgreSQL can rewrite the statement of has one (pg_relation_is_updatable, triggers counted).
      -- reach also holds what a predicate reads: querySupplementary narrows this to the relations the statement is
      -- rewritten through. A rule cannot be disabled on a view (ALTER TABLE ... DISABLE RULE is for tables), and
      -- pg_relation_is_updatable reads a table as updatable before it reads its rules: it never counts a rule that does not fire
      'insteadRulesBelow', (select jsonb_object_agg(s.name, (pg_relation_is_updatable(c.oid, true) & s.event) <> 0
                              and not exists (select 1 from refused f where f.oid = c.oid and f.name = s.name)
                              and exists (
                                select 1 from reach x join pg_rewrite w on w.ev_class = x.oid
                                where x.root = c.oid and x.oid <> c.oid and w.is_instead
                                  and w.ev_enabled in ('O', 'A') and w.ev_type = s.ev_type))
                            from statements s),
      -- a policy can hide a row of the table from the role that reads it
      'rowSecurity', c.relrowsecurity,
      -- the foreign keys every row of the table satisfies as a statement sees it: validated and not deferrable. A
      -- foreign key is not inherited, yet a scan of a parent returns the rows of its children: such a table has none
      -- (the partitions of a partitioned table are checked against its keys, so it keeps them). A key to a partitioned
      -- table is cloned onto each partition of it, as a constraint that names the partition: it guarantees a row in
      -- the whole table, not in that partition, so only the key of the table itself is kept.
      'enforcedKeys', case when c.relkind = 'p' or (c.relkind = 'r' and not exists (select 1 from pg_inherits i where i.inhparent = c.oid)) then
        (select coalesce(jsonb_agg(jsonb_build_object(
           'columns', ${keyColumns('k', 'referencing')},
           'referencedSchema', rn.nspname, 'referencedTable', rc.relname,
           'referencedColumns', ${keyColumns('k', 'referenced')},
           'comparable', ${keyComparable('k')}
         ) order by k.conname), '[]')
         from pg_constraint k
         join pg_class rc on rc.oid = k.confrelid
         join pg_namespace rn on rn.oid = rc.relnamespace
         where k.conrelid = c.oid and k.contype = 'f' and k.convalidated and not k.condeferrable
           and (k.conparentid = 0 or not rc.relispartition))
        else '[]'::jsonb end
    ) as item
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'v', 'm', 'p', 'f')
    and (c.relnamespace in (select oid from exposed)
         or (c.oid in (select oid from deps) and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')))
)
select jsonb_build_object(
  'format', ${SUPPLEMENTARY_FORMAT},
  'schemas', to_jsonb((select names from covered)),
  'relations', coalesce((select jsonb_agg(item order by nspname, relname) from rel where is_exposed), '[]'),
  'referencedRelations', coalesce((select jsonb_agg(item order by nspname, relname) from rel where not is_exposed), '[]'),
  -- the foreign keys of the relations outside the exposed schemas that an exposed view selects from (mapper-only): the
  -- key a view extends (a view's relationship carries the base table's constraint name) is declared there
  'referencedForeignKeys', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', r.nspname, 'table', r.relname, 'constraint', k.conname, 'validated', k.convalidated,
      'columns', ${keyColumns('k', 'referencing')}, 'referencedColumns', ${keyColumns('k', 'referenced')},
      'comparable', ${keyComparable('k')}
    ) order by r.nspname, r.relname, k.conname)
    from pg_constraint k
    join rel r on r.oid = k.conrelid
    where k.contype = 'f' and not r.is_exposed
  ), '[]'),
  -- the tables of the exposed schemas that have children by ordinary inheritance (INHERITS; a partitioned table's
  -- partitions are no such children): a foreign key is not inherited, yet a scan of the parent returns the rows of its
  -- children, so the key of the parent does not hold for them
  'inheritanceParents', coalesce((
    select jsonb_agg(jsonb_build_object('schema', c.nspname, 'name', c.relname) order by c.nspname, c.relname)
    from rel c
    where c.is_exposed
      and exists (select 1 from pg_class p where p.oid = c.oid and p.relkind in ('r', 'f'))
      and exists (select 1 from pg_inherits i where i.inhparent = c.oid)
  ), '[]'),
  -- the same for the relations outside the exposed schemas that an exposed view selects from (mapper-only)
  'referencedInheritanceParents', coalesce((
    select jsonb_agg(jsonb_build_object('schema', c.nspname, 'name', c.relname) order by c.nspname, c.relname)
    from rel c
    where not c.is_exposed
      and exists (select 1 from pg_class p where p.oid = c.oid and p.relkind in ('r', 'f'))
      and exists (select 1 from pg_inherits i where i.inhparent = c.oid)
  ), '[]'),
  -- the operators and aggregates outside pg_catalog that an unqualified use in a function body may resolve to instead of
  -- the builtin one (mapper-only), in any schema, since the path of a body is only known per function: every operator
  -- (a user operator of any name is a function, and may return a set), and the aggregates the tracer proves something about
  'userOperators', coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('schema', o.nspname, 'name', o.oprname, 'left', o.lname, 'right', o.rname))
                     order by o.nspname, o.oprname, o.lname, o.rname)
    from (
      -- the operand types of an equality only (a view's text keeps no operator for IS DISTINCT FROM, so the tracer asks which
      -- equality could have been chosen): a polymorphic operand has none, it fits any
      select distinct n.nspname, op.oprname,
        case when op.oprname = '=' and lt.typtype <> 'p' then format_type(op.oprleft, null) end as lname,
        case when op.oprname = '=' and rt.typtype <> 'p' then format_type(op.oprright, null) end as rname
      from pg_operator op
      join pg_namespace n on n.oid = op.oprnamespace
      left join pg_type lt on lt.oid = op.oprleft
      left join pg_type rt on rt.oid = op.oprright
      where op.oprnamespace <> 'pg_catalog'::regnamespace
    ) o
  ), '[]'),
  'userFunctions', coalesce((
    select jsonb_agg(jsonb_build_object('schema', n.nspname, 'name', f.proname) order by n.nspname, f.proname)
    from (select distinct pronamespace, proname from pg_proc
          where proname in (${TRUSTED_AGGREGATES.map((n) => `'${n}'`).join(', ')}) and prokind in ('f', 'a')
            and pronamespace <> 'pg_catalog'::regnamespace) f
    join pg_namespace n on n.oid = f.pronamespace
  ), '[]'),
  'composites', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', c.relname,
      'attributes', (select coalesce(jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'attnum', a.attnum) order by a.attnum), '[]')
                     from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
    ) order by n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'c' and c.relnamespace in (select oid from exposed)
  ), '[]'),
  'foreignKeys', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'table', c.relname, 'constraint', k.conname, 'validated', k.convalidated,
      'columns', ${keyColumns('k', 'referencing')}, 'referencedColumns', ${keyColumns('k', 'referenced')},
      'comparable', ${keyComparable('k')}
    ) order by n.nspname, c.relname, k.conname)
    from pg_constraint k
    join pg_class c on c.oid = k.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where k.contype = 'f' and c.relnamespace in (select oid from exposed)
  ), '[]'),
  'functions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', p.proname,
      -- the identity of the overload as the server writes it (search_path is empty: every name is qualified, quoted where it needs it)
      'signature', p.oid::regprocedure::text,
      'argTypes', (select coalesce(jsonb_agg(format_type(t, null) order by o), '[]')
                   from unnest(coalesce(p.proargtypes::oid[], '{}')) with ordinality as u(t, o)),
      'volatility', p.provolatile,
      -- the trailing input arguments that have a default: a call may leave them out
      'defaults', p.pronargdefaults,
      'returns', jsonb_build_object(
        'kind', case when rt.oid in (select oid from composite_types) then 'composite' else 'scalar' end,
        'setof', p.proretset,
        'type', format_type(p.prorettype, null),
        -- what the catalog calls the result type (mapper-only): a domain is one datum however long its chain, a pseudo type has no attributes
        'typtype', rt.typtype),
      'outColumns', case when p.proallargtypes is not null and p.proargmodes is not null
                         and exists (select 1 from unnest(p.proargmodes) m where m in ('t', 'b', 'o')) then
                      (select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.proargnames[o.i], ''), case when o.total = 1 then 'pgrst_call' else 'column' || o.n end), 'type', format_type(p.proallargtypes[o.i], null),
                                                                  -- how the routine declares the column (mapper-only)
                                                                  'mode', case p.proargmodes[o.i] when 't' then 'table' when 'b' then 'inout' else 'out' end) order by o.i)
                       from (select i, row_number() over (order by i) as n, count(*) over () as total
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('t', 'b', 'o')) o)
                    end,
      'language', l.lanname,
      'source', case when l.lanname = 'sql' and p.prosrc <> '' then p.prosrc end,
      -- the routine metadata a proof or a call descriptor needs (mapper-only): STRICT, and the mode of every input argument
      'strict', p.proisstrict,
      -- the other entries of pg_proc of this schema and name, of any kind and owner (mapper-only): a call by the name may resolve to
      -- one of them or be ambiguous between them, whether or not the filter below lists it
      'siblings', (select count(*) from pg_proc q where q.pronamespace = p.pronamespace and q.proname = p.proname and q.oid <> p.oid),
      'argModes', case when p.proargmodes is null then (select coalesce(jsonb_agg('in'::text), '[]') from generate_series(1, p.pronargs))
                       else (select coalesce(jsonb_agg(case p.proargmodes[i] when 'b' then 'inout' when 'v' then 'variadic' else 'in' end order by i), '[]')
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('i', 'b', 'v'))
                  end,
      -- whether the default of every input argument is the NULL constant (mapper-only): pg_get_function_arg_default counts
      -- the OUT columns too, so the inputs are numbered by their place in proargmodes. A call that leaves out such an argument sends NULL
      'nullDefaults', (select coalesce(jsonb_agg(coalesce(pg_get_function_arg_default(p.oid, a.i) ~ '^NULL(::.+)?$', false) order by a.i), '[]')
                       from generate_series(1, coalesce(array_length(p.proargmodes, 1), p.pronargs)) a(i)
                       where p.proargmodes is null or p.proargmodes[a.i] in ('i', 'b', 'v')),
      -- the value of the function's own SET search_path as stored (mapper-only: its body runs along it)
      'searchPath', (select substr(c, length('search_path=') + 1) from unnest(p.proconfig) c where c like 'search_path=%'),
      'argNames', case when p.proargnames is null then null
                       when p.proargmodes is null then to_jsonb(p.proargnames)
                       else (select coalesce(jsonb_agg(coalesce(p.proargnames[i], '') order by i), '[]')
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('i', 'b', 'v'))
                  end
    ) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type rt on rt.oid = p.prorettype
    join pg_language l on l.oid = p.prolang
    where p.prokind = 'f'
      and p.pronamespace in (select oid from exposed)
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
        'type', format_type(p.prorettype, null),
        -- what the catalog calls the result type (mapper-only): a domain is one datum however long its chain, a pseudo type has no attributes
        'typtype', rt.typtype),
      'outColumns', case when p.proallargtypes is not null and p.proargmodes is not null
                         and exists (select 1 from unnest(p.proargmodes) m where m in ('t', 'b', 'o')) then
                      (select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.proargnames[o.i], ''), case when o.total = 1 then 'pgrst_call' else 'column' || o.n end), 'type', format_type(p.proallargtypes[o.i], null),
                                                                  -- how the routine declares the column (mapper-only)
                                                                  'mode', case p.proargmodes[o.i] when 't' then 'table' when 'b' then 'inout' else 'out' end) order by o.i)
                       from (select i, row_number() over (order by i) as n, count(*) over () as total
                             from generate_subscripts(p.proargmodes, 1) i where p.proargmodes[i] in ('t', 'b', 'o')) o)
                    end
    ) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type rt on rt.oid = p.prorettype
    where p.prokind = 'f'
      and n.nspname = any ((select names from covered)::text[])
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
               else n.nspname <> all ($1::text[])
          end
  ), '[]'),
  'types', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname, 'kind', t.typtype,
      'base', case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end,
      'notNull', t.typnotnull,
      'element', case when el.oid is not null then format_type(el.oid, null) end
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    left join pg_type el on el.typarray = t.oid
    where n.nspname = any ((select names from covered)::text[])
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
  'enums', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname,
      'labels', (select coalesce(jsonb_agg(e.enumlabel order by e.enumsortorder), '[]') from pg_enum e where e.enumtypid = t.oid)
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where t.typtype = 'e' and t.typnamespace in (select oid from exposed)
  ), '[]'),
  -- the enums the exposed schemas refer to from outside them (mapper-only): a column, an argument or a result of an
  -- exposed relation or function, directly, as an array element or through a domain. Their schema is not exposed, so
  -- they are no enums: the printer keeps them in a private dictionary
  'referencedEnums', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', t.typname,
      'labels', (select coalesce(jsonb_agg(e.enumlabel order by e.enumsortorder), '[]') from pg_enum e where e.enumtypid = t.oid)
    ) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where t.typtype = 'e' and t.oid in (select oid from reachable_types)
      and t.typnamespace not in (select oid from exposed) and n.nspname <> 'pg_catalog'
  ), '[]'),
  -- the types the reachable ones are made of (mapper-only): what types lists for the covered schemas, for the reachable
  -- ones outside them, of every kind but an enum (referencedEnums). A domain over a type outside the covered schemas
  -- (citext, a composite, a range) is resolved only where the chain's end is listed: it ends in a type that is none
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
      and n.nspname <> all ((select names from covered)::text[]) and n.nspname <> 'pg_catalog'
  ), '[]'),
  -- the names of the types of pg_catalog (mapper-only), array types as _name: the tracer tells a type it owns from an
  -- application type of a lookalike name (pg_tag, _void) by this list, not by the spelling
  'catalogTypes', coalesce((
    select jsonb_agg(t.typname order by t.typname collate "C")
    from pg_type t
    where t.typnamespace = 'pg_catalog'::regnamespace
  ), '[]'),
  'jsonSchemaChecks', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', r.nspname, 'table', r.relname, 'constraint', k.conname,
      'definition', pg_get_constraintdef(k.oid),
      'columns', (select coalesce(jsonb_agg(a.attname order by u.ord), '[]')
                  from unnest(k.conkey) with ordinality as u(attnum, ord)
                  join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.attnum),
      'validated', k.convalidated
    ) order by r.nspname, r.relname, k.conname)
    from pg_constraint k
    join rel r on r.oid = k.conrelid
    where k.contype = 'c' and pg_get_constraintdef(k.oid) ~ 'json(b)?_matches_schema'
  ), '[]')
) as doc
`

/**
 * Reads the supplementary catalog of the given schemas over a single connection, inside a read-only transaction
 * that is always rolled back.
 */
export function acquireSupplementary(
  db: DbClient,
  schemas: string[],
  extraSearchPath: string[]
): Promise<Supplementary> {
  return withReadOnlyTransaction(db, (tx) => querySupplementary(tx, schemas, extraSearchPath))
}

/**
 * The query alone, for a caller that already holds a read-only transaction (`withReadOnlyTransaction`).
 * `extraSearchPath` is the `db-extra-search-path` of the config (`extraSearchPath(config)`).
 */
export async function querySupplementary(
  db: DbClient,
  schemas: string[],
  extraSearchPath: string[]
): Promise<Supplementary> {
  const rows = await db.query(SUPPLEMENTARY_SQL, [schemas, extraSearchPath])
  const doc = rows[0]?.doc
  if (typeof doc !== 'object' || doc === null) {
    throw new SchemaAcquisitionError(
      'database',
      'the supplementary catalog query returned no document'
    )
  }
  const supplementary = doc as Supplementary
  await restrictTriggersBelow(supplementary)
  return supplementary
}

/**
 * The SQL says a relation below the view has a trigger or a rule (`reach`, which also holds what a WHERE or a sublink
 * reads) and that PostgreSQL can rewrite the view's write. It does not say the write is rewritten to that relation: a view
 * whose only tie to one is a predicate updates another relation. Walk the views from the view down through the one
 * relation each selects from, and keep the statement only when that chain reaches a relation that takes it: a view with a
 * trigger for it, or a relation with a rule for it, and only the kind of interception it finds stays (a trigger or a rule
 * in a predicate takes nothing). A relation the chain leaves the catalog at, or a definition the parser cannot read, keeps
 * what the SQL said.
 */
async function restrictTriggersBelow(doc: Supplementary): Promise<void> {
  const modes = ['insert', 'update', 'delete'] as const
  type Mode = (typeof modes)[number]
  // an INSTEAD OF trigger is for an INSERT or an UPDATE of a view only
  const below = (r: SupplementaryRelation, mode: Mode): boolean =>
    (mode !== 'delete' && r.insteadTriggersBelow[mode]) || r.insteadRulesBelow[mode]
  const takes = (r: SupplementaryRelation, mode: Mode): boolean =>
    (mode !== 'delete' && r.insteadTriggers[mode]) || r.insteadRules[mode]
  const drop = (r: SupplementaryRelation, mode: Mode): void => {
    if (mode !== 'delete') r.insteadTriggersBelow[mode] = false
    r.insteadRulesBelow[mode] = false
  }
  const all = [...doc.relations, ...doc.referencedRelations]
  const candidates = all.filter(
    (r) => r.kind === 'v' && r.viewDefinition !== null && modes.some((mode) => below(r, mode))
  )
  if (candidates.length === 0) return
  const targetOf = await createWriteTargets()
  const byKey = new Map(all.map((r) => [relationKey(r.schema, r.name), r]))
  for (const root of candidates) {
    for (const mode of modes) {
      if (!below(root, mode)) continue
      let current = root
      const seen = new Set<string>()
      for (;;) {
        const key = relationKey(current.schema, current.name)
        if (seen.has(key)) break
        seen.add(key)
        const { target } = await targetOf(current)
        if (target === undefined) break
        if (target === null) {
          drop(root, mode)
          break
        }
        const next = byKey.get(target)
        if (!next) break
        if (takes(next, mode)) {
          // the walk found what takes the statement, so what else is in reach (a predicate reads it) takes nothing: a
          // rule of the relation takes the statement before a trigger does
          if (next.insteadRules[mode]) {
            if (mode !== 'delete') root.insteadTriggersBelow[mode] = false
          } else root.insteadRulesBelow[mode] = false
          break
        }
        if (next.kind !== 'v' || next.viewDefinition === null) {
          drop(root, mode)
          break
        }
        current = next
      }
    }
  }
}

/** `server_version_num` of the connected server. */
export async function readPgVersionNum(db: DbClient): Promise<number> {
  const rows = await db.query("select current_setting('server_version_num')::int as v")
  const value = Number(rows[0]?.v)
  if (!Number.isInteger(value)) {
    throw new SchemaAcquisitionError('database', 'could not read server_version_num')
  }
  return value
}
