import { FAILING_COVERAGE, ModuleGraph, scanFiles, type CoverageKind } from '../src'
import { operands, selects } from './helpers'
import {
  cases,
  incomplete,
  objectCases,
  PRELUDE,
  type Built,
  type BuiltObject,
  type Facts,
} from './matrix'

// Round 68, the readers slice: the composition matrix of the scanner's readers (codex/d1-freeze.md, the acceptance
// criterion of scanner discovery). Every reader of the scope4 §1 reader contract reads every source shape of the engine
// matrix composed at depth 2 (`./matrix`), in one scanned program per reader and case, and the plans, warnings and
// failures are checked against the scope4 invariants: every candidate is planned; held or lost local evidence warns at
// its cause (a line of the case); external opacity alone stays quiet; an independently unresolved value keeps its
// failure; no proof comes from discovery alone (a proven value is planned as written, and nothing else is).

type Result = ReturnType<typeof scanFiles>

interface Program {
  result: Result
  /** The lines of `app.ts` the case writes: its declarations and the reader's use */
  lines: Set<number>
}

const HEADER = [...PRELUDE, 'declare const supabase: any']

function run(
  b: Built,
  use: string[],
  extra: { module?: string[]; libs?: Record<string, string[]> } = {}
): Program {
  const app: string[] = [...HEADER]
  const lines = new Set<number>()
  const push = (line: string, mine: boolean): void => {
    app.push(line)
    if (mine) lines.add(app.length)
  }
  for (const l of extra.module ?? []) push(l, false)
  for (const l of b.module) push(l, true)
  push(`export async function host(${b.params.join(', ')}) {`, b.params.length > 0)
  for (const l of b.body) push(l, true)
  for (const l of use) push(l, true)
  push('}', false)
  const main = { fileName: 'app.ts', sourceText: app.join('\n') }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [f, text] of Object.entries({ ...b.libs, ...extra.libs }))
    modules.add(f, text.join('\n'))
  const result = scanFiles([main], { modules })
  return { result, lines }
}

const failures = (r: Result): CoverageKind[] =>
  [...new Set(r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => c.kind))].sort()

const warnings = (r: Result): { file: string; line: number }[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder')
    .map((c) => ({ file: c.location.fileName, line: c.location.line }))

/** What one reader plans and grades, as the violations of the invariants found. */
interface Reader {
  /** The cases it reads (`undefined` as a relation name or a computed key is no value the reader sees) */
  applies?: (f: Facts, name: string) => boolean
  /** The reader's use of the value `v`, as lines of the host function */
  use: (v: string, f: Facts) => string[]
  /** The modules it imports beside the case's */
  extra?: (f: Facts) => { module?: string[]; libs?: Record<string, string[]> }
  /** The violations of what it plans */
  plans: (r: Result, f: Facts) => string[]
  /**
   * Where it warns beside held and lost evidence and an incomplete key: at a partial value with candidates (`named`: the
   * name readers and the structured column, scope4 §1), at any partial value (`any`: the options and computed keys
   * whose unseen value may name what the request is graded by), at any key that is not proven and names a builder
   * (`unproven`: the namespace builder)
   */
  grade?: 'named' | 'any' | 'unproven'
  /** Whether held or lost evidence of the value warns (a template is sent as a string whatever it holds) */
  local?: (f: Facts) => boolean
  /** Where it warns beside those, for a cause of its own */
  also?: (f: Facts) => boolean
  /** The failure it keeps for an independently unresolved value */
  failure?: (f: Facts) => CoverageKind | undefined
}

const missing = (have: string[], want: string[]): string[] => want.filter((w) => !have.includes(w))

const planned = (have: string[], want: string[], what: string): string[] => {
  const m = missing(have, want)
  return m.length > 0 ? [`${what} ${m.join(', ')} not planned (have ${have.join(' ; ')})`] : []
}

/** The name readers (`from`, rpc name): every name planned, no name at all keeps the unresolved failure. */
const nameFailure =
  (kind: CoverageKind) =>
  (f: Facts): CoverageKind | undefined =>
    f.cands.length + f.kept.length === 0 ? kind : undefined

/**
 * The mandatory readers (select, filter columns, order, `match`, `referencedTable`): an independently unresolved value,
 * or one a caller supplies (a default: external opacity is quiet, never resolved), keeps the reader's failure; a held or
 * lost one warns instead (scope4 §1: withheld evidence warns)
 */
const mandatory =
  (kind: CoverageKind) =>
  (f: Facts): CoverageKind | undefined =>
    f.failing || f.external ? kind : undefined

/** The keys an rpc target is planned with, per request (`?` when unknown). */
const keysOf = (r: Result): string[][] =>
  r.selects.flatMap((s) => (s.target.kind === 'f' ? [s.target.keys ?? ['?']] : []))

/** The selection of the `referencedTable` reader: an embed per name the value may hold. */
const embeds = (f: Facts): string =>
  ['id', ...[...f.cands, ...f.kept, 'm'].map((c) => `${c}(id)`)].join(', ')

const READERS: Record<string, Reader> = {
  from: {
    use: (v) => [`  await supabase.from(${v}).select('id')`],
    applies: (f) => !f.absent,
    plans: (r, f) =>
      planned(
        selects(r),
        f.cands.map((c) => `r|*|${c}|id`),
        'relation'
      ),
    grade: 'named',
    failure: nameFailure('unresolved-relation'),
  },
  'rpc name': {
    use: (v) => [`  await supabase.rpc(${v})`],
    applies: (f) => !f.absent,
    plans: (r, f) =>
      planned(
        selects(r).map((s) => s.split('|')[2]!.replace(/\(.*$/, '')),
        f.cands,
        'function'
      ),
    grade: 'named',
    failure: nameFailure('unresolved-function'),
  },
  schema: {
    use: (v) => [`  await supabase.schema(${v}).from('users').select('id')`],
    applies: (f) => !f.absent,
    plans: (r, f) => {
      const schemas = r.selects.map((s) => s.target.schemas)
      if (schemas.length === 0) return ['no request planned']
      // a schema the scanner does not see is any exposed one (conf67 §6: the `'exposed'` sentinel); a held or partial
      // name keeps that fallback beside its candidates (conf67 F10)
      const exposed = schemas.every((s) => s === 'exposed')
      if ((f.held || f.lost || incomplete(f)) && !exposed)
        return [`held or partial schema planned as ${JSON.stringify(schemas)}`]
      if (exposed) return []
      return planned(
        schemas.flatMap((s) => (s === 'exposed' ? [] : s)),
        f.cands,
        'schema'
      )
    },
    grade: 'named',
  },
  'namespace builder': {
    // the value is the key of a namespace that exports a builder per candidate
    applies: (f) => !f.absent,
    extra: (f) => ({
      module: ["import * as qs from './qs'"],
      libs: {
        'qs.ts': [
          'declare const supabase: any',
          ...f.cands.map((c) => `export const ${c} = supabase.from('t_${c}')`),
          'export const other = 1',
        ],
      },
    }),
    use: (v) => [`  await qs[${v}].select('id')`],
    plans: (r, f) =>
      planned(
        selects(r),
        f.cands.map((c) => `r|*|t_${c}|id`),
        'builder'
      ),
    // scope4 §1: a key that is not proven warns at the key, and a held or lost one even when no builder survives; a
    // key that names no builder is quiet (scope4 §3, the non-builder namespace controls)
    grade: 'unproven',
  },
  select: {
    use: (v) => [`  await supabase.from('users').select(${v})`],
    plans: (r, f) =>
      planned(
        selects(r),
        [...f.cands.map((c) => `r|*|users|${c}`), ...(f.absent ? ['r|*|users|*'] : [])],
        'selection'
      ),
    failure: mandatory('unresolved-select'),
    // a namespace key that names several exports warns at the key: which one the select reads is not seen
    // (scanner-r52g F3, generate-discovery-r54p F8)
    also: (f) => f.several && !incomplete(f),
  },
  'filter column': {
    applies: (f) => !f.absent,
    use: (v) => [`  await supabase.from('users').select('id').eq(${v}, 1)`],
    plans: (r, f) =>
      planned(
        operands(r),
        f.cands.map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    failure: mandatory('unresolved-operand'),
  },
  order: {
    applies: (f) => !f.absent,
    use: (v) => [`  await supabase.from('users').select('id').order(${v})`],
    plans: (r, f) =>
      planned(
        operands(r),
        f.cands.map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    failure: mandatory('unresolved-operand'),
  },
  match: {
    applies: (f) => !f.absent,
    use: (v) => [`  await supabase.from('users').select('id').match({ [${v}]: 1 })`],
    plans: (r, f) =>
      planned(
        operands(r),
        f.cands.map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    failure: mandatory('unresolved-operand'),
  },
  'structured or': {
    applies: (f) => !f.absent,
    use: (v) => [
      "  await supabase.from('users').select('id').or([",
      `    { column: ${v}, operator: 'eq', value: 1 },`,
      '  ])',
    ],
    plans: (r, f) =>
      planned(
        operands(r),
        f.cands.map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    // scope4 §1: a partial column warns; a genuinely opaque one is skipped (no failure)
    grade: 'named',
  },
  referencedTable: {
    // the selection embeds every name the value may hold, so a table that is seen names an embed
    use: (v, f) => [
      `  await supabase.from('users').select('${embeds(f)}').order('id', {`,
      `    referencedTable: ${v},`,
      '  })',
    ],
    plans: (r, f) =>
      planned(
        operands(r),
        [
          ...f.cands.map((c) => `r|*|users|${embeds(f)}|${c}#id`),
          ...(f.absent ? [`r|*|users|${embeds(f)}|id`] : []),
        ],
        'operand'
      ),
    // scope4 §1: an unseen table is graded at the options (the embed it names is not seen), never a failure
    grade: 'any',
    // scope4 §1 "warn at unstable options": a table that is not proven warns as it always did (`tableStable`;
    // scanner-r62b:128-141, scanner-r43v F8, scanner-annotations round 36), each candidate planned beside it
    also: (f) => !f.proof,
  },
  'rpc argument value': {
    use: (v) => [`  await supabase.rpc('fn', { a: 1, extra: ${v} })`],
    plans: (r) => {
      const keys = keysOf(r)
      return keys.every((k) => k.includes('a') && k.includes('extra')) && keys.length > 0
        ? []
        : [`keys ${JSON.stringify(keys)}`]
    },
    local: (f) => (f.held || f.lost) && !f.string,
  },
  'rpc argument key': {
    applies: (f) => !f.absent,
    use: (v) => [`  await supabase.rpc('fn', { a: 1, [${v}]: 2 })`],
    plans: (r, f) => {
      const keys = [...new Set(keysOf(r).flat())]
      return planned(keys, ['a', ...f.cands], 'key')
    },
    grade: 'any',
  },
  explain: {
    use: (v) => [`  await supabase.from('users').select('id').explain({ format: ${v} })`],
    plans: (r) => planned(selects(r), ['r|*|users|id'], 'selection'),
  },
}

/** The violations of the invariants by one reader of one case. */
function violations(reader: Reader, b: Built): string[] {
  const f = b.facts
  const { result, lines } = run(b, reader.use(b.expr, f), reader.extra?.(f))
  const out = reader.plans(result, f)
  const named = f.cands.length + f.kept.length > 0
  const local = reader.local ? reader.local(f) : f.held || f.lost || f.key
  const warns =
    local ||
    (reader.grade === 'named' && named && incomplete(f)) ||
    (reader.grade === 'any' && (incomplete(f) || !named)) ||
    (reader.grade === 'unproven' && f.cands.length > 0 && !f.proof) ||
    (reader.also?.(f) ?? false)
  const at = warnings(result)
  if (warns && !at.some((w) => w.file === 'app.ts' && lines.has(w.line)))
    out.push(`no warning at the case (${JSON.stringify(at)})`)
  if (!warns && at.length > 0) out.push(`quiet value warns (${JSON.stringify(at)})`)
  const want = reader.failure?.(f)
  const have = failures(result)
  if (JSON.stringify(have) !== JSON.stringify(want ? [want] : []))
    out.push(`failures ${JSON.stringify(have)}, expected ${JSON.stringify(want ? [want] : [])}`)
  return out
}

/** The options reader (`get`): the same shapes over the leaf `true`, read as the `get` of an rpc whose HEAD is literal. */
function getViolations(b: Built): string[] {
  const t = (s: string): string => s.replaceAll("'c0'", 'true')
  const built: Built = {
    ...b,
    module: b.module.map(t),
    body: b.body.map(t),
    params: b.params.map(t),
    expr: t(b.expr),
  }
  const { result, lines } = run(built, [
    `  const q = supabase.rpc('function_returning_row', {}, { get: ${built.expr} }).select('*', { head: true })`,
    // a discarded response modifier: what a proven HEAD reads no body of (a filter is graded by the generator, which
    // reads the method each call is sent with: `scanner-r50g.test.ts:185-192`)
    '  q.csv()',
    '  return await q',
  ])
  const f = b.facts
  const visible = f.cands.includes('c0')
  const out: string[] = []
  const at = warnings(result)
  const have = failures(result)
  // trap 2 (scope4 §4): a proven get is quiet; a visible unproven `true` warns where the discarded change depends on
  // it; a genuinely variable boolean keeps the finding
  if (f.held || f.lost) {
    // the options may differ from what is written: the verdict depends on the missing evidence (scope4 §1 options)
    if (!at.some((w) => w.file === 'app.ts' && lines.has(w.line)) || have.length > 0)
      out.push(`held get not a warning ${JSON.stringify({ at, have })}`)
  } else if (f.proof) {
    if (at.length > 0 || have.length > 0)
      out.push(`proven get graded ${JSON.stringify({ at, have })}`)
  } else if (visible) {
    if (!at.some((w) => w.file === 'app.ts' && lines.has(w.line)) || have.length > 0)
      out.push(`unseen get not a warning ${JSON.stringify({ at, have })}`)
  } else if (JSON.stringify(have) !== '["discarded-widening"]' || at.length > 0) {
    out.push(`variable get lost its finding ${JSON.stringify({ at, have })}`)
  }
  return out
}

/** The rpc argument reader over whole-object shapes (`argumentKeys`): every key planned, held or lost evidence warns. */
function objectViolations(b: BuiltObject): string[] {
  const built: Built = {
    module: b.module,
    body: b.body,
    params: b.params,
    libs: {},
    expr: b.expr,
    inBody: b.inBody,
    facts: {} as Facts,
  }
  const { result, lines } = run(built, [`  await supabase.rpc('fn', ${b.expr})`])
  const f = b.facts
  const keys = [...new Set(keysOf(result).flat())]
  const out = keys.includes('?') ? [] : planned(keys, f.cands, 'key')
  if (f.open && !keys.includes('?')) out.push('an unknown alternative keeps no unknown coverage')
  const at = warnings(result)
  // scope4 §1 rpc arguments: an alternative that may be any object warns at the argument (its keys are not seen)
  const warns = f.held || f.lost || f.open
  if (warns && !at.some((w) => w.file === 'app.ts' && lines.has(w.line)))
    out.push(`no warning at the case (${JSON.stringify(at)})`)
  if (!warns && at.length > 0) out.push(`quiet object warns (${JSON.stringify(at)})`)
  if (failures(result).length > 0) out.push(`failures ${JSON.stringify(failures(result))}`)
  return out
}

const ALL = cases()
const OBJECTS = objectCases()

/**
 * The cases whose result the design accepts as a precision loss beside the invariants, each with its citation, keyed
 * `reader: case`. Any other failure is a defect of a reader or a shared operation.
 */
const ACCEPTED: Record<string, string> = Object.fromEntries(
  [...Object.keys(READERS), 'get'].flatMap((reader) =>
    ['literal', 'unresolved'].map((leaf) => [
      `${reader}: namespace(spread present(${leaf}))`,
      // the engine matrix's own accepted row: the kept candidate `o<n>` names no export, a lost value that warns
      'conf67 F5 / scope4 §1: kept pre-spread candidate is lost',
    ])
  )
)

const ROWS: [string, string, () => string[]][] = [
  ...Object.entries(READERS).flatMap(([reader, r]) =>
    ALL.filter((c) => r.applies?.(c.built.facts, c.name) ?? true).map(
      (c) => [reader, c.name, () => violations(r, c.built)] as [string, string, () => string[]]
    )
  ),
  ...ALL.filter((c) => !/template|namespace/.test(c.name)).map(
    (c) => ['get', c.name, () => getViolations(c.built)] as [string, string, () => string[]]
  ),
  ...OBJECTS.map(
    (c) =>
      ['rpc argument object', c.name, () => objectViolations(c.built)] as [
        string,
        string,
        () => string[],
      ]
  ),
]

describe('the composition matrix of the readers (scanner level)', () => {
  it('composes every reader with every shape at depth 2', () => {
    expect(new Set(ROWS.map(([reader]) => reader)).size).toBe(Object.keys(READERS).length + 2)
    expect(ROWS.length).toBeGreaterThan(4000)
  })

  it.each(ROWS)('%s: %s', (reader, name, check) => {
    const v = check()
    if (ACCEPTED[`${reader}: ${name}`]) return
    expect(v).toEqual([])
  })
})
