import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from 'pg'
import {
  SchemaAcquisitionError,
  acquireSchema,
  buildFunctionTraceInputs,
  buildJsonSchemaInput,
  buildTraceCatalog,
  checkSnapshot,
  connectPg,
  createTracer,
  exposedSchemas,
  jsonSchemaToTs,
  nodeExec,
  querySupplementary,
  readSnapshot,
  serializeSnapshot,
  snapshotFromSchema,
  withReadOnlyTransaction,
  writeSnapshot,
  type AcquiredSchema,
  type DbConnection,
  type ExecFn,
  type SchemaSource,
} from '../src'
import { stackDbUrl } from './support/acquired'

/**
 * Integration tests against the running postgrest-js test stack (`nx test:infra postgrest-js`): the Supabase CLI
 * project in packages/core/postgrest-js/test, containers `supabase_db_test` and `supabase_rest_test`. Docker must
 * be reachable (DOCKER_CONTEXT is inherited). Nothing here commits to that database: a test that needs an object it
 * does not have creates it in a transaction that is rolled back.
 */
const WORKDIR = resolve(__dirname, '../../../core/postgrest-js/test')
/** The rule facts of a relation, per statement: the ones named are the statements a rule takes */
const rules = (taken: { insert?: boolean; update?: boolean; delete?: boolean }) => ({
  insert: false,
  update: false,
  delete: false,
  ...taken,
})
const NO_RULES = rules({})
const LOCAL: SchemaSource = {
  source: 'supabase-local',
  workdir: WORKDIR,
  supabaseCommand: ['npx', 'supabase'],
}
const PLANNER_FIXTURE = resolve(
  __dirname,
  '../../postgrest-planner/test/fixtures/supplementary.json'
)
// The same generator with an extra search path that also names the cast_* schemas of the fixture database
const PLANNER_FIXTURE_SEARCH_PATH = resolve(
  __dirname,
  '../../postgrest-planner/test/fixtures/supplementary-search-path.json'
)

describe('schema acquisition from the supabase-local stack', () => {
  let schema: AcquiredSchema
  let dbUrl: string

  beforeAll(async () => {
    schema = await acquireSchema(LOCAL)
    dbUrl = await stackDbUrl()
  }, 120_000)

  test('the dump is the PostgREST schema cache', () => {
    const dump = JSON.parse(schema.dump)
    expect(Object.keys(dump)).toEqual(
      expect.arrayContaining(['dbTables', 'dbRelationships', 'dbRoutines'])
    )
    expect(dump.dbTables.length).toBeGreaterThan(10)
    expect(dump.dbRelationships.length).toBeGreaterThan(5)
    // canonical text: sorted keys, compact
    expect(schema.dump).toBe(JSON.stringify(JSON.parse(schema.dump)))
    expect(schema.postgrestVersion).toBe('16.8')
  })

  test('the config carries the exposed schemas and no credentials', () => {
    expect(schema.config['db-schemas']).toBe('public,personal,graphql_public')
    expect(schema.config['db-extra-search-path']).toBeDefined()
    expect(schema.config).not.toHaveProperty('db-uri')
    expect(schema.config).not.toHaveProperty('jwt-secret')
    expect(JSON.stringify(schema)).not.toMatch(/authenticator:postgres@|super-secret-jwt/)
  })

  test('the server version is the database major', () => {
    expect(schema.pgVersionNum).toBeGreaterThanOrEqual(150000)
  })

  test('the supplementary catalog has a view definition, a SQL function body and a validated foreign key', () => {
    const { supplementary } = schema
    const view = supplementary.relations.find(
      (r) => r.schema === 'public' && r.name === 'active_users'
    )
    expect(view?.kind).toBe('v')
    expect(view?.viewDefinition).toMatch(/FROM public\.users/i)
    expect(view?.updatable).toEqual({ insert: true, update: true, delete: true })
    // DISTINCT: only its triggers make it writable, which `pg_relation_is_updatable(oid, false)` does not count
    expect(supplementary.relations.find((r) => r.name === 'trigger_writable_view')).toMatchObject({
      updatable: { insert: false, update: false, delete: false },
      insteadTriggers: { insert: true, update: true },
      insteadRules: NO_RULES,
      checkOption: null,
    })
    // a trigger for one statement is not one for the other
    expect(
      supplementary.relations.find((r) => r.name === 'update_only_trigger_view')
    ).toMatchObject({ insteadTriggers: { insert: false, update: true } })
    expect(view).toMatchObject({
      insteadTriggers: { insert: false, update: false },
      insteadRules: NO_RULES,
      checkOption: null,
    })
    // a CHECK OPTION does not keep an INSTEAD OF trigger or an INSTEAD rule from taking the write
    expect(
      supplementary.relations.find((r) => r.name === 'vw_checked_trigger_notes')
    ).toMatchObject({
      checkOption: 'local',
      insteadTriggers: { insert: true, update: false },
      insteadRules: NO_RULES,
    })
    expect(supplementary.relations.find((r) => r.name === 'vw_checked_rule_notes')).toMatchObject({
      checkOption: 'local',
      insteadTriggers: { insert: false, update: false },
      insteadRules: rules({ insert: true }),
    })
    // the rule of the inner view is below the outer one, whose own CHECK OPTION it makes void; a trigger below is no such
    expect(
      supplementary.relations.find((r) => r.name === 'vw_outer_checked_rule_notes')
    ).toMatchObject({
      checkOption: 'local',
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ insert: true }),
    })
    expect(
      supplementary.relations.find((r) => r.name === 'vw_outer_checked_trigger_notes')
    ).toMatchObject({
      checkOption: 'local',
      insteadTriggers: { insert: false, update: false },
      insteadRulesBelow: NO_RULES,
    })
    expect(view).toMatchObject({ insteadRulesBelow: NO_RULES })
    // a rule is told per statement: the table's own, the view's own, and the one of a view below, which a view over it that
    // PostgreSQL writes through reaches. A trigger's views have no rule below
    const named = (name: string) => supplementary.relations.find((r) => r.name === name)
    expect(named('s53_archive')).toMatchObject({
      insteadRules: rules({ delete: true }),
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s53_ruled_delete')).toMatchObject({
      insteadRules: rules({ delete: true }),
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s53_over_ruled_delete')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ delete: true }),
    })
    expect(named('s53_over_over_ruled_delete')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ delete: true }),
    })
    expect(named('vw_checked_rule_notes')).toMatchObject({
      insteadRules: rules({ insert: true }),
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s53_insert_ruled')).toMatchObject({ insteadRules: rules({ insert: true }) })
    expect(named('s53_checked_delete_triggered')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: NO_RULES,
    })
    const table = supplementary.relations.find((r) => r.schema === 'public' && r.name === 'users')
    expect(table?.columns.find((c) => c.name === 'username')).toMatchObject({
      notNull: true,
      type: 'text',
    })
    const fn = supplementary.functions.find((f) => f.schema === 'public' && f.name === 'get_status')
    expect(fn).toMatchObject({ language: 'sql', argNames: ['name_param'] })
    expect(fn?.source).toMatch(/select/i)
    expect(
      supplementary.foreignKeys.find((k) => k.constraint === 'user_notes_author_fkey')
    ).toMatchObject({ schema: 'personal', table: 'user_notes', validated: true })
    expect(supplementary.enums.find((e) => e.name === 'user_status')?.labels).toEqual([
      'ONLINE',
      'OFFLINE',
    ])
    expect(supplementary.referencedRelations).toEqual(expect.any(Array))
    // ordinary inheritance only: the partitioned table of the stack, whose partitions enforce its key, is not listed
    expect(supplementary.inheritanceParents).toEqual([
      { schema: 'public', name: 'inh_projects' },
      { schema: 'public', name: 's99_inh_parent' },
    ])
    expect(supplementary.referencedInheritanceParents).toEqual([
      { schema: 'inh_private', name: 'projects' },
    ])
  })

  // `pg_rewrite.ev_enabled` says when a rule fires (`rewriteHandler.c`, `matchLocks`): 'O' (origin, the default) and 'A'
  // (always) in a normal session, 'D' (disabled) never and 'R' (replica) only under `session_replication_role = replica`.
  // A rule that does not fire takes nothing, as a trigger that does not fire takes nothing (`tgenabled`)
  test('a rule counts only where it fires in a normal session, whichever statement it is for', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    const DELETE_RULE = { insteadRules: rules({ delete: true }), insteadRulesBelow: NO_RULES }
    // the DELETE rules of the archives are the same rule: the origin one is the default, the always one fires under any
    // replication role too
    expect(named('s55_archive_origin')).toMatchObject(DELETE_RULE)
    expect(named('s55_archive_always')).toMatchObject(DELETE_RULE)
    // disabled, and enabled for the replica role only: neither takes a DELETE of a normal session
    expect(named('s55_archive_disabled')).toMatchObject({ insteadRules: NO_RULES })
    expect(named('s55_archive_replica')).toMatchObject({ insteadRules: NO_RULES })
    // and the same one level up
    expect(named('s55_over_archive_origin')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ delete: true }),
    })
    expect(named('s55_over_archive_disabled')).toMatchObject({ insteadRulesBelow: NO_RULES })
    expect(named('s55_over_archive_replica')).toMatchObject({ insteadRulesBelow: NO_RULES })
    // the INSERT and UPDATE rules of a table: a view over it has them below
    expect(named('s55_stored_enabled')).toMatchObject({
      insteadRules: rules({ insert: true, update: true }),
    })
    expect(named('s55_checked_over_enabled_rules')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ insert: true, update: true }),
    })
    // the rules of this table are disabled (INSERT) and replica-only (UPDATE)
    expect(named('s55_stored_disabled')).toMatchObject({ insteadRules: NO_RULES })
    expect(named('s55_checked_over_disabled_rules')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: NO_RULES,
    })
  })

  // Migration 56: a rule takes the statement it is for and no other, wherever it fires (the table's own, one enabled always,
  // a conditional one, the view's own, and the one of a table below a view). A view that only a predicate ties to the table
  // has none below: PostgreSQL rewrites its writes to another table
  test('a rule is told per statement, and below a view only where the statement is rewritten to it', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    expect(named('s56_ruled')).toMatchObject({
      insteadRules: rules({ insert: true, update: true }),
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s56_insert_ruled')).toMatchObject({ insteadRules: rules({ insert: true }) })
    expect(named('s56_update_ruled')).toMatchObject({ insteadRules: rules({ update: true }) })
    expect(named('s56_always')).toMatchObject({
      insteadRules: rules({ insert: true, update: true }),
    })
    // a conditional rule counts: whether it takes a row is not known
    expect(named('s56_conditional')).toMatchObject({
      insteadRules: rules({ insert: true, update: true }),
    })
    expect(named('s56_rule_view')).toMatchObject({
      insteadRules: rules({ insert: true, update: true }),
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s56_over_ruled')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ insert: true, update: true }),
    })
    expect(named('s56_over_over_ruled')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: rules({ insert: true, update: true }),
    })
    expect(named('s56_over_insert_ruled')).toMatchObject({
      insteadRulesBelow: rules({ insert: true }),
    })
    expect(named('s56_reads_ruled')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s56_plain')).toMatchObject({ insteadRules: NO_RULES })
  })

  // Migration 63: PostgreSQL refuses a statement of a view whose only INSTEAD rule for it is conditional ("Views with
  // conditional DO INSTEAD rules are not automatically updatable"), though the view is automatically updatable without the
  // rule. Nothing takes the statement then; a trigger or an unconditional rule beside the conditional one does. The rule of
  // a table is no refusal: the rows the condition leaves out are written to the table
  test('a statement a view only has a conditional rule for is taken by no rule and written by no one', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    // the INSERT is refused; the UPDATE of the view is the database's own
    expect(named('s63_cond_insert')).toMatchObject({
      updatable: { insert: false, update: true, delete: true },
      insteadRules: NO_RULES,
      insteadTriggers: { insert: false, update: false },
    })
    expect(named('s63_cond_update')).toMatchObject({
      updatable: { insert: true, update: false, delete: true },
      insteadRules: NO_RULES,
    })
    // a view over the refused view: its INSERT is rewritten to the refused one, which takes nothing, so no rule is below it
    expect(named('s63_outer_cond_insert')).toMatchObject({
      insteadRules: NO_RULES,
      insteadRulesBelow: NO_RULES,
    })
    // the controls: a trigger or an unconditional rule beside the conditional one takes the INSERT
    expect(named('s63_cond_trigger')).toMatchObject({
      insteadTriggers: { insert: true, update: false },
      insteadRules: rules({ insert: true }),
    })
    expect(named('s63_cond_both')).toMatchObject({
      updatable: { insert: true, update: true, delete: true },
      insteadRules: rules({ insert: true }),
    })
    // the other control: the conditional rules of a table (migration 56) still count
    expect(named('s56_conditional')).toMatchObject({
      updatable: { insert: true, update: true, delete: true },
      insteadRules: rules({ insert: true, update: true }),
    })
  })

  // Migration 65: a view that refuses a statement itself does not rewrite it to the view below, so the INSTEAD OF trigger
  // there takes nothing of it (the statement never reaches it). The control is the same forwarding view without the rule
  test('a trigger below a view that refuses the statement does not take it', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    expect(named('s65_outer_update_refused')).toMatchObject({
      updatable: { insert: true, update: false, delete: true },
      insteadRules: NO_RULES,
      insteadTriggers: { insert: false, update: false },
      insteadTriggersBelow: { insert: false, update: false },
      insteadRulesBelow: NO_RULES,
    })
    expect(named('s60_outer_update_trigger')).toMatchObject({
      updatable: { insert: true, update: true, delete: true },
      insteadTriggersBelow: { insert: false, update: true },
    })
  })

  // Migration 58: the relations a predicate reads are never written, so the view inherits the kind of interception the
  // write reaches (the one the walk through the view's single relation finds) and no other
  test('a view inherits the trigger or the rule its write reaches, not the one a predicate reads', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    const TRIGGER = {
      insteadTriggersBelow: { insert: true, update: false },
      insteadRulesBelow: NO_RULES,
    }
    const RULE = {
      insteadTriggersBelow: { insert: false, update: false },
      insteadRulesBelow: rules({ insert: true }),
    }
    // the write goes to a trigger; a rule is in a predicate
    expect(named('s58_trigger_over_rule_predicate')).toMatchObject(TRIGGER)
    // the write goes to a rule; a trigger is in a predicate
    expect(named('s58_rule_over_trigger_predicate')).toMatchObject(RULE)
    // the controls: nothing of the other kind is in reach
    expect(named('s58_trigger_only')).toMatchObject(TRIGGER)
    expect(named('s58_rule_only')).toMatchObject(RULE)
  })

  // Migration 60: a rule wins over a trigger on one view, so the view above answers with the rule: its trigger flag is
  // cleared at the rule (the same walk as migration 58). The statement the rule and the trigger do not both take keeps its
  // own account, and what an outer view forwards of the computed column is the printer's to say, not this flag's
  test('a view above a rule and a trigger on one view is taken by the rule, for the statement of the rule', () => {
    const named = (name: string) => schema.supplementary.relations.find((r) => r.name === name)
    const triggers = (taken: { insert?: boolean; update?: boolean }) => ({
      insert: false,
      update: false,
      ...taken,
    })
    // the inner view has both, for the INSERT: its own account is its own trigger and its own rule
    expect(named('s60_insert_both')).toMatchObject({
      insteadTriggers: triggers({ insert: true }),
      insteadRules: rules({ insert: true }),
    })
    // the outer view below which they are inherits the rule, and not the trigger
    expect(named('s60_outer_insert_both')).toMatchObject({
      insteadTriggersBelow: triggers({}),
      insteadRulesBelow: rules({ insert: true }),
    })
    expect(named('s60_outer_update_both')).toMatchObject({
      insteadTriggersBelow: triggers({}),
      insteadRulesBelow: rules({ update: true }),
    })
    // the controls: a rule alone, and a trigger alone (migration 24 under the view of migration 60)
    expect(named('s60_outer_insert_rule')).toMatchObject({
      insteadTriggersBelow: triggers({}),
      insteadRulesBelow: rules({ insert: true }),
    })
    expect(named('s60_outer_update_trigger')).toMatchObject({
      insteadTriggersBelow: triggers({ update: true }),
      insteadRulesBelow: NO_RULES,
    })
  })

  test('a table lists the foreign keys every row of it satisfies, and whether row security can hide its rows', () => {
    const { supplementary } = schema
    const find = (name: string) =>
      [...supplementary.relations, ...supplementary.referencedRelations].find(
        (r) => r.name === name
      )
    // validated and not deferrable: listed, from the referencing columns to the referenced ones
    expect(find('s29_connections')).toMatchObject({
      rowSecurity: false,
      enforcedKeys: [
        {
          columns: ['repository_id'],
          referencedSchema: 's29_integrations',
          referencedTable: 's29_repositories',
          referencedColumns: ['id'],
        },
      ],
    })
    expect(find('s29_pair_connections')?.enforcedKeys).toEqual([
      {
        columns: ['org_id', 'repo_id'],
        referencedSchema: 's29_integrations',
        referencedTable: 's29_pair_repositories',
        referencedColumns: ['org_id', 'repo_id'],
        comparable: true,
      },
    ])
    expect(find('s29_unvalidated_connections')?.enforcedKeys).toEqual([])
    expect(find('s29_deferrable_connections')?.enforcedKeys).toEqual([])
    expect(find('s29_guarded_repositories')?.rowSecurity).toBe(true)
    // a foreign key is not inherited, yet a scan of the parent returns the rows of its children: the key says nothing
    expect(find('inh_projects')?.enforcedKeys).toEqual([])
    expect(find('inh_archived_projects')?.enforcedKeys).toEqual([])
    // the control: a partitioned table, whose partitions are checked against the key of the parent
    expect(find('inh_part_projects')?.enforcedKeys).toHaveLength(1)
    expect(find('s29_catalog_probe')?.enforcedKeys).toEqual([])
    // a key to a partitioned table is cloned onto each partition, naming it: only the key of the table itself holds for
    // every row of it
    expect(find('s31_conns')?.enforcedKeys).toEqual([
      {
        columns: ['repository_id'],
        referencedSchema: 's31_parts',
        referencedTable: 's31_repos',
        referencedColumns: ['id'],
        comparable: true,
      },
    ])
  })

  test('the planner part equals the planner fixture', () => {
    const expected = JSON.parse(readFileSync(PLANNER_FIXTURE, 'utf8'))
    expect(schema.supplementary).toMatchObject(expected)
  })

  test('the planner part follows the extra search path: the catalog covers every path schema', async () => {
    const connection = await connectPg(dbUrl)
    try {
      const supplementary = await withReadOnlyTransaction(connection, (tx) =>
        querySupplementary(tx, exposedSchemas(schema.config), [
          'public',
          'extensions',
          'cast_a',
          'cast_b',
          'cast_c',
          'arr_a',
          'arr_b',
          'ext_owned',
          'agg_a',
          'agg_b',
          'agg_c',
          'und_a',
          'und_b',
        ])
      )
      const expected = JSON.parse(readFileSync(PLANNER_FIXTURE_SEARCH_PATH, 'utf8'))
      expect(supplementary).toMatchObject(expected)
      // a path schema outside `db-schemas` brings its functions and its types, not its relations
      expect(supplementary.schemas).toEqual(expect.arrayContaining(['cast_a', 'extensions']))
      expect(
        supplementary.searchPathFunctions?.some(
          (f) => f.schema === 'extensions' && f.name === 'label'
        )
      ).toBe(true)
      // a member of an extension is kept for resolution (the lookup must not skip it) but not printed as an exposed function
      expect(
        supplementary.searchPathFunctions?.some(
          (f) => f.schema === 'ext_owned' && f.name === 'ext_label'
        )
      ).toBe(true)
      expect(
        supplementary.functions.some((f) => f.name === 'ext_label' && f.schema === 'ext_owned')
      ).toBe(false)
      expect(supplementary.relations.some((r) => r.schema === 'cast_a')).toBe(false)
    } finally {
      await connection.close()
    }
  }, 60_000)

  test('the tracer takes the catalog: a view column of a NOT NULL base column is non-null', async () => {
    const catalog = buildTraceCatalog(schema.supplementary)
    const view = catalog.relations.find((r) => r.name === 'active_users')!
    const tracer = await createTracer({ pgVersion: 17 })
    const result = await tracer.trace({
      sql: view.definition!,
      columns: view.columns.map((c) => c.name),
      catalog,
    })
    expect(result.error).toBeUndefined()
    const username = view.columns.findIndex((c) => c.name === 'username')
    expect(result.columns[username].nullable).toBe(false)
    const functions = buildFunctionTraceInputs(schema.supplementary, { searchPath: ['public'] })
    expect(functions.length).toBeGreaterThan(0)
    expect(functions.every((f) => f.input.sql.length > 0)).toBe(true)
  })

  test('the acquisition is read-only: a write in the transaction is rejected and nothing persists', async () => {
    const db: DbConnection = await connectPg(dbUrl)
    try {
      await expect(
        withReadOnlyTransaction(db, (tx) => tx.query('create table public.mapper_ro_probe (x int)'))
      ).rejects.toThrow(/read-only transaction/)
      // the failed transaction was rolled back, so the connection is usable again
      const rows = await db.query("select to_regclass('public.mapper_ro_probe') as t")
      expect(rows[0].t).toBeNull()
    } finally {
      await db.close()
    }
  })

  describe('snapshot', () => {
    let dir: string
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'mapper-snapshot-'))
    })
    afterAll(() => rmSync(dir, { recursive: true, force: true }))

    test('round-trips byte-stable and feeds acquireSchema', async () => {
      const path = join(dir, 'nested', 'postgrest-schema.json')
      expect(await writeSnapshot(path, schema)).toEqual({ changed: true })
      const first = readFileSync(path, 'utf8')
      expect(first).toBe(serializeSnapshot(snapshotFromSchema(schema)))
      expect(Object.keys(JSON.parse(first))).toEqual([
        'format',
        'postgrest',
        'pgVersionNum',
        'config',
        'supplementaryFormat',
        'supplementary',
        'dump',
      ])

      const fromFile = await acquireSchema({ source: 'snapshot', path })
      expect(fromFile).toEqual(schema)
      // writing what was read changes nothing, byte for byte
      expect(await writeSnapshot(path, fromFile)).toEqual({ changed: false })
      expect(readFileSync(path, 'utf8')).toBe(first)
      expect((await readSnapshot(path)).postgrest).toEqual({ release: schema.postgrestVersion })
    })

    // a whole acquisition (supabase status, three docker execs, the catalog) is far past a test's default budget
    let again: AcquiredSchema
    beforeAll(async () => {
      again = await acquireSchema(LOCAL)
    }, 120_000)

    test('a second acquisition of the unchanged stack is identical, and --check says so', async () => {
      const path = join(dir, 'again.json')
      await writeSnapshot(path, schema)
      expect(await checkSnapshot(path, again)).toEqual({ ok: true })
    })

    test('check detects drift and never writes', async () => {
      const path = join(dir, 'drift.json')
      await writeSnapshot(path, schema)
      const drifted: AcquiredSchema = {
        ...schema,
        pgVersionNum: schema.pgVersionNum + 1,
        supplementary: {
          ...schema.supplementary,
          relations: schema.supplementary.relations.slice(1),
        },
      }
      const before = readFileSync(path, 'utf8')
      const check = await checkSnapshot(path, drifted)
      expect(check).toMatchObject({ ok: false, reason: 'drift' })
      if (!check.ok) {
        expect(check.differences).toEqual(
          expect.arrayContaining([
            { path: '/pgVersionNum', kind: 'changed' },
            expect.objectContaining({ path: '/supplementary/relations/0/name' }),
          ])
        )
      }
      expect(readFileSync(path, 'utf8')).toBe(before)
      expect(await checkSnapshot(join(dir, 'absent.json'), schema)).toMatchObject({
        ok: false,
        reason: 'missing',
      })
    })

    test('a snapshot of the format before the column `updatable` fact is refused, not read as writable nowhere', async () => {
      const path = join(dir, 'stale.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      // the shape of format 1: no column of any relation says whether it can be written
      const dropUpdatable = (column: Record<string, unknown>) => {
        const { updatable: _updatable, ...rest } = column
        return rest
      }
      const stale = {
        ...good,
        format: 1,
        supplementary: {
          ...good.supplementary,
          relations: good.supplementary.relations.map(
            (r: { columns: Record<string, unknown>[] }) => ({
              ...r,
              columns: r.columns.map(dropUpdatable),
            })
          ),
        },
      }
      require('node:fs').writeFileSync(path, JSON.stringify(stale))
      await expect(readSnapshot(path)).rejects.toThrow(
        /unsupported snapshot format 1 \(this version reads format 14\); re-acquire the snapshot/
      )
      await expect(acquireSchema({ source: 'snapshot', path })).rejects.toMatchObject({
        code: 'snapshot-invalid',
      })
    })

    test('a snapshot of the format before the INSTEAD OF triggers of a statement is refused, not read as without triggers', async () => {
      const path = join(dir, 'stale-triggers.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      // the shape of format 2: one boolean for the triggers of both statements
      const stale = {
        ...good,
        format: 2,
        supplementary: {
          ...good.supplementary,
          relations: good.supplementary.relations.map(
            (r: { insteadTriggers: { insert: boolean; update: boolean } }) => ({
              ...r,
              insteadTriggers: r.insteadTriggers.insert || r.insteadTriggers.update,
            })
          ),
        },
      }
      require('node:fs').writeFileSync(path, JSON.stringify(stale))
      await expect(readSnapshot(path)).rejects.toThrow(
        /unsupported snapshot format 2 \(this version reads format 14\); re-acquire the snapshot/
      )
    })

    test('a CHECK OPTION spelled in capitals is acquired as the lower case the snapshot reads back', async () => {
      // PostgreSQL parses the option case-insensitively and stores the spelling it was given (`check_option=CASCADED`)
      const client = new Client({ connectionString: dbUrl })
      await client.connect()
      try {
        await client.query('begin')
        await client.query(`create view public.s47_capitals with (check_option = 'CASCADED')
          as select id, note from public.s43_notes where id > 0`)
        await client.query(`create view public.s47_mixed with (check_option = 'Local')
          as select id, note from public.s43_notes where id > 0`)
        // read the way an acquisition reads it
        await client.query(`set local search_path = ''`)
        const supplementary = await querySupplementary(
          { query: async (sql, params) => (await client.query(sql, params)).rows },
          ['public'],
          []
        )
        const optionOf = (name: string) =>
          supplementary.relations.find((r) => r.name === name)?.checkOption
        expect(optionOf('s47_capitals')).toBe('cascaded')
        expect(optionOf('s47_mixed')).toBe('local')
        // the control: a lower case option is read as it was
        expect(optionOf('s45_cascaded_noted')).toBe('cascaded')
        const path = join(dir, 'capitals.json')
        await writeSnapshot(path, { ...schema, supplementary })
        await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      } finally {
        await client.query('rollback')
        await client.end()
      }
    })

    test('a snapshot of format 8, whose CHECK OPTION fact does not tell LOCAL from CASCADED, is refused and must be re-acquired', async () => {
      const path = join(dir, 'format-8.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      require('node:fs').writeFileSync(path, JSON.stringify({ ...good, format: 8 }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /unsupported snapshot format 8 \(this version reads format 14\); re-acquire the snapshot/
      )
      // the control: the same snapshot of the current format is read
      require('node:fs').writeFileSync(path, JSON.stringify(good))
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
    })

    test('a snapshot of format 11, without the type names pg_catalog owns, is refused, and a malformed inventory is rejected', async () => {
      const path = join(dir, 'format-11.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      // the inventory the acquisition read: the types of pg_catalog, `int8` and its array type `_int8` among them
      expect(good.supplementary.catalogTypes).toEqual(
        expect.arrayContaining(['int8', '_int8', 'void'])
      )
      require('node:fs').writeFileSync(path, JSON.stringify({ ...good, format: 11 }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /unsupported snapshot format 11 \(this version reads format 14\); re-acquire the snapshot/
      )
      const write = (supplementary: Record<string, unknown>) =>
        require('node:fs').writeFileSync(path, JSON.stringify({ ...good, supplementary }))
      // the control: the snapshot as it was acquired
      write(good.supplementary)
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      const { catalogTypes: _dropped, ...without } = good.supplementary
      write(without)
      await expect(readSnapshot(path)).rejects.toThrow(
        /supplementary\.catalogTypes: expected an array of type names/
      )
      write({ ...good.supplementary, catalogTypes: ['int8', 8] })
      await expect(readSnapshot(path)).rejects.toThrow(
        /supplementary\.catalogTypes: expected an array of type names/
      )
    })

    test('a snapshot of format 7, which can hold the earlier trigger classification, is refused and must be re-acquired', async () => {
      const path = join(dir, 'format-7.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      require('node:fs').writeFileSync(path, JSON.stringify({ ...good, format: 7 }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /unsupported snapshot format 7 \(this version reads format 14\); re-acquire the snapshot/
      )
      // the control: the same snapshot of the current format is read
      require('node:fs').writeFileSync(path, JSON.stringify(good))
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
    })

    test('a snapshot of format 3, without whether a domain is NOT NULL, is refused, and a type without the fact is rejected', async () => {
      const path = join(dir, 'format-3.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      const types: Record<string, unknown>[] = good.supplementary.types
      // the acquisition reads what the catalog says of a domain: the control, then the same type without the fact
      const required = types.find((t) => t.name === 's24_required_text')
      expect(required).toMatchObject({ kind: 'd', notNull: true })
      // a domain over one is not NOT NULL itself: what it excludes is read down the chain
      expect(types.find((t) => t.name === 's24_required_slug')).toMatchObject({
        kind: 'd',
        notNull: false,
      })
      require('node:fs').writeFileSync(path, JSON.stringify({ ...good, format: 3 }))
      await expect(readSnapshot(path)).rejects.toThrow(/unsupported snapshot format 3/)
      const write = (edit: (type: Record<string, unknown>) => Record<string, unknown>) =>
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              types: types.map((t) => (t === required ? edit(t) : t)),
            },
          })
        )
      write((t) => t)
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      write(({ notNull: _dropped, ...t }) => t)
      await expect(readSnapshot(path)).rejects.toThrow(
        /supplementary\.types\[\d+\]\.notNull: expected a boolean/
      )
    })

    test('a current-format snapshot without the write facts of a relation is rejected, naming the fact', async () => {
      const path = join(dir, 'malformed-writes.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      const relations: Record<string, unknown>[] = good.supplementary.relations
      const index = relations.findIndex((r) => r.name === 'trigger_writable_view')
      expect(index).toBeGreaterThanOrEqual(0)
      const write = (edit: (relation: Record<string, unknown>) => Record<string, unknown>) =>
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              relations: relations.map((r, i) => (i === index ? edit(r) : r)),
            },
          })
        )
      // the control: the snapshot as it was acquired reads
      write((r) => r)
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      // the boolean of format 2
      write((r) => ({ ...r, insteadTriggers: true }))
      await expect(readSnapshot(path)).rejects.toThrow(
        new RegExp(`supplementary\\.relations\\[${index}\\]\\.insteadTriggers: expected an object`)
      )
      // a statement missing, a fact missing, a column without its fact
      write((r) => ({ ...r, insteadTriggers: { insert: true } }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /insteadTriggers\.update: expected a boolean/
      )
      write(({ insteadRulesBelow: _dropped, ...r }) => r)
      await expect(readSnapshot(path)).rejects.toThrow(/insteadRulesBelow: expected an object/)
      write((r) => ({ ...r, insteadRules: { insert: false, update: false } }))
      await expect(readSnapshot(path)).rejects.toThrow(/insteadRules\.delete: expected a boolean/)
      // the booleans of format 10
      write((r) => ({ ...r, insteadRules: false }))
      await expect(readSnapshot(path)).rejects.toThrow(/insteadRules: expected an object/)
      // the kind of CHECK OPTION: the boolean of format 8 and an option PostgreSQL does not have are refused
      write((r) => ({ ...r, checkOption: true }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /checkOption: expected 'local', 'cascaded' or null/
      )
      write((r) => ({ ...r, checkOption: 'both' }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /checkOption: expected 'local', 'cascaded' or null/
      )
      write(({ checkOption: _dropped, ...r }) => r)
      await expect(readSnapshot(path)).rejects.toThrow(
        /checkOption: expected 'local', 'cascaded' or null/
      )
      write((r) => ({ ...r, checkOption: 'cascaded' }))
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      // the type of its row, as the server writes it
      write(({ rowType: _dropped, ...r }) => r)
      await expect(readSnapshot(path)).rejects.toThrow(/rowType: expected a type name/)
      // the signature of a function, as the server writes it
      const functions: Record<string, unknown>[] = good.supplementary.functions
      require('node:fs').writeFileSync(
        path,
        JSON.stringify({
          ...good,
          supplementary: {
            ...good.supplementary,
            functions: functions.map(({ signature: _dropped, ...f }) => f),
          },
        })
      )
      await expect(readSnapshot(path)).rejects.toThrow(
        /supplementary\.functions\[0\]\.signature: expected a function signature/
      )
      // which defaults of a function are NULL: one boolean per input argument
      const taking = functions.findIndex((f) => (f.argTypes as string[]).length > 0)
      expect(taking).toBeGreaterThanOrEqual(0)
      const nullDefaults = functions[taking]!.nullDefaults as boolean[]
      for (const damaged of [
        undefined,
        'no',
        [],
        [...nullDefaults, false],
        nullDefaults.map(() => 0),
      ]) {
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              functions: functions.map((f, k) =>
                k === taking ? { ...f, nullDefaults: damaged } : f
              ),
            },
          })
        )
        await expect(readSnapshot(path)).rejects.toThrow(
          new RegExp(
            `supplementary\\.functions\\[${taking}\\]\\.nullDefaults: expected one boolean per input argument`
          )
        )
      }
      // how many trailing input arguments have a default: an integer up to the argument count, and no NULL default
      // marker before them
      const defaulted = functions.findIndex((f) => (f.defaults as number) > 0)
      expect(defaulted).toBeGreaterThanOrEqual(0)
      const target = functions[defaulted]!
      const argCount = (target.argTypes as string[]).length
      const withFunction = (change: Record<string, unknown>) =>
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              functions: functions.map((f, k) => (k === defaulted ? { ...f, ...change } : f)),
            },
          })
        )
      for (const damaged of [undefined, '1', 1.5, -1, argCount + 1]) {
        withFunction({ defaults: damaged })
        await expect(readSnapshot(path)).rejects.toThrow(
          new RegExp(
            `supplementary\\.functions\\[${defaulted}\\]\\.defaults: expected an integer up to the input arguments`
          )
        )
      }
      // a NULL default marker on an argument that has no default
      withFunction({
        defaults: 0,
        nullDefaults: (target.nullDefaults as boolean[]).map(() => true),
      })
      await expect(readSnapshot(path)).rejects.toThrow(
        new RegExp(
          `supplementary\\.functions\\[${defaulted}\\]\\.nullDefaults: expected NULL defaults among the trailing arguments that have a default`
        )
      )
      // controls: the committed counts, and a default count of every length with its markers inside the suffix
      withFunction({})
      await expect(readSnapshot(path)).resolves.toBeDefined()
      withFunction({
        defaults: argCount,
        nullDefaults: (target.nullDefaults as boolean[]).map(() => true),
      })
      await expect(readSnapshot(path)).resolves.toBeDefined()
      // whether a function is STRICT: a boolean, which a snapshot of the current format always carries
      for (const damaged of [undefined, 'yes', 1]) {
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              functions: functions.map((f, k) => (k === taking ? { ...f, strict: damaged } : f)),
            },
          })
        )
        await expect(readSnapshot(path)).rejects.toThrow(
          new RegExp(`supplementary\\.functions\\[${taking}\\]\\.strict: expected a boolean`)
        )
      }
      write((r) => ({
        ...r,
        columns: (r.columns as Record<string, unknown>[]).map(({ updatable: _u, ...c }) => c),
      }))
      await expect(readSnapshot(path)).rejects.toThrow(
        /columns\[0\]\.updatable: expected a boolean/
      )
    })

    test('a current-format snapshot with a malformed foreign-key proof record is rejected, naming the record', async () => {
      const path = join(dir, 'malformed-keys.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      const all: Record<string, unknown>[][] = [
        good.supplementary.relations,
        good.supplementary.referencedRelations,
      ]
      const list = all.find((r) => r.some((x) => x.name === 's29_pair_connections'))!
      const index = list.findIndex((r) => r.name === 's29_pair_connections')
      const key = (list[index]!.enforcedKeys as Record<string, unknown>[])[0]!
      const at = list === good.supplementary.relations ? 'relations' : 'referencedRelations'
      const columns = key.columns as string[]
      const write = (keys: unknown[]) =>
        require('node:fs').writeFileSync(
          path,
          JSON.stringify({
            ...good,
            supplementary: {
              ...good.supplementary,
              [at]: list.map((r, i) => (i === index ? { ...r, enforcedKeys: keys } : r)),
            },
          })
        )
      // the control: the key as it was acquired reads
      write([key])
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      // the control: a repeated referencing column is a key PostgreSQL accepts, and it proves nothing
      write([{ ...key, columns: [columns[0], columns[0]] }])
      await expect(readSnapshot(path)).resolves.toMatchObject({ format: 14 })
      const location = new RegExp(`supplementary\\.${at}\\[${index}\\]\\.enforcedKeys\\[0\\]`)
      for (const damaged of [
        null,
        { ...key, referencedColumns: ['org_id'] }, // fewer referenced columns than referencing ones
        { ...key, columns: ['repo_id'] },
        { ...key, columns: [], referencedColumns: [] },
        { ...key, columns: ['org_id', 7] },
        { ...key, referencedTable: undefined },
        { ...key, referencedSchema: 1 },
        // a key names each referenced column once, so a repeated one pairs the same column twice
        { ...key, referencedColumns: [columns[0], columns[0]] },
      ]) {
        write([damaged])
        await expect(readSnapshot(path)).rejects.toThrow(location)
      }
    })

    test('an invalid snapshot is rejected with its location', async () => {
      const path = join(dir, 'bad.json')
      const good = JSON.parse(serializeSnapshot(snapshotFromSchema(schema)))
      const write = (value: unknown) =>
        writeSnapshot(path, schema).then(() =>
          require('node:fs').writeFileSync(path, JSON.stringify(value))
        )
      await write({ ...good, format: 15 })
      await expect(readSnapshot(path)).rejects.toThrow(/unsupported snapshot format 15/)
      await write({ ...good, pgVersionNum: 'x', dump: [] })
      await expect(readSnapshot(path)).rejects.toThrow(
        /pgVersionNum: expected an integer[\s\S]*dump: expected/
      )
      await write({ ...good, supplementary: { ...good.supplementary, functions: {} } })
      await expect(readSnapshot(path)).rejects.toThrow(
        /supplementary\.functions: expected an array/
      )
      require('node:fs').writeFileSync(path, '{ nope')
      await expect(readSnapshot(path)).rejects.toThrow(/not valid JSON/)
      await expect(readSnapshot(join(dir, 'absent.json'))).rejects.toMatchObject({
        code: 'snapshot-missing',
      })
    })
  })

  describe('credentials are scrubbed', () => {
    const PASSWORD = 'wrong-pw-s3cr3t-9f2'

    // the acquisition runs the docker dumps before it connects, so it is kept out of the test body's default budget
    let error: unknown
    beforeAll(async () => {
      const url = new URL(dbUrl)
      url.password = PASSWORD
      error = await acquireSchema({ ...LOCAL, dbUrl: url.toString() }, { exec: nodeExec }).catch(
        (e: unknown) => e
      )
    }, 120_000)

    test('a failed connection (bad password) never echoes the password or the URL', () => {
      expect(error).toBeInstanceOf(SchemaAcquisitionError)
      expect((error as SchemaAcquisitionError).code).toBe('database')
      expect(String((error as Error).message)).not.toContain(PASSWORD)
      expect((error as Error).message).toMatch(/password authentication failed|authentication/i)
      expect(JSON.stringify(error)).not.toContain(PASSWORD)
      expect((error as Error).stack).not.toContain(PASSWORD)
    })

    test('an unreachable database behind a URL with a password', async () => {
      const error = await connectPg(`postgresql://postgres:${PASSWORD}@127.0.0.1:1/postgres`).catch(
        (e: unknown) => e
      )
      expect(error).toBeInstanceOf(SchemaAcquisitionError)
      expect((error as Error).message).not.toContain(PASSWORD)
    })

    test('failing commands and logs are scrubbed', async () => {
      const exec: ExecFn = async (command) => ({
        stdout: '',
        stderr: `${command} failed: PGPASSWORD=${PASSWORD} PGRST_DB_URI=postgres://u:${PASSWORD}@h/db password: "${PASSWORD}"`,
        exitCode: 3,
      })
      const logs: string[] = []
      const logger = {
        debug: (m: string) => logs.push(m),
        info: (m: string) => logs.push(m),
        warn: (m: string) => logs.push(m),
      }
      const error = await acquireSchema(
        {
          source: 'postgrest',
          dbUrl: `postgresql://postgres:${PASSWORD}@127.0.0.1:54322/postgres`,
        },
        { exec, logger }
      ).catch((e: unknown) => e)
      expect((error as SchemaAcquisitionError).code).toBe('exec')
      expect((error as Error).message).toMatch(/exit 3/)
      expect((error as Error).message).not.toContain(PASSWORD)
      expect(logs.length).toBeGreaterThan(0)
      expect(logs.join('\n')).not.toContain(PASSWORD)
    })
  })
})
