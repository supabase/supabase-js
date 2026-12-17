import { join } from 'node:path'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** One embed declaration, as the overrides file writes it */
const embed = (origin: string, via: string, target: string, extra = '', reason = 'r'): string =>
  `{ origin: '${origin}', via: '${via}', target: '${target}', nullable: false, ${extra}reason: '${reason}' }`
const declare = (...embeds: string[]): string =>
  `export type Overrides = {\n  embeds: [\n    ${embeds.join(',\n    ')},\n  ]\n}\n`

const VIA_FKEY = 'vo_branches_project_id_fkey'
const VIEW_TARGET = embed('public.vo_branches', 'vo_branches_project_id_fkey', 'public.vo_projects')
const NULLABLE_KEY = embed('public.best_friends', 'best_friends_third_wheel_fkey', 'public.users')
const NESTED_INNER = embed(
  'public.messages',
  'messages_channel_id_fkey',
  'public.channels',
  `requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }], `
)
const LAB_MAIN = embed('public.lab', 'lab_main_fkey', 'public.lab')
const COLLECTIONS_PARENT = embed(
  'public.collections',
  'collections_parent_id_fkey',
  'public.collections'
)

type Run = GenerateDeclarationsResult & { dir: string }

/** The selects the diagnostics are about: a view as the target of an embed, and a nested embed to a to-one one */
const SOURCE = `${PRELUDE}
export const a = supabase.from('vo_branches').select('id, project:vo_projects(name)')
export const b = supabase.from('messages').select('id, channel:channels(id, details:channel_details(id))')
`

/** What the generator makes of `source` and an overrides file with `overrides` as its text */
async function run(overrides: string, source = SOURCE, snapshot = acquired): Promise<Run> {
  const p = await createTempProject(snapshot, { 'src/app.ts': source, [OVERRIDES]: overrides })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    return { ...result, dir: p.dir }
  } finally {
    p.remove()
  }
}

const codesOf = (r: GenerateDeclarationsResult): number[] => r.diagnostics.map((d) => d.code)
const messagesOf = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics.map((d) => String(d.messageText))
/** The warnings about an embed declaration (the others are not what these tests are about) */
const warningsOf = (r: GenerateDeclarationsResult): string[] =>
  r.warnings.filter((w) => w.includes('supabase.overrides.ts:'))

/** The tsc errors of `app.ts` in the program of a consumer whose `db.d.ts` is what was generated */
function errorsOf(r: GenerateDeclarationsResult, app: string): string[] {
  const checked = typecheckConsumer({
    files: { 'db.d.ts': r.text, 'helpers.ts': HELPERS, 'app.ts': `${PRELUDE}${app}` },
  })
  return [
    ...[...checked.byFile.entries()].flatMap(([file, errors]) =>
      errors.map((e) => `${file}: ${e}`)
    ),
  ]
}

const manifestOf = (r: GenerateDeclarationsResult) => JSON.parse(r.overrides!.manifest.text)

describe('embed overrides: what a declaration emits', () => {
  // every to-one embed the planner cannot prove present, and the controls that stay as they were
  const APP = `
// a view as the target of the embed: the planner cannot prove the row exists
const view = supabase.from('vo_branches').select('id, project:vo_projects(name)')
export type View = Expect<Equal<Data<typeof view>, { id: number; project: { name: string } }[]>>
// the declaration is about the relationship: every planned embed over it
const again = supabase.from('vo_branches').select('id, project:vo_projects(id)')
export type Again = Expect<Equal<Data<typeof again>, { id: number; project: { id: number } }[]>>
// another relationship between the same tables of the project (a materialized view), nothing declared
const mat = supabase.from('vo_branches').select('id, mat:vo_projects_mat(id)')
export type Mat = Expect<Equal<Data<typeof mat>, { id: number; mat: { id: number | null } | null }[]>>

// a nullable foreign key column
const key = supabase.from('best_friends').select('id, third:users!third_wheel(username)')
export type Key = Expect<Equal<Data<typeof key>, { id: number; third: { username: string } }[]>>

// the descendants of the embed are what the declaration lists: an !inner join drops the row without them
const inner = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner(id))')
export type Inner = Expect<Equal<Data<typeof inner>, { id: number; channel: { id: number; details: { id: number } } }[]>>

// two foreign keys between a table and itself: the declaration names one of them, and the other embed keeps its null
const lab = supabase.from('lab').select('id, main:main(id), parent:parent(id, main:main(id))')
export type Lab = Expect<Equal<Data<typeof lab>, { id: number; main: { id: number }; parent: { id: number; main: { id: number } } | null }[]>>

// one foreign key that runs both ways: only the to-one direction is the declaration's, at every depth
const tree = supabase.from('collections').select('id, parent:parent_id(id, parent:parent_id(id)), kids:collections!parent_id(id)')
export type Tree = Expect<Equal<Data<typeof tree>, { id: number; parent: { id: number; parent: { id: number } }; kids: { id: number }[] }[]>>

// an embed the planner proves present has no declaration, and the manifest says why
const proven = supabase.from('messages').select('id, user:users(username)')
export type Proven = Expect<Equal<Data<typeof proven>, { id: number; user: { username: string } }[]>>

// the declaration cannot undo a null a filter makes: a filter on the embed's column removes the row of a to-one embed
const filtered = supabase.from('vo_branches').select('id, project:vo_projects(name)').eq('project.name', 'alpha')
export type Filtered = Expect<Equal<Data<typeof filtered>, { id: number; project: { name: string } | null }[]>>
// ... and so does a limit on the embed
const limited = supabase.from('vo_branches').select('id, project:vo_projects(name)').limit(1, { referencedTable: 'project' })
export type Limited = Expect<Equal<Data<typeof limited>, { id: number; project: { name: string } | null }[]>>
`
  let r: Run
  beforeAll(async () => {
    r = await run(
      declare(VIEW_TARGET, NULLABLE_KEY, NESTED_INNER, LAB_MAIN, COLLECTIONS_PARENT),
      `${PRELUDE}${APP}`
    )
  }, 180_000)

  it('is accepted, and says nothing', () => {
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('removes the null of the embeds it claims in the types a consumer reads, and only those', () => {
    expect(errorsOf(r, APP)).toEqual([])
  }, 180_000)

  it('lists in the manifest what was declared and where it applied, apart from what the planner proved', () => {
    const manifest = manifestOf(r)
    const embeds = manifest.claims.filter((c: { kind: string }) => c.kind === 'embed')
    const select = (s: string) => `select r|public|${s}`
    expect(embeds).toEqual([
      {
        kind: 'embed',
        origin: 'public.best_friends',
        via: 'best_friends_third_wheel_fkey',
        target: 'public.users',
        reason: 'r',
        redundant: false,
        applied: [`${select('best_friends|id, third:users!third_wheel(username)')} @ third`],
      },
      {
        kind: 'embed',
        origin: 'public.collections',
        via: 'collections_parent_id_fkey',
        target: 'public.collections',
        reason: 'r',
        redundant: false,
        applied: [
          `${select('collections|id, parent:parent_id(id, parent:parent_id(id)), kids:collections!parent_id(id)')} @ parent`,
          `${select('collections|id, parent:parent_id(id, parent:parent_id(id)), kids:collections!parent_id(id)')} @ parent.parent`,
        ],
      },
      {
        kind: 'embed',
        origin: 'public.lab',
        via: 'lab_main_fkey',
        target: 'public.lab',
        reason: 'r',
        redundant: false,
        applied: [
          `${select('lab|id, main:main(id), parent:parent(id, main:main(id))')} @ main`,
          `${select('lab|id, main:main(id), parent:parent(id, main:main(id))')} @ parent.main`,
        ],
      },
      {
        kind: 'embed',
        origin: 'public.messages',
        via: 'messages_channel_id_fkey',
        target: 'public.channels',
        requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }],
        reason: 'r',
        redundant: false,
        applied: [
          `${select('messages|id, channel:channels(id, details:channel_details!inner(id))')} @ channel`,
        ],
      },
      {
        kind: 'embed',
        origin: 'public.vo_branches',
        via: 'vo_branches_project_id_fkey',
        target: 'public.vo_projects',
        reason: 'r',
        redundant: false,
        applied: [
          `${select('vo_branches|id, project:vo_projects(id)')} @ project`,
          `${select('vo_branches|id, project:vo_projects(name)')} @ project`,
        ],
      },
    ])
    // what the planner proves is a different list: the embeds it knows are present, each with its rule
    expect(manifest.proofs.embeds).toEqual([
      {
        origin: 'public.messages',
        via: 'messages_username_fkey',
        target: 'public.users',
        basis: 'foreign key: NOT NULL key columns and a validated constraint',
      },
    ])
    expect(manifest.coverage).toMatchObject({ claims: 5, redundant: 0, applications: 8 })
  })
})

describe('embed overrides: what a declaration may not do', () => {
  const VIA = 'vo_branches_project_id_fkey'
  const WRITTEN = (extra: string) =>
    `{ origin: 'public.vo_branches', via: '${VIA}', target: 'public.vo_projects', ${extra} }`
  const NESTED = (requires: string) =>
    embed(
      'public.messages',
      'messages_channel_id_fkey',
      'public.channels',
      `requires: [${requires}], `
    )

  const cases: [string, string, number, RegExp][] = [
    [
      'an unknown schema',
      embed('nope.vo_branches', VIA, 'public.vo_projects'),
      DiagnosticCode.OverridesUnknownTarget,
      /does not serve a schema named 'nope'/,
    ],
    [
      'an unknown target',
      embed('public.vo_branches', VIA, 'public.nope'),
      DiagnosticCode.OverridesUnknownTarget,
      /has no table or view 'nope'/,
    ],
    [
      'a relation that is not spelled schema.relation',
      embed('vo_branches', VIA, 'public.vo_projects'),
      DiagnosticCode.OverridesUnknownTarget,
      /'origin' must be a relation as 'schema.relation'/,
    ],
    [
      'an unknown foreign key',
      embed('public.vo_branches', 'nope_fkey', 'public.vo_projects'),
      DiagnosticCode.OverridesUnknownTarget,
      /no relation the API serves has a foreign key or a computed relationship named 'nope_fkey'/,
    ],
    [
      'a foreign key between other relations',
      embed('public.messages', 'messages_username_fkey', 'public.channels'),
      DiagnosticCode.OverridesNotARelationship,
      /offers no relationship between them through 'messages_username_fkey', which relates public\.messages and public\.users/,
    ],
    [
      'a relationship PostgREST derives for another view of the key',
      embed('public.vo_members', 'projects_org_id_fkey', 'public.vo_projects'),
      DiagnosticCode.OverridesNotARelationship,
      /offers no relationship between them through 'projects_org_id_fkey', which relates public\.vo_\w+ and public\.vo_/,
    ],
    [
      'a to-many relationship',
      embed('public.users', 'messages_username_fkey', 'public.messages'),
      DiagnosticCode.OverridesToMany,
      /the relationship is to-many, its embed is an array that is never null/,
    ],
    [
      'a declaration without a reason',
      WRITTEN('nullable: false'),
      DiagnosticCode.OverridesMissingReason,
      /needs a reason/,
    ],
    [
      'an empty reason',
      embed('public.vo_branches', VIA, 'public.vo_projects', '', '  '),
      DiagnosticCode.OverridesMissingReason,
      /needs a reason/,
    ],
    [
      'a nullable that is true',
      WRITTEN("nullable: true, reason: 'r'"),
      DiagnosticCode.OverridesInvalid,
      /'nullable' must be false/,
    ],
    [
      'a missing foreign key',
      `{ origin: 'public.vo_branches', target: 'public.vo_projects', nullable: false, reason: 'r' }`,
      DiagnosticCode.OverridesInvalid,
      /needs an 'origin', a 'via' and a 'target'/,
    ],
    [
      'a field an embed declaration does not have',
      WRITTEN("nullable: false, colour: 'red', reason: 'r'"),
      DiagnosticCode.OverridesInvalid,
      /'colour' is not a field of an embed declaration/,
    ],
    [
      'a requires entry without a target',
      NESTED(`{ via: 'channel_details_id_fkey' }`),
      DiagnosticCode.OverridesInvalid,
      /'requires' needs a 'via' and a 'target'/,
    ],
    [
      'a queries entry that is not a literal',
      WRITTEN('nullable: false, queries: [string], reason: ' + "'r'"),
      DiagnosticCode.OverridesInvalid,
      /'queries' can only hold string literals/,
    ],
    [
      'a requires path the select does not have',
      NESTED(`{ via: 'nope_fkey', target: 'public.channel_details' }`),
      DiagnosticCode.OverridesUnknownPath,
      /no planned select has an !inner embed of 'public\.channel_details' through 'nope_fkey' below this embed/,
    ],
    [
      'a requires path whose embed is not an !inner one',
      NESTED(`{ via: 'channel_details_id_fkey', target: 'public.channel_details' }`),
      DiagnosticCode.OverridesUnknownPath,
      /no planned select has an !inner embed of 'public\.channel_details' through 'channel_details_id_fkey'/,
    ],
    [
      'a queries entry that is no planned select',
      embed(
        'public.vo_branches',
        VIA,
        'public.vo_projects',
        `queries: ['r|public|vo_branches|nope'], `
      ),
      DiagnosticCode.OverridesUnmatchedQuery,
      /'r\|public\|vo_branches\|nope' is not a planned select with an embed over this relationship/,
    ],
    [
      'a queries entry whose select has no embed over the relationship',
      embed(
        'public.vo_branches',
        VIA,
        'public.vo_projects',
        `queries: ['r|public|messages|id, channel:channels(id, details:channel_details(id))'], `
      ),
      DiagnosticCode.OverridesUnmatchedQuery,
      /is not a planned select with an embed over this relationship/,
    ],
  ]

  it.each(cases)(
    'rejects %s',
    async (_name, declaration, code, message) => {
      const r = await run(declare(declaration))
      expect(codesOf(r)).toContain(code)
      expect(messagesOf(r).join('\n')).toMatch(message)
      // the message points at the declaration
      expect(messagesOf(r).join('\n')).toMatch(/src\/supabase\.overrides\.ts:\d+:\d+ /)
    },
    180_000
  )

  it('asks for a tuple of declarations', async () => {
    const r = await run('export type Overrides = {\n  embeds: {}\n}\n')
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesInvalid])
    expect(messagesOf(r)[0]).toMatch(/'embeds' must be a tuple type/)
  }, 180_000)

  it('rejects a relationship declared twice, whatever the rest of the declarations say', async () => {
    const r = await run(
      declare(
        VIEW_TARGET,
        embed('public.vo_branches', VIA, 'public.vo_projects', `queries: ['x'], `, 'again')
      )
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesConflict])
    expect(messagesOf(r)[0]).toMatch(
      /the embed 'public\.vo_branches' via 'vo_branches_project_id_fkey' is declared twice/
    )
  }, 180_000)

  it('does not apply a declaration it rejects', async () => {
    const withClaim = await run(
      declare(embed('public.users', 'messages_username_fkey', 'public.messages'))
    )
    const without = await run('export type Overrides = {\n  embeds: []\n}\n')
    expect(codesOf(withClaim)).toEqual([DiagnosticCode.OverridesToMany])
    expect(withClaim.text).toBe(without.text)
  }, 180_000)

  /** `public.lab` made a one-to-one with itself through `lab_main_fkey`: the foreign key then runs both ways */
  function withSelfOneToOne(snapshot: AcquiredSchema): AcquiredSchema {
    type Rel = {
      relTable: { qiName: string }
      relForeignTable: { qiName: string }
      relCardinality: { tag: string; relCons: string; relColumns: unknown; isParent?: boolean }
    }
    const dump = JSON.parse(snapshot.dump) as { dbRelationships: [unknown, Rel[]][] }
    for (const [, rels] of dump.dbRelationships) {
      for (const rel of rels) {
        const c = rel.relCardinality
        if (
          rel.relTable.qiName === 'lab' &&
          rel.relForeignTable.qiName === 'lab' &&
          c.relCons === 'lab_main_fkey'
        ) {
          rel.relCardinality = {
            tag: 'O2O',
            relCons: c.relCons,
            relColumns: c.relColumns,
            isParent: c.tag === 'O2M',
          }
        }
      }
    }
    return { ...snapshot, dump: JSON.stringify(dump) }
  }

  it('rejects a one-to-one relationship of a relation with itself, which runs both ways', async () => {
    const r = await run(
      declare(LAB_MAIN),
      `${PRELUDE}\nexport const q = supabase.from('lab').select('id, main:main(id)')\n`,
      withSelfOneToOne(acquired)
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesNotARelationship])
    expect(messagesOf(r)[0]).toMatch(
      /the relationship runs both ways between a relation and itself/
    )
  }, 180_000)
})

describe('embed overrides: a computed relationship', () => {
  // `fc_projects` -> `fc_orgs` (a foreign key) -> `fc_billing_subscriptions` (a computed relationship: a function of
  // the org that returns the rows of a view). The `!inner` join drops the org that has no subscription.
  const SUBS = 'public.fc_billing_subscriptions(public.fc_orgs)'
  const COMPUTED = 'public.fc_computed_subscriptions(public.fc_orgs)'
  const CHANNEL = 'public.message_channel(public.messages)'
  const ORG = (requires: string) =>
    embed(
      'public.fc_projects',
      'fc_projects_org_id_fkey',
      'public.fc_orgs',
      `requires: [${requires}], `
    )
  const LISTED = ORG(`{ via: '${SUBS}', target: 'public.fc_billing_subscriptions' }`)
  const SELECTS = `
const subs = supabase.from('fc_projects').select('id, org:fc_orgs(id, subs:fc_billing_subscriptions!inner(id))')
const both = supabase.from('fc_projects').select('id, org:fc_orgs(id, subs:fc_billing_subscriptions!inner(id), other:fc_computed_subscriptions!inner(id))')
const channel = supabase.from('messages').select('id, channel:message_channel(id)')
`
  /** `org` and `channel` as the types say them: present where the declarations say so, null where they do not */
  const expected = (declared: boolean): string => `
export type Subs = Expect<Equal<Data<typeof subs>, { id: number; org: { id: number; subs: { id: number }[] }${declared ? '' : ' | null'} }[]>>
export type Both = Expect<Equal<Data<typeof both>, { id: number; org: { id: number; subs: { id: number }[]; other: { id: number }[] } | null }[]>>
export type Channel = Expect<Equal<Data<typeof channel>, { id: number; channel: { id: number }${declared ? '' : ' | null'} }[]>>
`
  const SOURCE = `${PRELUDE}${SELECTS}`
  const CLAIMS = declare(LISTED, embed('public.messages', CHANNEL, 'public.channels'))

  it('names a computed relationship below the embed, or as the embed, by the signature of its function', async () => {
    const r = await run(CLAIMS, SOURCE)
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([])
    // an !inner descendant the declaration does not list keeps the null of the org
    expect(errorsOf(r, `${SELECTS}${expected(true)}`)).toEqual([])
    const select = (s: string) => `select r|public|${s}`
    expect(manifestOf(r).claims.filter((c: { kind: string }) => c.kind === 'embed')).toEqual([
      {
        kind: 'embed',
        origin: 'public.fc_projects',
        via: 'fc_projects_org_id_fkey',
        target: 'public.fc_orgs',
        requires: [{ via: SUBS, target: 'public.fc_billing_subscriptions' }],
        reason: 'r',
        redundant: false,
        applied: [
          `${select('fc_projects|id, org:fc_orgs(id, subs:fc_billing_subscriptions!inner(id))')} @ org`,
        ],
      },
      {
        kind: 'embed',
        origin: 'public.messages',
        via: CHANNEL,
        target: 'public.channels',
        reason: 'r',
        redundant: false,
        applied: [`${select('messages|id, channel:message_channel(id)')} @ channel`],
      },
    ])
  }, 180_000)

  it('keeps the null of both embeds without the declarations', async () => {
    const r = await run('export type Overrides = {\n  embeds: []\n}\n', SOURCE)
    expect(r.diagnostics).toEqual([])
    expect(errorsOf(r, `${SELECTS}${expected(false)}`)).toEqual([])
  }, 180_000)

  const cases: [string, string, number, RegExp][] = [
    [
      'a signature of no function',
      embed('public.messages', 'public.nope(public.messages)', 'public.channels'),
      DiagnosticCode.OverridesUnknownTarget,
      /no relation the API serves has a foreign key or a computed relationship named 'public\.nope\(public\.messages\)'/,
    ],
    [
      'a computed relationship between other relations',
      embed('public.messages', CHANNEL, 'public.users'),
      DiagnosticCode.OverridesNotARelationship,
      /offers no relationship between them through 'public\.message_channel\(public\.messages\)', which relates public\.channels and public\.messages/,
    ],
    [
      'a computed relationship that returns a set',
      embed('public.fc_orgs', SUBS, 'public.fc_billing_subscriptions'),
      DiagnosticCode.OverridesToMany,
      /the relationship is to-many, its embed is an array that is never null/,
    ],
    [
      'a requires entry that names no computed relationship',
      ORG(`{ via: 'public.nope(public.fc_orgs)', target: 'public.fc_billing_subscriptions' }`),
      DiagnosticCode.OverridesUnknownPath,
      /no planned select has an !inner embed of 'public\.fc_billing_subscriptions' through 'public\.nope\(public\.fc_orgs\)' below this embed/,
    ],
    [
      'a requires entry whose computed relationship returns another relation',
      ORG(`{ via: '${COMPUTED}', target: 'public.fc_orgs' }`),
      DiagnosticCode.OverridesUnknownPath,
      /no planned select has an !inner embed of 'public\.fc_orgs' through 'public\.fc_computed_subscriptions\(public\.fc_orgs\)' below this embed/,
    ],
  ]

  it.each(cases)(
    'rejects %s',
    async (_name, declaration, code, message) => {
      const r = await run(declare(declaration), SOURCE)
      expect(codesOf(r)).toEqual([code])
      expect(messagesOf(r).join('\n')).toMatch(message)
    },
    180_000
  )
})

describe('embed overrides: what a declaration says that changes nothing', () => {
  const NONE = 'export type Overrides = {\n  embeds: []\n}\n'

  it('lists a declaration of an embed the planner proves, as redundant and as a warning', async () => {
    const source = `${PRELUDE}\nexport const q = supabase.from('messages').select('id, user:users(username)')\n`
    const claim = embed('public.messages', 'messages_username_fkey', 'public.users')
    const r = await run(declare(claim), source)
    expect(r.diagnostics).toEqual([])
    expect(warningsOf(r)).toEqual([
      expect.stringMatching(
        /^src\/supabase\.overrides\.ts:\d+:\d+ embed 'public\.messages' to 'public\.users' via 'messages_username_fkey' says what the planner already proves: every embed it reaches is present$/
      ),
    ])
    const manifest = manifestOf(r)
    expect(manifest.claims).toEqual([
      expect.objectContaining({ kind: 'embed', redundant: true, applied: [] }),
    ])
    expect(manifest.coverage).toMatchObject({ claims: 1, redundant: 1, applications: 0 })
    expect(r.text).toBe((await run(NONE, source)).text)
  }, 180_000)

  it('says when each embed it reaches stays null for a reason a declaration does not remove', async () => {
    // an !inner descendant it does not list, and a spread
    const source = `${PRELUDE}
export const inner = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner(id))')
export const spread = supabase.from('vo_branches').select('id, ...vo_projects(name)')
`
    const r = await run(
      declare(embed('public.messages', 'messages_channel_id_fkey', 'public.channels'), VIEW_TARGET),
      source
    )
    expect(r.diagnostics).toEqual([])
    expect(warningsOf(r)).toHaveLength(2)
    expect(warningsOf(r).join('\n')).toMatch(/changes no embed: each one it reaches stays null/)
    expect(manifestOf(r).claims).toEqual([
      expect.objectContaining({ via: 'messages_channel_id_fkey', applied: [] }),
      expect.objectContaining({ via: 'vo_branches_project_id_fkey', applied: [] }),
    ])
    expect(r.text).toBe((await run(NONE, source)).text)
  }, 180_000)

  it('says when no planned select has an embed over the relationship', async () => {
    const r = await run(declare(LAB_MAIN))
    expect(r.diagnostics).toEqual([])
    expect(warningsOf(r)).toEqual([
      expect.stringMatching(/is not used: no planned select has an embed over this relationship/),
    ])
    expect(manifestOf(r).claims).toEqual([
      expect.objectContaining({ via: 'lab_main_fkey', redundant: false, applied: [] }),
    ])
  }, 180_000)

  it('says that a declaration without nullable: false declares nothing, and applies none', async () => {
    const r = await run(
      declare(
        `{ origin: 'public.vo_branches', via: 'vo_branches_project_id_fkey', target: 'public.vo_projects', reason: 'r' }`
      )
    )
    expect(r.diagnostics).toEqual([])
    expect(warningsOf(r)).toEqual([expect.stringMatching(/ declares nothing$/)])
    expect(manifestOf(r).claims).toEqual([])
    expect(r.text).toBe((await run(NONE)).text)
  }, 180_000)
})

describe('embed overrides: narrowing a declaration to some of the selects', () => {
  const A = 'r|public|vo_branches|id, project:vo_projects(name)'
  const APP = `
const named = supabase.from('vo_branches').select('id, project:vo_projects(name)')
export type Named = Expect<Equal<Data<typeof named>, { id: number; project: { name: string } }[]>>
// the same relationship in another select: the declaration was not made about it
const keyed = supabase.from('vo_branches').select('id, project:vo_projects(id)')
export type Keyed = Expect<Equal<Data<typeof keyed>, { id: number; project: { id: number } | null }[]>>
`

  it('applies it to the selects it names and leaves the other embeds over the relationship null', async () => {
    const r = await run(
      declare(
        embed(
          'public.vo_branches',
          'vo_branches_project_id_fkey',
          'public.vo_projects',
          `queries: ['${A}'], `
        )
      ),
      `${PRELUDE}${APP}`
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([])
    expect(errorsOf(r, APP)).toEqual([])
    expect(manifestOf(r).claims).toEqual([
      expect.objectContaining({
        queries: [A],
        redundant: false,
        applied: [`select ${A} @ project`],
      }),
    ])
  }, 180_000)
})

describe('embed overrides: a declaration with an error is applied nowhere', () => {
  it.each([
    ['a queries entry that is no planned select', `queries: ['r|public|vo_branches|nope'], `],
    [
      'one that is and one that is not',
      `queries: ['r|public|vo_branches|id, project:vo_projects(name)', 'r|public|vo_branches|nope'], `,
    ],
  ])(
    'leaves the embed null for %s',
    async (_name, extra) => {
      const r = await run(
        declare(embed('public.vo_branches', VIA_FKEY, 'public.vo_projects', extra))
      )
      expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnmatchedQuery])
      // neither restricted to the select that exists, nor unrestricted: the printed types say nothing of it
      expect(r.text).toBe((await run('export type Overrides = {\n  embeds: []\n}\n')).text)
      expect(r.overrides).toBeUndefined()
    },
    180_000
  )
})

describe('embed overrides: the run the cache and the watchers key on', () => {
  it('changes the identity of a run when an embed declaration changes, by its reason alone as well', async () => {
    const source = `${PRELUDE}
export const a = supabase.from('vo_branches').select('id, project:vo_projects(name)')
export const k = supabase.from('best_friends').select('id, third:users!third_wheel(username)')
`
    const p = await createTempProject(acquired, {
      'src/app.ts': source,
      [OVERRIDES]: declare(
        embed(
          'public.vo_branches',
          'vo_branches_project_id_fkey',
          'public.vo_projects',
          '',
          'first'
        )
      ),
    })
    try {
      const generate = () =>
        generateDeclarations({
          configFileName: p.configFileName,
          options: {
            ...p.options,
            defaultSchema: 'public',
            unplanned: 'error',
            overrides: OVERRIDES,
          },
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
      const a = await generate()
      expect((await generate()).identity).toBe(a.identity)

      // a new reason is in the manifest alone: the declarations do not change
      p.write(
        OVERRIDES,
        declare(
          embed(
            'public.vo_branches',
            'vo_branches_project_id_fkey',
            'public.vo_projects',
            '',
            'second'
          )
        )
      )
      const b = await generate()
      expect(b.text).toBe(a.text)
      expect(b.overrides!.manifest.text).not.toBe(a.overrides!.manifest.text)
      expect(b.identity).not.toBe(a.identity)

      // a new declaration changes what a select returns
      p.write(OVERRIDES, declare(VIEW_TARGET, NULLABLE_KEY))
      const c = await generate()
      expect(c.text).not.toBe(b.text)
      expect(c.identity).not.toBe(b.identity)
      expect(c.watchedFiles).toContain(join(p.dir, OVERRIDES))
    } finally {
      p.remove()
    }
  }, 180_000)
})

describe('embed overrides: a relationship named by a function whose name is quoted', () => {
  // `public."s15_OrgPlans"(org public.s15_orgs)` returns one subscription: a to-one computed relationship whose
  // signature `regprocedure` writes with the quotes
  const QUOTED = 'public."s15_OrgPlans"(public.s15_orgs)'
  const SELECTS = `
const plans = supabase.from('s15_orgs').select('id, s15_OrgPlans(id, plan)')
`
  const SOURCE = `${PRELUDE}${SELECTS}`

  it('is named by the signature the catalog writes, for the embed and for the select it is about', async () => {
    const r = await run(
      declare(
        embed(
          'public.s15_orgs',
          QUOTED,
          'public.s15_subscriptions',
          `queries: ['r|public|s15_orgs|id, s15_OrgPlans(id, plan)'], `
        )
      ),
      SOURCE
    )
    // the query is found only where the planned embed's hop is the signature the declaration names
    expect(r.diagnostics).toEqual([])
    expect(manifestOf(r).claims.filter((c: { kind: string }) => c.kind === 'embed')).toMatchObject([
      { origin: 'public.s15_orgs', via: QUOTED, target: 'public.s15_subscriptions' },
    ])
  }, 180_000)

  it('is not named by the signature spelled without its quotes', async () => {
    const r = await run(
      declare(
        embed('public.s15_orgs', 'public.s15_OrgPlans(public.s15_orgs)', 'public.s15_subscriptions')
      ),
      SOURCE
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnknownTarget])
    expect(messagesOf(r)[0]).toMatch(/named 'public\.s15_OrgPlans\(public\.s15_orgs\)'/)
  }, 180_000)

  it('names the relations that carry a dot in a name by their escaped spelling', async () => {
    const r = await run(declare(embed('public.s15_a.b', 'nope_fkey', 'public.s15_a')), SOURCE)
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnknownTarget])
    expect(messagesOf(r)[0]).toMatch(/'origin' must be a relation as 'schema\.relation'/)
    const escaped = await run(
      declare(embed('public.s15_a\\\\.b', 'nope_fkey', 'public.s15_a')),
      SOURCE
    )
    // both relations resolve: what is wrong is the key, which no relationship carries
    expect(messagesOf(escaped)[0]).toMatch(
      /no relation the API serves has a foreign key or a computed relationship named 'nope_fkey'/
    )
  }, 180_000)
})

describe('embed overrides: a relationship named by a function of a relation whose name is a reserved word', () => {
  // `public.s23_owner(o public."order")` is a to-one computed relationship of `public."order"`: `regprocedure` writes
  // the argument with the quotes the keyword needs
  const VIA = 'public.s23_owner(public."order")'
  const SOURCE = `${PRELUDE}
const owner = supabase.from('order').select('id, s23_owner(username)')
`

  it('is named by the signature the catalog writes, for the embed and for the select it is about', async () => {
    const r = await run(
      declare(
        embed(
          'public.order',
          VIA,
          'public.users',
          `queries: ['r|public|order|id, s23_owner(username)'], `
        )
      ),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    // the declaration is found: all that is said of it is that the planner proves the embed already
    expect(warningsOf(r)).toEqual([expect.stringMatching(/says what the planner already proves/)])
    expect(manifestOf(r).claims.filter((c: { kind: string }) => c.kind === 'embed')).toMatchObject([
      { origin: 'public.order', via: VIA, target: 'public.users' },
    ])
  }, 180_000)

  it('is not named by the signature spelled without its quotes', async () => {
    const r = await run(
      declare(embed('public.order', 'public.s23_owner(public.order)', 'public.users')),
      SOURCE
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnknownTarget])
  }, 180_000)
})

describe('embed overrides: a narrowing is checked against every select the generation prints', () => {
  const NESTED_DETAILS = `channel:channels(id, details:channel_details(id))`
  const RPC = `${PRELUDE}
export const rpc = supabase.rpc('fc_find_messages', { search_username: 'x' }).select('id, ${NESTED_DETAILS}')
export const table = supabase.from('messages').select('id, ${NESTED_DETAILS}')
`
  const DETAILS = (extra: string) =>
    embed('public.channels', 'channel_details_id_fkey', 'public.channel_details', extra)

  /** The key of the entry the projection of the function has, which a declaration can be narrowed to */
  const rpcKeyOf = (text: string): string => {
    const key = /'(f\|public\|fc_find_messages\|id, channel:[^']*)'/.exec(text)?.[1]
    expect(key).toBeDefined()
    return key!
  }

  it('accepts a declaration narrowed to the projection of a function, and applies it there only', async () => {
    const key = rpcKeyOf((await run(declare(DETAILS('')), RPC)).text)
    const r = await run(declare(DETAILS(`queries: ['${key}'], `)), RPC)
    expect(r.diagnostics).toEqual([])
    const [claim] = manifestOf(r).claims
    // the function is the only select it applies to: the same embed of the table keeps its null
    expect(claim.applied).toHaveLength(1)
    expect(claim.applied[0]).toMatch(
      new RegExp(
        `^select ${key.replaceAll(/[|()]/g, '\\$&')} @ calls\\[[^\\]]*\\] @ channel\\.details$`
      )
    )
  }, 180_000)

  it('still refuses a select that is not one of the project', async () => {
    const key = rpcKeyOf((await run(declare(DETAILS('')), RPC)).text)
    const r = await run(declare(DETAILS(`queries: ['${key}x'], `)), RPC)
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnmatchedQuery])
  }, 180_000)

  const INNER = `${PRELUDE}
export const kept = supabase.from('messages').select('id, channel:channels(id, details:channel_details!inner(id))')
export const other = supabase.from('messages').select('id, ${NESTED_DETAILS}')
`
  const REQUIRING = (queries: string) =>
    embed(
      'public.messages',
      'messages_channel_id_fkey',
      'public.channels',
      `requires: [{ via: 'channel_details_id_fkey', target: 'public.channel_details' }], ${queries}`
    )

  it('checks the descendants it lists against the selects it is narrowed to', async () => {
    const withInner =
      'r|public|messages|id, channel:channels(id, details:channel_details!inner(id))'
    const without = 'r|public|messages|id, channel:channels(id, details:channel_details(id))'
    // narrowed to the select that has the !inner descendant: it holds
    const holds = await run(declare(REQUIRING(`queries: ['${withInner}'], `)), INNER)
    expect(holds.diagnostics).toEqual([])
    // narrowed to the one that has none, the descendant is not one of it, whatever another select has
    const fails = await run(declare(REQUIRING(`queries: ['${without}'], `)), INNER)
    expect(codesOf(fails)).toEqual([DiagnosticCode.OverridesUnknownPath])
    expect(messagesOf(fails)[0]).toMatch(
      /none of the selects it is narrowed to has an !inner embed/
    )
    // not narrowed, any select that has it will do
    expect((await run(declare(REQUIRING('')), INNER)).diagnostics).toEqual([])
  }, 180_000)

  it.each([
    ['[]', `queries: [], `],
    ['readonly []', `queries: readonly [], `],
  ])(
    'refuses an empty list of selects, written %s, with one diagnostic: it is no narrowing',
    async (_, field) => {
      const r = await run(
        declare(embed('public.vo_branches', VIA_FKEY, 'public.vo_projects', field))
      )
      expect(codesOf(r)).toEqual([DiagnosticCode.OverridesInvalid])
      expect(messagesOf(r)).toHaveLength(1)
      expect(messagesOf(r)[0]).toMatch(
        /'queries' is empty: leave it out to declare for every select/
      )
      // an errored declaration set never reaches the printer
      expect(r.overrides).toBeUndefined()
    },
    180_000
  )
})

describe('embed overrides: a member the reader rejects is told once', () => {
  // the declaration is otherwise valid: only the member is wrong, so nothing else of it is said
  const OK = {
    origin: "'public.vo_branches'",
    via: `'${VIA_FKEY}'`,
    target: "'public.vo_projects'",
  }
  const written = (fields: Record<string, string>): string =>
    `{ ${Object.entries({ ...OK, ...fields })
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ')} }`

  it.each([
    [
      'a reason that is not a literal',
      { nullable: 'false', reason: 'string' },
      /'reason' must be a string literal/,
    ],
    [
      'a nullable that is not a literal',
      { nullable: 'boolean', reason: "'r'" },
      /'nullable' must be the literal type true or false/,
    ],
    ['a nullable that is true', { nullable: 'true', reason: "'r'" }, /'nullable' must be false/],
  ])(
    'says only the invalid member for %s',
    async (_name, fields, message) => {
      const r = await run(declare(written(fields)))
      expect(codesOf(r)).toEqual([DiagnosticCode.OverridesInvalid])
      expect(messagesOf(r)[0]).toMatch(message)
      expect(warningsOf(r)).toEqual([])
    },
    180_000
  )

  it('still says a reason is missing, and that it declares nothing, when nothing was rejected', async () => {
    const missing = await run(declare(written({ nullable: 'false' })))
    expect(codesOf(missing)).toEqual([DiagnosticCode.OverridesMissingReason])
    const nothing = await run(declare(written({ reason: "'r'" })))
    expect(codesOf(nothing)).toEqual([])
    expect(warningsOf(nothing)[0]).toMatch(/declares nothing/)
  }, 180_000)
})
