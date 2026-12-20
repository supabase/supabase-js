import {
  FAILING_COVERAGE,
  ModuleGraph,
  scanFiles,
  type CoverageKind,
  type FunctionTarget,
} from '../src'
import { operands, scan, selects } from './helpers'
import {
  cases,
  ENGINE_LEAVES,
  ENGINE_SHAPES,
  incomplete,
  objectCases,
  OBJECT_SHAPES,
  PRELUDE,
  wrapObject,
  type Built,
  type BuiltObject,
  type Facts,
  type ObjectShape,
} from './matrix'

// Round 68, the readers slice, strengthened in round 70 (conf69 F3-F12): the composition matrix of the scanner's
// readers (codex/d1-freeze.md, the acceptance criterion of scanner discovery). Every reader of the scope4 §1 reader
// contract reads every source shape and leaf of the engine matrix composed at depth 2 (`./matrix`), in one scanned
// program per reader and case, and the plans, warnings and failures are checked against the scope4 invariants: every
// candidate is planned; held or lost local evidence warns at its cause (a line of the case, or the use line that reads
// it, never where its effect is written); external opacity alone stays quiet; an independently unresolved value keeps
// its failure, located at its read; no proof comes from discovery alone. No row is exempt (conf69 F9): a stated
// precision loss is a fact of the case.
// Round 72 (conf71 F5-F7, F10, F11): the root order beside a held primary table, consumed aliases of a namespace member,
// conditional and spread tree alternatives, the serialized presence of each rpc value and the method of every target,
// the direct rpc HEAD and its precedence over GET, and the count options of a mutation over the values the SDK takes.
// Round 73: a held array as the alternative of a conditional group, and a held fallback `foreignTable` beside a table that
// is absent or set.

type Result = ReturnType<typeof scanFiles>

interface Program {
  result: Result
  /** The lines of `app.ts` the case declares: its module, its parameters and its body */
  causes: Set<number>
  /** The line of each line of the reader's use, in order */
  use: number[]
  text: string[]
}

const HEADER = [...PRELUDE, 'declare const supabase: any', 'declare function decide(): boolean']

interface Source {
  module: string[]
  body: string[]
  params: string[]
  libs: Record<string, string[]>
}

function run(
  b: Source,
  use: string[],
  extra: { module?: string[]; libs?: Record<string, string[]> } = {}
): Program {
  const app: string[] = [...HEADER]
  const causes = new Set<number>()
  const lines: number[] = []
  const push = (line: string, mine: boolean): void => {
    app.push(line)
    if (mine) causes.add(app.length)
  }
  for (const l of extra.module ?? []) push(l, false)
  for (const l of b.module) push(l, true)
  push(`export async function host(${b.params.join(', ')}) {`, b.params.length > 0)
  for (const l of b.body) push(l, true)
  for (const l of use) {
    push(l, false)
    lines.push(app.length)
  }
  push('}', false)
  const main = { fileName: 'app.ts', sourceText: app.join('\n') }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [f, text] of Object.entries({ ...b.libs, ...extra.libs }))
    modules.add(f, text.join('\n'))
  const result = scanFiles([main], { modules })
  return { result, causes, use: lines, text: app }
}

/** The lines of the use that read the value `v`: where a cause of it (a computed key, the value) is written. */
const reading = (p: Program, v: string): number[] => p.use.filter((l) => p.text[l - 1]!.includes(v))

const warnings = (r: Result): { file: string; line: number }[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder')
    .map((c) => ({ file: c.location.fileName, line: c.location.line }))

/**
 * The warning violations (conf69 F12): every warning is at a cause (`at`), never where its effect is written; one is
 * there when the case warns, none when it is quiet.
 */
function graded(r: Result, warns: boolean, at: Set<number>): string[] {
  const all = warnings(r)
  const stray = all.filter((w) => w.file !== 'app.ts' || !at.has(w.line))
  const out = stray.length > 0 ? [`warning away from its cause ${JSON.stringify(stray)}`] : []
  if (warns && all.length === stray.length) out.push('no warning at the case')
  if (!warns && all.length > 0) out.push(`quiet value warns ${JSON.stringify(all)}`)
  return out
}

/** The failure violations: exactly the failure expected, once, located at one of the lines `at` (not by kind alone). */
function failed(r: Result, want: CoverageKind | undefined, at: number[]): string[] {
  const have = [
    ...new Set(
      r.coverage
        .filter((c) => FAILING_COVERAGE.has(c.kind))
        .map((c) => `${c.kind}@${c.location.fileName}:${c.location.line}`)
    ),
  ]
  const ok =
    want === undefined
      ? have.length === 0
      : have.length === 1 && at.some((l) => have[0] === `${want}@app.ts:${l}`)
  return ok
    ? []
    : [`failures ${JSON.stringify(have)}, expected ${want ?? 'none'} at ${at.join(',')}`]
}

/** What one reader plans and grades, as the violations of the invariants found. */
interface Reader {
  /**
   * The cases it reads; the reason a case is no value the reader sees is written beside each (`undefined` as a relation
   * name or a computed key, a container as a name, a column, a selection or a table)
   */
  applies?: (f: Facts) => boolean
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
  /** The lines of its use (by index) where a cause of its own is written beside those that read the value: the options */
  at?: number[]
}

const missing = (have: string[], want: string[]): string[] => want.filter((w) => !have.includes(w))

const planned = (have: string[], want: string[], what: string): string[] => {
  const m = missing(have, want)
  return m.length > 0 ? [`${what} ${m.join(', ')} not planned (have ${have.join(' ; ')})`] : []
}

/** Exactly these are planned: the candidates, and nothing a candidate is not (no proof from discovery alone). */
const exactly = (have: string[], want: string[], what: string): string[] => {
  const extra = have.filter((h) => !want.includes(h))
  return [
    ...planned(have, want, what),
    ...(extra.length > 0 ? [`${what} ${extra.join(', ')} planned beside the candidates`] : []),
  ]
}

/** The name readers (`from`, rpc name): every name planned, no name at all keeps the unresolved failure. */
const nameFailure =
  (kind: CoverageKind) =>
  (f: Facts): CoverageKind | undefined =>
    f.cands.length + f.kept.length === 0 ? kind : undefined

/**
 * The mandatory readers (select, filter columns, order, `match`): an independently unresolved value, or one a caller
 * supplies (a default: external opacity is quiet, never resolved), keeps the reader's failure; a held or lost one warns
 * instead (scope4 §1: withheld evidence warns)
 */
const mandatory =
  (kind: CoverageKind) =>
  (f: Facts): CoverageKind | undefined =>
    f.failing || f.external ? kind : undefined

const functions = (r: Result): FunctionTarget[] =>
  r.selects.flatMap((s) => (s.target.kind === 'f' ? [s.target] : []))

/** The finite interval of an rpc target: the keys it establishes (conf69 F10). */
const established = (t: FunctionTarget): string[] =>
  (t.keys ?? []).filter((k) => !(t.maybe ?? []).includes(k))

/** The selection of the `referencedTable` readers: an embed per name the value may hold, and the fallback's. */
const embeds = (f: Facts): string =>
  ['id', ...[...f.cands, ...f.kept, 'm', 'fb'].map((c) => `${c}(id, name)`)].join(', ')

/** A string reader reads no container: an object or an array is no name, column, selection or table. */
const string = (f: Facts): boolean => !f.container

/** Whether every name the value may hold is an identifier, which an export is named by (a namespace key). */
const exportable = (f: Facts): boolean =>
  [...f.cands, ...f.kept].every((c) => /^[A-Za-z_$][\w$]*$/.test(c))

/** A namespace of an export per candidate, beside a non-builder and an initialized builder (conf69 F6). */
const namespaceOf = (f: Facts, exported: (c: string) => string) => ({
  module: ["import * as qs from './qs'"],
  libs: {
    'qs.ts': [
      'declare const supabase: any',
      ...f.cands.map((c) => `export const ${c} = ${exported(c)}`),
      'export const other = 1',
      "export const init = supabase.from('t_init').select('id')",
    ],
  },
})

const builders = (r: Result, f: Facts): string[] =>
  planned(
    selects(r),
    f.cands.map((c) => `r|*|t_${c}|id`),
    'builder'
  )

/** The namespace readers read a key: `undefined` and a container are none, and a non-identifier names no export. */
const key = (f: Facts): boolean => !f.absent && string(f) && exportable(f)

const READERS: Record<string, Reader> = {
  from: {
    // `undefined` is no relation name
    applies: (f) => !f.absent && string(f),
    use: (v) => [`  await supabase.from(${v}).select('id')`],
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
    applies: (f) => !f.absent && string(f),
    use: (v) => [`  await supabase.rpc(${v})`],
    plans: (r, f) =>
      planned(
        functions(r).map((t) => t.function),
        f.cands,
        'function'
      ),
    grade: 'named',
    failure: nameFailure('unresolved-function'),
  },
  schema: {
    applies: (f) => !f.absent && string(f),
    use: (v) => [`  await supabase.schema(${v}).from('users').select('id')`],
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
    // a missing export reads `undefined`: any exposed schema, the fallback planned, which no warning grades
    local: (f) => f.held || f.lost || f.key,
  },
  // conf69 F6: the key of a namespace that exports a builder per candidate, beside a non-builder and an initialized
  // builder, consumed as a method receiver and bare (`await`)
  'namespace builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}')`),
    use: (v) => [`  await qs[${v}].select('id')`],
    plans: builders,
    // scope4 §1: a key that is not proven warns at the key, and a held or lost one even when no builder survives
    grade: 'unproven',
  },
  'namespace bare builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}').select('id')`),
    use: (v) => [`  await qs[${v}]`],
    // the request is planned where its chain is written: the namespace's module, a file of its own
    plans: () => [],
    grade: 'unproven',
    // a builder a candidate names is consumed in a function other than the one that made it: it escapes
    also: (f) => f.cands.length > 0,
  },
  // scope4 §3, the non-builder namespace controls: a key that names no builder is quiet, unless held or lost evidence
  // (or an incomplete key) may name the initialized builder
  'namespace non-builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `'n_${c}'`),
    use: (v) => [`  await qs[${v}]`],
    plans: () => [],
  },
  // a builder a candidate names escapes into the call it is passed to, and a lost key may name one; precision loss
  // (conf69 F6): a namespace member read as a value consumes no builder, so a held key that names none is quiet
  'namespace value read': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}')`),
    use: (v) => [`  console.log(qs[${v}])`],
    plans: () => [],
    local: (f) => f.lost || f.missing || f.cands.length > 0,
  },
  // conf71 F6: a const alias of the member, consumed as a receiver and bare, is the member consumed: its key warns as the
  // member's does; read as a value it consumes no builder, as the member does not
  'namespace alias builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}')`),
    use: (v) => [`  const sel = qs[${v}]`, "  await sel.select('id')"],
    plans: builders,
    grade: 'unproven',
  },
  'namespace alias bare builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}').select('id')`),
    use: (v) => [`  const sel = qs[${v}]`, '  await sel'],
    plans: () => [],
    grade: 'unproven',
    also: (f) => f.cands.length > 0,
  },
  'namespace alias non-builder': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `'n_${c}'`),
    use: (v) => [`  const sel = qs[${v}]`, '  await sel'],
    plans: () => [],
  },
  'namespace alias value read': {
    applies: key,
    extra: (f) => namespaceOf(f, (c) => `supabase.from('t_${c}')`),
    use: (v) => [`  const sel = qs[${v}]`, '  console.log(sel)'],
    plans: () => [],
    local: (f) => f.lost || f.missing || f.cands.length > 0,
    // the builder escapes into the call the alias is passed to
    at: [1],
  },
  select: {
    applies: string,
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
    applies: (f) => !f.absent && string(f),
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
    applies: (f) => !f.absent && string(f),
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
    applies: (f) => !f.absent && string(f),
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
    applies: (f) => !f.absent && string(f),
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
  // conf69 F7: the column in a nested group beside a located sibling
  'structured or group': {
    applies: (f) => !f.absent && string(f),
    use: (v) => [
      "  await supabase.from('users').select('id').or([",
      "    { column: 'username', operator: 'eq', value: 1 },",
      `    { and: [{ column: ${v}, operator: 'eq', value: 1 }] },`,
      '  ])',
    ],
    plans: (r, f) =>
      planned(
        operands(r),
        ['username', ...f.cands].map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    grade: 'named',
  },
  // conf69 F7: the column in a locally written tree a spread reads, beside a located sibling
  'structured or spread': {
    applies: (f) => !f.absent && string(f),
    use: (v) => [
      `  const tree = [{ column: ${v}, operator: 'eq', value: 1 }] as const`,
      "  await supabase.from('users').select('id').or([",
      "    { column: 'username', operator: 'eq', value: 1 },",
      '    ...tree,',
      '  ])',
    ],
    plans: (r, f) =>
      planned(
        operands(r),
        ['username', ...f.cands].map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    grade: 'named',
  },
  // conf69 F7: a container as the condition of a group beside a located sibling locates no column: its held or lost
  // evidence warns at the group, and a plain one is skipped (scope4 §1: a genuinely opaque part)
  'structured or container': {
    applies: (f) => f.container,
    use: (v) => [
      "  await supabase.from('users').select('id').or([",
      "    { column: 'username', operator: 'eq', value: 1 },",
      `    { and: [${v}] },`,
      '  ])',
    ],
    plans: (r) => exactly(operands(r), ['r|*|users|id|username'], 'operand'),
    local: (f) => f.held || f.lost,
  },
  // conf71 F7: a container as one alternative of a conditional group whose other alternative locates a column: the held or
  // lost evidence of the alternative that locates none warns at the group all the same
  'structured or conditional group': {
    applies: (f) => f.container,
    use: (v) => [
      "  const visible = [{ column: 'username', operator: 'eq', value: 1 }] as const",
      "  await supabase.from('users').select('id').or([",
      `    { and: flag ? [${v}] : visible },`,
      '  ])',
    ],
    plans: (r) => exactly(operands(r), ['r|*|users|id|username'], 'operand'),
    local: (f) => f.held || f.lost,
  },
  // r73 (conf71 F7): the held array is itself the alternative of a conditional group whose other alternative locates a
  // column: a fresh array literal around the value (the row above) is read element by element, the held array is not, so
  // its own held evidence warns at the group all the same. Nothing written fills it (`push`), so it locates no column
  'structured or held array alternative': {
    applies: (f) => f.container,
    use: (v) => [
      "  const visible = [{ column: 'username', operator: 'eq', value: 1 }] as const",
      '  const g: unknown[] = []',
      `  g.push(${v})`,
      "  await supabase.from('users').select('id').or([",
      '    { and: flag ? g : visible },',
      '  ])',
    ],
    plans: (r) => exactly(operands(r), ['r|*|users|id|username'], 'operand'),
    // the array is held whatever the value it is pushed is; it is declared on the lines before the group
    local: () => true,
    at: [4],
  },
  // r73 (conf71 F7): the container is itself an element of the tree beside a located sibling. The element or member of a
  // held container that nothing written holds reads `undefined`, which what holds the container may replace by a
  // condition: its held evidence warns at the element all the same, though no column is located
  'structured or element': {
    applies: (f) => f.container,
    use: (v) => [
      "  await supabase.from('users').select('id').or([",
      "    { column: 'username', operator: 'eq', value: 1 },",
      `    ${v},`,
      '  ])',
    ],
    plans: (r) => exactly(operands(r), ['r|*|users|id|username'], 'operand'),
    local: (f) => f.held || f.lost,
  },
  // conf71 F7: a tree a spread of a located tree initializes, which something else holds: its columns are planned, and
  // the held tree warns where it is read
  'structured or spread destination': {
    applies: (f) => !f.absent && string(f),
    use: (v) => [
      `  const visible = [{ column: ${v}, operator: 'eq', value: 1 }] as const`,
      '  const tree = [...visible]',
      '  touch(tree)',
      "  await supabase.from('users').select('id').or(tree)",
    ],
    plans: (r, f) =>
      planned(
        operands(r),
        f.cands.map((c) => `r|*|users|id|${c}`),
        'operand'
      ),
    grade: 'named',
    local: () => true,
    // the held tree, declared and read
    at: [1, 3],
  },
  referencedTable: {
    applies: string,
    // the selection embeds every name the value may hold, so a table that is seen names an embed
    use: (v, f) => [
      `  await supabase.from('users').select('${embeds(f)}').order('id', {`,
      `    referencedTable: ${v},`,
      '  })',
    ],
    plans: (r, f) => {
      const select = `r|*|users|${embeds(f)}`
      const have = operands(r)
      // a table seen is planned as the embed it names (`@table`) and its column; one that may be `undefined` (absent,
      // unproven, held or lost, never a template) keeps the column on the root (an unproven write keeps the absence a
      // reader of presence reads, conf69 F2; a held one may have been unset, conf71 F5)
      const root = !f.string && (f.absent || f.unproven || f.held || f.lost)
      return [
        ...planned(
          have,
          f.cands.flatMap((c) => [`${select}|@${c}`, `${select}|${c}#id`]),
          'operand'
        ),
        ...(root ? planned(have, [`${select}|id`], 'root') : []),
      ]
    },
    // scope4 §1: an unseen table is graded at the options (the embed it names is not seen), never a failure
    grade: 'any',
    // the options, which open on the order line
    at: [0],
    // scope4 §1 "warn at unstable options": a table that is not proven warns as it always did (`tableStable`;
    // scanner-r62b:128-141, scanner-r43v F8, scanner-annotations round 36), each candidate planned beside it
    also: (f) => !f.proof,
  },
  // conf69 F5: the SDK reads `foreignTable` where `referencedTable` may be `undefined`: its embed and columns are
  // planned beside the tables seen, for each column of a conditional order column
  'referencedTable fallback': {
    applies: string,
    use: (v, f) => [
      `  await supabase.from('users').select('${embeds(f)}').order(flag ? 'id' : 'name', {`,
      `    referencedTable: ${v},`,
      "    foreignTable: 'fb',",
      '  })',
    ],
    plans: (r, f) => {
      const select = `r|*|users|${embeds(f)}`
      const have = operands(r)
      const columns = (t: string): string[] => [
        `${select}|@${t}`,
        `${select}|${t}#id`,
        `${select}|${t}#name`,
      ]
      const out = planned(have, f.cands.flatMap(columns), 'operand')
      // the fallback is read where the primary may be `undefined`: absent, unproven, held, lost, unresolved or a
      // missing export (a template never is); precision loss: a template that names no table, or is held, plans it all the same
      const names = f.cands.length + f.kept.length
      const fallback = f.string
        ? f.held || names === 0
        : f.absent || f.unproven || f.held || f.lost || f.unresolved || f.missing
      if (fallback) out.push(...planned(have, columns('fb'), 'fallback'))
      else if (have.some((o) => o.includes('|fb#')))
        out.push('fallback planned for a table that is set')
      // options that may name any table keep the column on the root (`refTableOf`: lost, which a template is not)
      if (f.lost && !f.string)
        out.push(...planned(have, [`${select}|id`, `${select}|name`], 'root'))
      return out
    },
    grade: 'any',
    at: [0],
    also: (f) => !f.proof,
  },
  // r73 (the mirror of conf71 F5): the fallback `foreignTable` is the value that varies, and held; the primary is absent.
  // The SDK reads the fallback where `referencedTable` is `undefined`, and sends the root where that is `undefined` too:
  // the fallback's tables are planned, and the root whatever the held value is (it may have been unset)
  'foreignTable held, referencedTable absent': {
    applies: string,
    use: (v, f) => [
      `  const fh = { t: ${v} }`,
      '  touch(fh)',
      `  await supabase.from('users').select('${embeds(f)}').order('id', {`,
      '    foreignTable: fh.t,',
      '  })',
    ],
    plans: (r, f) => {
      const select = `r|*|users|${embeds(f)}`
      const have = operands(r)
      return [
        ...planned(
          have,
          f.cands.flatMap((c) => [`${select}|@${c}`, `${select}|${c}#id`]),
          'operand'
        ),
        ...planned(have, [`${select}|id`], 'root'),
      ]
    },
    grade: 'any',
    // the options, which open on the order line, are unstable: the fallback is held
    also: () => true,
    at: [2],
  },
  // r73: the same held fallback beside a primary that is set: the SDK reads the fallback only where the primary is
  // `undefined`, so neither the fallback's tables nor the root are planned; the held fallback still makes the options
  // unstable, which warns
  'foreignTable held, referencedTable set': {
    applies: string,
    use: (v, f) => [
      `  const fh = { t: ${v} }`,
      '  touch(fh)',
      `  await supabase.from('users').select('${embeds(f)}').order('id', {`,
      "    referencedTable: 'm',",
      '    foreignTable: fh.t,',
      '  })',
    ],
    plans: (r, f) => {
      const select = `r|*|users|${embeds(f)}`
      const have = operands(r)
      const out = planned(have, [`${select}|@m`, `${select}|m#id`], 'operand')
      if (have.includes(`${select}|id`)) out.push('root planned for a table that is set')
      for (const c of f.cands)
        if (have.includes(`${select}|${c}#id`))
          out.push(`fallback ${c} planned for a table that is set`)
      return out
    },
    grade: 'any',
    also: () => true,
    at: [2],
  },
  // conf69 F10: the finite interval, its established keys and the method, whatever else is planned beside it
  'rpc argument value': {
    use: (v) => [`  await supabase.rpc('fn', { a: 1, extra: ${v} })`],
    plans: (r, f) => {
      const targets = functions(r)
      if (targets.length === 0) return ['no rpc planned']
      const out: string[] = []
      // a value that may be absent, or one a hook drops from the body (a lost one may be any value but a template)
      const omitted = f.absent || f.unproven || f.hook || (f.lost && !f.string)
      for (const t of targets) {
        // the method of every target, finite or not (conf71 F10)
        if (t.method !== 'POST') out.push(`method ${t.method}`)
        if (t.keys === null) {
          out.push('finite interval replaced by unknown keys')
          continue
        }
        if ([...t.keys].sort().join(',') !== 'a,extra') out.push(`keys ${t.keys.join(',')}`)
        const sure = established(t)
        if (!sure.includes('a')) out.push('written key a unestablished')
        // a key is established where its value is never `undefined` (`presence`, read from the way it is written):
        // every proven value is, and no value that may be absent, a hook drops or a lost value replaces (a template of
        // one is a string, sent whatever it reads). Held evidence warns, never a different answer (r34a F8, r38v F12):
        // a held value keeps the presence it is written with. Precision loss: a conditional, a name and a parameter
        // may be either, though every alternative is sent
        if (f.proof && !sure.includes('extra')) out.push('proven extra unestablished')
        if (omitted && sure.includes('extra')) out.push('extra established')
        // the serialized presence each shape is written with (`Facts.present`), asserted apart from the warning: a held
        // member written as a literal keeps its historical answer (conf71 §3, held presence), a value that may be absent
        // is never established (conf71 F10)
        if (f.present && !sure.includes('extra')) out.push('present extra unestablished')
        if (!f.present && sure.includes('extra')) out.push('extra that may be absent established')
      }
      return out
    },
    // a name that is no export is no value the scanner sees, which may be a hook (`callable`)
    local: (f) => f.hook || ((f.held || f.lost || f.missing) && !f.string),
  },
  'rpc argument key': {
    // `undefined` and a container are no computed key the scanner reads
    applies: (f) => !f.absent && string(f),
    use: (v) => [`  await supabase.rpc('fn', { a: 1, [${v}]: 2 })`],
    plans: (r, f) => {
      const targets = functions(r)
      const finite = targets.filter((t) => t.keys !== null)
      if (finite.length === 0) return ['finite interval replaced by unknown keys']
      // the method of every target, the unknown one too (conf71 F10)
      const out: string[] = targets
        .filter((t) => t.method !== 'POST')
        .map((t) => `method ${t.method}`)
      const names = [...f.cands, ...f.kept]
      for (const t of finite) {
        const keys = t.keys!
        out.push(...planned(keys, ['a', ...f.cands], 'key'))
        const invented = keys.filter((k) => k !== 'a' && !names.includes(k))
        if (invented.length > 0) out.push(`keys ${invented.join(',')} invented`)
        const sure = established(t)
        if (!sure.includes('a')) out.push('written key a unestablished')
        if (f.proof && !f.cands.every((c) => sure.includes(c))) out.push('proven key unestablished')
        if (!f.proof && names.some((c) => sure.includes(c)))
          out.push('key established from discovery alone')
      }
      // an incomplete key may name any key beside those found: the unknown target is kept beside the interval
      const unknown = targets.some((t) => t.keys === null)
      if (incomplete(f) && !unknown) out.push('incomplete key keeps no unknown target')
      if (!incomplete(f) && unknown) out.push('complete key planned unknown')
      return out
    },
    grade: 'any',
  },
  // conf69 F11: the options of a mutation (`count`), which the planned request is graded by: one that is not a proven
  // literal warns (`optionsEvidence`: a count that is no literal primitive is unstable)
  'mutation count': {
    use: (v) => [`  await supabase.from('users').insert({ id: 1 }, { count: ${v} })`],
    plans: () => [],
    local: (f) => !f.proof || f.container,
  },
  explain: {
    applies: string,
    use: (v) => [`  await supabase.from('users').select('id').explain({ format: ${v} })`],
    plans: (r) => planned(selects(r), ['r|*|users|id'], 'selection'),
  },
  // conf69 F11: a plain member bag (scope4 §3: plain explain containers stay quiet), its held or lost value warns
  'explain member bag': {
    applies: string,
    use: (v) => [
      `  const config = { options: { format: ${v} } } as const`,
      "  await supabase.from('users').select('id').explain(config.options)",
    ],
    plans: (r) => planned(selects(r), ['r|*|users|id'], 'selection'),
    // the bag, read on the explain line
    at: [1],
  },
}

/** The violations of the invariants by one reader of one case. */
function violations(reader: Reader, b: Built): string[] {
  const f = b.facts
  const p = run(b, reader.use(b.expr, f), reader.extra?.(f))
  const out = reader.plans(p.result, f)
  const named = f.cands.length + f.kept.length > 0
  // a missing export is an `unsupported` loss: lost evidence of the value, where the reader keeps no failure for it (the
  // mandatory and name readers keep theirs, conf71 F9)
  const local = reader.local
    ? reader.local(f)
    : f.held || f.lost || f.key || (f.missing && reader.failure === undefined)
  const warns =
    local ||
    (reader.grade === 'named' && named && incomplete(f)) ||
    (reader.grade === 'any' && (incomplete(f) || !named)) ||
    (reader.grade === 'unproven' && f.cands.length > 0 && !f.proof) ||
    (reader.also?.(f) ?? false)
  const at = reading(p, b.expr)
  const own = (reader.at ?? []).map((i) => p.use[i]!)
  out.push(...graded(p.result, warns, new Set([...p.causes, ...at, ...own])))
  out.push(...failed(p.result, reader.failure?.(f), at))
  return out
}

/**
 * conf69 F12: a changed order column and unstable table options are two causes, each warned where it is written, beside
 * an earlier independent failure (the select that does not resolve), and the discarded change after them is no finding.
 */
function attributionViolations(b: Built): string[] {
  const f = b.facts
  const p = run(b, [
    "  const opts = { referencedTable: 'm' as const }",
    '  touch(opts)',
    "  const q = supabase.from('users')",
    "    .select(flag ? 'id, m(id)' : pick())",
    `    .order(${b.expr},`,
    '    opts)',
    '  q.csv()',
    '  await q',
  ])
  const [, , , select, column, options, discard] = p.use
  const out = failed(p.result, 'unresolved-select', [select!])
  const all = warnings(p.result)
  const value = new Set([...p.causes, column!])
  if (!all.some((w) => w.file === 'app.ts' && w.line === options))
    out.push('unstable options do not warn at the options')
  const local = f.held || f.lost || f.key
  const atValue = all.some((w) => w.file === 'app.ts' && value.has(w.line))
  if (local && !atValue) out.push('changed column does not warn at it')
  if (!local && atValue) out.push('quiet column warns')
  const stray = all.filter((w) => w.file !== 'app.ts' || !(value.has(w.line) || w.line === options))
  if (stray.length > 0) out.push(`warning away from its cause ${JSON.stringify(stray)}`)
  if (all.some((w) => w.line === discard)) out.push('warning at the discarded change')
  if (p.result.coverage.some((c) => c.kind === 'discarded-widening'))
    out.push('discarded change after the warnings is a finding')
  return out
}

/** The rpc arguments over whole-object shapes (`argumentKeys`): the finite interval, held or lost evidence warns. */
function objectViolations(b: BuiltObject): string[] {
  const p = run({ ...b, libs: {} }, [`  await supabase.rpc('fn', ${b.expr})`])
  const f = b.facts
  const targets = functions(p.result)
  const out: string[] = []
  const finite = targets.filter((t) => t.keys !== null)
  // conf69 F10: the finite interval is asserted whatever unknown coverage is kept beside it; the method of every target
  // (conf71 F10)
  if (finite.length === 0) out.push('finite interval replaced by unknown keys')
  for (const t of targets) if (t.method !== 'POST') out.push(`method ${t.method}`)
  for (const t of finite) {
    out.push(...exactly(t.keys!, f.cands, 'key'))
    const sure = established(t)
    const unproven = sure.filter((k) => !f.sure.includes(k))
    if (unproven.length > 0) out.push(`${unproven.join(',')} established without proof`)
    const unestablished = f.sure.filter((k) => !sure.includes(k))
    if (unestablished.length > 0) out.push(`${unestablished.join(',')} proven but unestablished`)
  }
  const unknown = targets.some((t) => t.keys === null)
  if (f.open && !unknown) out.push('an unknown alternative keeps no unknown target')
  if (!f.open && unknown) out.push('unknown target without an unknown alternative')
  // scope4 §1 rpc arguments: an alternative that may be any object warns at the argument (its keys are not seen)
  const at = reading(p, b.expr)
  out.push(...graded(p.result, f.held || f.lost || f.open, new Set([...p.causes, ...at])))
  out.push(...failed(p.result, undefined, at))
  return out
}

/**
 * conf69 F3, hand-off (b): a discarded `match` of an rpc root over whole-object alternatives. Whether it sends a key is
 * read per alternative: one that sends none (`{}`) makes the finding partial. Held, lost or unknown objects warn.
 */
function matchViolations(b: BuiltObject): string[] {
  const p = run({ ...b, libs: {} }, [
    "  const q = supabase.rpc('fn')",
    `  q.match(${b.expr})`,
    '  await q',
  ])
  const f = b.facts
  const at = reading(p, b.expr)
  const warns = f.held || f.lost || f.open
  const out = graded(p.result, warns, new Set([...p.causes, ...at]))
  // an object with no keys the scanner sees beside a cause of its own keeps the failure of its keys (scope4 §4 trap 4:
  // `checkEvidence` reports the independent failure); one alone is unstable, a warning as it always was
  const unresolved = (f.held || f.lost) && f.opaque === true
  const want = unresolved ? 'unresolved-operand' : warns ? undefined : 'discarded-widening'
  out.push(...failed(p.result, want, at))
  const widening = p.result.coverage.filter((c) => c.kind === 'discarded-widening')
  if (widening.some((c) => (c.partial === true) !== (f.empty === true)))
    out.push(`partial ${JSON.stringify(widening.map((c) => c.partial))}, empty ${f.empty === true}`)
  return out
}

/** The match reader's object shapes: the engine's, and a conditional with the empty object (conf69 F3). */
const MATCH_SHAPES: Record<string, ObjectShape> = {
  ...OBJECT_SHAPES,
  'conditional empty': (b) =>
    wrapObject(b, [], `(flag ? ${b.expr} : {})`, { sure: [], empty: true }),
}

// conf69 F11: the options readers over typed booleans. Each value composes boolean shapes over a boolean leaf at depth
// 2, written in an options container: what it is proven to be decides the planned methods (TS widens the member of an
// object that is not inline or `as const` to `boolean`), and grades a discarded change separately.

interface BoolFacts {
  /** The grammar proves it, as `value` */
  proof: boolean
  value?: boolean
  /** A literal `true` is one of its alternatives (an unproven `true` the request may be graded by) */
  visible: boolean
  held: boolean
  lost: boolean
}

interface Bool extends Source {
  expr: string
  inBody: boolean
  facts: BoolFacts
}

const boolLeaf = (expr: string, facts: Partial<BoolFacts>): Bool => ({
  module: [],
  body: [],
  params: [],
  libs: {},
  expr,
  inBody: false,
  facts: { proof: false, visible: false, held: false, lost: false, ...facts },
})

const BOOL_LEAVES: Record<string, Bool> = {
  true: boolLeaf('true', { proof: true, value: true, visible: true }),
  false: boolLeaf('false', { proof: true, value: false }),
  flag: boolLeaf('flag', {}),
  call: boolLeaf('decide()', {}),
}

const wrapBool = (b: Bool, lines: string[], expr: string, facts: Partial<BoolFacts>): Bool => ({
  ...b,
  module: b.inBody ? b.module : [...b.module, ...lines],
  body: b.inBody ? [...b.body, ...lines] : b.body,
  expr,
  facts: { ...b.facts, proof: false, value: undefined, ...facts },
})

const BOOL_SHAPES: Record<string, (b: Bool, n: number) => Bool | undefined> = {
  alias: (b, n) =>
    wrapBool(b, [`const a${n} = ${b.expr}`], `a${n}`, {
      proof: b.facts.proof,
      value: b.facts.value,
    }),
  conditional: (b) => wrapBool(b, [], `(flag ? ${b.expr} : false)`, {}),
  default: (b, n) =>
    b.inBody
      ? undefined
      : {
          ...b,
          params: [...b.params, `g${n}: boolean = ${b.expr}`],
          expr: `g${n}`,
          inBody: true,
          facts: { ...b.facts, proof: false, value: undefined },
        },
  'held object': (b, n) =>
    wrapBool(b, [`const h${n} = { p: ${b.expr} }`, `touch(h${n})`], `h${n}.p`, { held: true }),
  unsourced: (b, n) =>
    wrapBool(b, [`let u${n}: boolean = ${b.expr}`, `u${n} = decide()`], `u${n}`, { lost: true }),
  // a namespace export of the leaf: discovery reads it, the grammar does not prove it
  namespace: (b, n) =>
    b.module.length + b.body.length + b.params.length > 0
      ? undefined
      : {
          ...wrapBool(b, [`import * as nsb${n} from './nsb${n}'`], `nsb${n}.v`, {}),
          libs: {
            [`nsb${n}.ts`]: [
              ...PRELUDE,
              'declare function decide(): boolean',
              `export const v = ${b.expr}`,
            ],
          },
        },
}

const boolCases = (): { name: string; built: Bool }[] => {
  const out: { name: string; built: Bool }[] = []
  for (const [leaf, base] of Object.entries(BOOL_LEAVES)) {
    out.push({ name: leaf, built: base })
    for (const [inner, s1] of Object.entries(BOOL_SHAPES)) {
      const one = s1(base, 1)
      if (!one) continue
      out.push({ name: `${inner}(${leaf})`, built: one })
      for (const [outer, s2] of Object.entries(BOOL_SHAPES)) {
        const two = s2(one, 2)
        if (two) out.push({ name: `${outer}(${inner}(${leaf}))`, built: two })
      }
    }
  }
  return out
}

/** The containers an option is written in: whether TS widens its members, and whether something holds it. */
interface Container {
  lines: (o: string) => string[]
  expr: (o: string) => string
  widened: boolean
  held: boolean
}

const CONTAINERS: Record<string, Container> = {
  inline: { lines: () => [], expr: (o) => o, widened: false, held: false },
  widened: {
    lines: (o) => [`  const opts = ${o}`],
    expr: () => 'opts',
    widened: true,
    held: false,
  },
  'as const': {
    lines: (o) => [`  const opts = ${o} as const`],
    expr: () => 'opts',
    widened: false,
    held: false,
  },
  held: {
    lines: (o) => [`  const opts = ${o}`, '  touch(opts)'],
    expr: () => 'opts',
    widened: true,
    held: true,
  },
}

/**
 * The discarded changes of a request an rpc's options send (`changeOf`): `body` where a proven HEAD reads no body of
 * it, `filter` where the finding is graded by the methods the calls are sent with
 */
const CHANGES: Record<string, { select: string; discard: string; body?: true; filter?: true }> = {
  // a body change of a request a literal HEAD sends: a proven GET reads no body of it
  csv: { select: "'*', { head: true }", discard: 'q.csv()', body: true },
  // metadata changes, which a HEAD request keeps (scanner-r45g F5)
  explain: { select: "'*', { head: true }", discard: 'q.explain()' },
  reselect: { select: "'*', { head: true }", discard: "q.select('id', { count: 'exact' })" },
  // a select that sends no HEAD keeps every method as planned
  'no head': { select: "'*'", discard: 'q.csv()' },
  // a filter of an rpc call, graded by the methods each call is sent with: a literal HEAD turns a GET into HEAD
  filter: { select: "'*', { head: true }", discard: "q.eq('id', 1)", filter: true },
}

const methodsOf = (targets: FunctionTarget[]): string[] =>
  [...new Set(targets.map((t) => t.method))].sort()

function getViolations(b: Bool, container: string, change: string): string[] {
  const c = CONTAINERS[container]!
  const d = CHANGES[change]!
  const f = b.facts
  const o = `{ get: ${b.expr} }`
  const p = run(b, [
    ...c.lines(o),
    `  const q = supabase.rpc('function_returning_row', { a: 1 }, ${c.expr(o)}).select(${d.select})`,
    `  ${d.discard}`,
    '  return await q',
  ])
  const out: string[] = []
  const targets = functions(p.result)
  // the planned methods: a proven get is the one written, both where TS reads the member as `boolean`; any other may be
  // either (scanner-r45g F5, scanner-r50g F3), and options something else holds may hold a `head` too
  const proof = f.proof && !c.held
  const methods = c.held
    ? ['GET', 'HEAD', 'POST']
    : proof && !c.widened
      ? [f.value ? 'GET' : 'POST']
      : ['GET', 'POST']
  out.push(...expectEqual('methods', methodsOf(targets), [...methods].sort()))
  // the method correlation of the interval (conf69 F10): every method's target establishes the written key
  if (targets.some((t) => JSON.stringify(t.keys) !== '["a"]' || established(t).length !== 1))
    out.push(`keys ${JSON.stringify(targets.map((t) => [t.method, t.keys, t.maybe]))}`)
  const setup = c.lines('').length
  const discard = p.use[setup + 1]!
  const causes = new Set([...p.causes, ...p.use.slice(0, setup + 1)])
  const unstable = c.held || f.held || f.lost
  // trap 2 (scope4 §4): a proven get is quiet for a body change of a literal HEAD; a visible unproven `true` warns where
  // the body or filter change depends on it; a genuinely variable boolean keeps the finding; held or lost options warn (they may
  // differ from what is written)
  const body = d.body === true
  const quiet = body && proof && f.value === true
  const warns = unstable || ((body || d.filter === true) && !proof && f.visible)
  out.push(...graded(p.result, warns, causes))
  out.push(...failed(p.result, warns || quiet ? undefined : 'discarded-widening', [discard]))
  // a filter's finding is graded with the methods each call is sent with: a proven get is sent as written (TS widens
  // the type, not the value), and a literal HEAD turns a GET into HEAD, never a POST (scanner-r45g F5: POST stays POST)
  // precision loss: a proven `false` keeps the methods TS widens it to
  const sent = proof && f.value ? ['GET'] : methods
  const want = [...new Set(sent.map((m) => (m === 'GET' ? 'HEAD' : m)))].sort()
  const findings = p.result.coverage.filter((x) => x.kind === 'discarded-widening')
  if (d.filter)
    for (const w of findings)
      out.push(...expectEqual('finding graded', methodsOf(w.rpc ?? []), want))
  return out
}

/** The select options (`head`): one not proven, or written in a held container, warns (`optionsEvidence`). */
function headViolations(b: Bool, container: string): string[] {
  const c = CONTAINERS[container]!
  const o = `{ head: ${b.expr} }`
  const p = run(b, [...c.lines(o), `  await supabase.from('users').select('id', ${c.expr(o)})`])
  const out = planned(selects(p.result), ['r|*|users|id'], 'selection')
  out.push(...graded(p.result, !(b.facts.proof && !c.held), new Set([...p.causes, ...p.use])))
  out.push(...failed(p.result, undefined, p.use))
  return out
}

/**
 * conf71 F10: the method correlation of an uncertain interval. The `get` of each value plans its methods, and every
 * method's target holds the interval the arguments are written with: an established key and a maybe-key, or the unknown
 * keys of an argument the scanner does not read.
 */
const ARGUMENTS: Record<string, { expr: string; keys: string[] | null; sure: string[] }> = {
  uncertain: { expr: '{ a: 1, extra: flag ? 1 : undefined }', keys: ['a', 'extra'], sure: ['a'] },
  unknown: { expr: 'pick()', keys: null, sure: [] },
}

function intervalViolations(b: Bool, container: string, argument: string): string[] {
  const c = CONTAINERS[container]!
  const a = ARGUMENTS[argument]!
  const f = b.facts
  const o = `{ get: ${b.expr} }`
  const p = run(b, [
    ...c.lines(o),
    `  await supabase.rpc('function_returning_row', ${a.expr}, ${c.expr(o)})`,
  ])
  const targets = functions(p.result)
  const proof = f.proof && !c.held
  const methods = c.held
    ? ['GET', 'HEAD', 'POST']
    : proof && !c.widened
      ? [f.value ? 'GET' : 'POST']
      : ['GET', 'POST']
  const out = expectEqual('methods', methodsOf(targets), methods)
  for (const t of targets) {
    out.push(
      ...expectEqual(`${t.method} keys`, t.keys && [...t.keys].sort(), a.keys),
      ...expectEqual(`${t.method} established`, t.keys && established(t), a.keys && a.sure)
    )
  }
  // an argument the scanner does not read warns at it, and so do held or lost options
  const warns = c.held || f.held || f.lost || a.keys === null
  out.push(...graded(p.result, warns, new Set([...p.causes, ...p.use])))
  out.push(...failed(p.result, undefined, p.use))
  return out
}

/**
 * conf71 F11: the rpc's own `head`, alone and beside a literal `get: true` it takes precedence over (the SDK sends
 * `head ? 'HEAD' : get ? 'GET' : 'POST'`). The planned methods and the discarded change are asserted apart: a head
 * proven `true` (whatever TS widens it to) sends HEAD, which reads no body, and grades a filter as HEAD.
 */
const RPC_HEADS: Record<string, (v: string) => string> = {
  head: (v) => `{ head: ${v} }`,
  'get and head': (v) => `{ get: true, head: ${v} }`,
}

const RPC_CHANGES: Record<string, { discard: string; body?: true; filter?: true }> = {
  csv: { discard: 'q.csv()', body: true },
  explain: { discard: 'q.explain()' },
  filter: { discard: "q.eq('id', 1)", filter: true },
}

function rpcHeadViolations(b: Bool, container: string, form: string, change: string): string[] {
  const c = CONTAINERS[container]!
  const d = RPC_CHANGES[change]!
  const f = b.facts
  const o = RPC_HEADS[form]!(b.expr)
  const p = run(b, [
    ...c.lines(o),
    `  const q = supabase.rpc('function_returning_row', { a: 1 }, ${c.expr(o)})`,
    `  ${d.discard}`,
    '  return await q',
  ])
  const targets = functions(p.result)
  const proof = f.proof && !c.held
  // a flag proven where TS does not widen it is the one written; any other may be either, and options something else
  // holds may hold any flag
  const heads = proof && !c.widened ? [f.value!] : [true, false]
  const gets = form === 'head' ? [false] : c.widened ? [true, false] : [true]
  const methods = c.held
    ? ['GET', 'HEAD', 'POST']
    : [...new Set(heads.flatMap((h) => gets.map((g) => (h ? 'HEAD' : g ? 'GET' : 'POST'))))].sort()
  const out = expectEqual('methods', methodsOf(targets), methods)
  if (targets.some((t) => JSON.stringify(t.keys) !== '["a"]' || established(t).length !== 1))
    out.push(`keys ${JSON.stringify(targets.map((t) => [t.method, t.keys, t.maybe]))}`)
  const setup = c.lines('').length
  const discard = p.use[setup + 1]!
  const causes = new Set([...p.causes, ...p.use.slice(0, setup + 1)])
  // a head that is not a written primitive, or options something else holds, warn at the options (`optionsEvidence`)
  const warns = !proof
  const quiet = d.body === true && f.value === true
  out.push(...graded(p.result, warns, causes))
  out.push(...failed(p.result, warns || quiet ? undefined : 'discarded-widening', [discard]))
  const want = f.value === true ? ['HEAD'] : methods
  const findings = p.result.coverage.filter((x) => x.kind === 'discarded-widening')
  if (d.filter)
    for (const w of findings)
      out.push(...expectEqual('finding graded', methodsOf(w.rpc ?? []), want))
  return out
}

/**
 * conf71 F11: the count options of a mutation over the values the SDK takes (`'exact' | 'planned' | 'estimated'`), in
 * each container: a count that is no proven literal, or options something else holds, warn at the options.
 */
const COUNTS: Record<string, { lines: string[]; expr: string; proof: boolean }> = {
  exact: { lines: [], expr: "'exact'", proof: true },
  planned: { lines: [], expr: "'planned'", proof: true },
  estimated: { lines: [], expr: "'estimated'", proof: true },
  alias: { lines: ["  const count = 'planned'"], expr: 'count', proof: true },
  conditional: { lines: [], expr: "(flag ? 'exact' : 'estimated')", proof: false },
  'held object': {
    lines: ["  const counted = { p: 'exact' as const }", '  touch(counted)'],
    expr: 'counted.p',
    proof: false,
  },
}

const MUTATIONS: Record<string, (o: string) => string> = {
  update: (o) => `update({ id: 1 }, ${o}).eq('id', 1)`,
  insert: (o) => `insert({ id: 1 }, ${o})`,
  upsert: (o) => `upsert({ id: 1 }, ${o})`,
  delete: (o) => `delete(${o}).eq('id', 1)`,
}

function countViolations(count: string, container: string, mutation: string): string[] {
  const v = COUNTS[count]!
  const c = CONTAINERS[container]!
  const o = `{ count: ${v.expr} }`
  const p = run({ module: [], body: [], params: [], libs: {} }, [
    ...v.lines,
    ...c.lines(o),
    `  await supabase.from('users').${MUTATIONS[mutation]!(c.expr(o))}`,
  ])
  const call = p.use[p.use.length - 1]!
  const value = p.use.slice(0, v.lines.length)
  const warns = c.held || !v.proof
  // the options warn where they are passed; a held value where it is written too
  const out = graded(p.result, warns, new Set([call, ...(v.proof ? [] : value)]))
  out.push(...failed(p.result, undefined, p.use))
  return out
}

const expectEqual = (what: string, have: unknown, want: unknown): string[] =>
  JSON.stringify(have) === JSON.stringify(want)
    ? []
    : [`${what} ${JSON.stringify(have)}, expected ${JSON.stringify(want)}`]

// The explicit controls conf69 F11 names, each as written in its round: they keep their verdicts in the matrix.

const program = (...lines: string[]): string => lines.join('\n')
type Scanned = ReturnType<typeof scan>
const escapedLines = (r: Scanned): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)
const failing = (r: Scanned): string[] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => `${c.kind}@${c.location.line}`)
const findingMethods = (r: Scanned): string[] =>
  methodsOf(r.coverage.filter((c) => c.kind === 'discarded-widening').flatMap((c) => c.rpc ?? []))

const r45g = (options: string, select: string, discard: string, setup: string[] = []) =>
  scan(
    program(
      'async function load(flag: boolean) {',
      ...setup,
      `  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})`,
      `  ${discard}`,
      '  return await q',
      '}'
    )
  )
const ONCE = ['  const options = { get: true }']
const HEAD = "'*', { head: true }"
const R50G_CONFIG = [
  '  const config = {',
  '    get: true,',
  "    label() { return 'read' },",
  '  } as const',
]
const r50g = (options: string, select: string, discard: string, setup = R50G_CONFIG) =>
  scan(
    program(
      'declare const supabase: any',
      'async function load(flag: boolean) {',
      ...setup,
      `  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})`,
      `  ${discard}`,
      '  return await q',
      '}'
    )
  )
/** The line of the request of `r50g` */
const R50G_LINE = 3 + R50G_CONFIG.length
const explainBag = (options: string, setup: string[] = []) =>
  scan(
    program(
      'async function f(opts: { format?: "json" | "text" }) {',
      ...setup,
      `  return await supabase.from('messages').select('id').explain(${options}).throwOnError()`,
      '}'
    )
  )
const r41p = (body: string[], params = '') =>
  scan(program(`async function f(${params}) {`, ...body.map((l) => `  ${l}`), '}'))
const R41P_HELD = ["const cfg = { count: 'exact' } as const", 'Object.assign(cfg, {})']
const r60p = (setup: string[]) =>
  scan(
    program(
      'declare const supabase: any',
      'declare function touch(x: unknown): void',
      ...setup,
      "await supabase.from('users').select('username').explain(config.options)"
    )
  )

type Control = [string, () => string[]]

const CONTROLS: Control[] = [
  // scanner-r45g.test.ts:28-84
  [
    'r45g F5: widened options graded HEAD',
    () =>
      expectEqual('methods', findingMethods(r45g('options', HEAD, 'q.limit(1)', ONCE)), ['HEAD']),
  ],
  ...['q.single()', 'q.maybeSingle()', 'q.csv()'].map(
    (d): Control => [
      `r45g F5: no finding for a discarded ${d} of a proven GET turned HEAD`,
      () => [
        ...expectEqual('inline', failing(r45g('{ get: true }', HEAD, d)), []),
        ...expectEqual('widened', failing(r45g('options', HEAD, d, ONCE)), []),
      ],
    ]
  ),
  [
    'r45g F5: an embedded filter of the proven HEAD graded HEAD',
    () =>
      expectEqual('methods', findingMethods(r45g('options', HEAD, "q.eq('embed.id', 1)", ONCE)), [
        'HEAD',
      ]),
  ],
  [
    'r45g F5: discarded explain and reselection keep the finding',
    () => [
      ...expectEqual('explain', failing(r45g('{ get: true }', HEAD, 'q.explain()')), [
        'discarded-widening@3',
      ]),
      ...expectEqual(
        'reselect',
        failing(r45g('{ get: true }', HEAD, "q.select('id', { count: 'exact' })")),
        ['discarded-widening@3']
      ),
    ],
  ],
  [
    'r45g F5: a get that is not proven keeps POST',
    () =>
      expectEqual('methods', findingMethods(r45g('{ get: flag }', HEAD, 'q.limit(1)')), [
        'HEAD',
        'POST',
      ]),
  ],
  [
    'r45g F5: no HEAD keeps the planned methods',
    () => [
      ...expectEqual(
        'methods',
        findingMethods(r45g('options', "'*', { head: false }", 'q.limit(1)', ONCE)),
        ['GET', 'POST']
      ),
      ...expectEqual('finding', failing(r45g('{ get: true }', "'*'", 'q.single()')), [
        'discarded-widening@3',
      ]),
    ],
  ],
  [
    'r45g F5: POST stays POST',
    () => expectEqual('methods', findingMethods(r45g('{}', HEAD, 'q.limit(1)')), ['POST']),
  ],
  // scanner-r45g.test.ts:122-130
  [
    'r45g F8: a member bag of literals is quiet',
    () =>
      expectEqual(
        'warnings',
        escapedLines(
          explainBag('config.options', [
            '  const config = { options: { format: "json" } } as const',
          ])
        ),
        []
      ),
  ],
  [
    'r45g F8: a member of a parameter is quiet',
    () => expectEqual('warnings', escapedLines(explainBag('{ format: opts.format }')), []),
  ],
  [
    'r45g F8: a parameter bag warns',
    () => expectEqual('warnings', escapedLines(explainBag('opts')).length, 1),
  ],
  // scanner-r50g.test.ts:128-193
  ...['q.csv()', 'q.single()', 'q.limit(1)', "q.eq('embed.id', 1)"].map(
    (d): Control => [
      `r50g F3: the unseen get of a discarded ${d} warns`,
      () => {
        const r = r50g('{ get: config.get }', HEAD, d)
        return [
          ...expectEqual('failures', failing(r), []),
          ...expectEqual('warnings', escapedLines(r), [R50G_LINE]),
        ]
      },
    ]
  ),
  [
    'r50g F3: both methods planned',
    () =>
      expectEqual(
        'methods',
        methodsOf(functions(r50g('{ get: config.get }', HEAD, 'q.limit(1)'))),
        ['GET', 'POST']
      ),
  ],
  ...(
    [
      ['a get not written as true', '{ get: flag }', HEAD],
      ['a select that sends no HEAD', '{ get: config.get }', "'*'"],
      ['a head that is false', '{ get: config.get }', "'*', { head: false }"],
    ] as const
  ).map(
    ([what, options, select]): Control => [
      `r50g F3: ${what} keeps the finding`,
      () => {
        const r = r50g(options, select, 'q.csv()')
        return [
          ...expectEqual('failures', failing(r), [`discarded-widening@${R50G_LINE + 1}`]),
          ...expectEqual('warnings', escapedLines(r), []),
        ]
      },
    ]
  ),
  [
    'r50g F3: a discarded explain keeps the finding',
    () =>
      expectEqual('failures', failing(r50g('{ get: config.get }', HEAD, 'q.explain()')), [
        `discarded-widening@${R50G_LINE + 1}`,
      ]),
  ],
  ...['q.csv()', 'q.single()'].map(
    (d): Control => [
      `r50g F3: a proven get is quiet for a discarded ${d}`,
      () => {
        const r = r50g('{ get: true }', HEAD, d, [])
        return [
          ...expectEqual('failures', failing(r), []),
          ...expectEqual('warnings', escapedLines(r), []),
        ]
      },
    ]
  ),
  // scanner-r60p.test.ts:296-307
  [
    'r60p F9: a member bag of literals is quiet',
    () =>
      expectEqual(
        'warnings',
        escapedLines(r60p(["const config = { options: { format: 'json' } } as const"])),
        []
      ),
  ],
  [
    'r60p F9: a spread of written keys is quiet',
    () =>
      expectEqual(
        'warnings',
        escapedLines(
          r60p([
            "const inner = { options: { analyze: true, format: 'json' } } as const",
            'const config = { options: { analyze: true }, ...inner } as const',
          ])
        ),
        []
      ),
  ],
  // scanner-r41p.test.ts:154-194, the mutation count controls (conf71 F11)
  [
    'r41p F7: held options of update warn at the options',
    () => {
      const r = r41p([
        ...R41P_HELD,
        "await supabase.from('messages').update({ message: 'x' }, cfg).eq('id', 1).throwOnError()",
      ])
      return [
        ...expectEqual('warnings', escapedLines(r), [4]),
        ...expectEqual('failures', failing(r), []),
      ]
    },
  ],
  [
    'r41p F7: held options of insert, upsert and delete warn at the options',
    () =>
      expectEqual(
        'warnings',
        escapedLines(
          r41p([
            ...R41P_HELD,
            "await supabase.from('messages').insert({ message: 'x' }, cfg).throwOnError()",
            "await supabase.from('messages').upsert({ message: 'x' }, cfg).throwOnError()",
            "await supabase.from('messages').delete(cfg).eq('id', 1).throwOnError()",
          ])
        ),
        [4, 5, 6]
      ),
  ],
  [
    'r41p F7: a count that is a parameter warns',
    () =>
      expectEqual(
        'warnings',
        escapedLines(
          r41p(
            ["await supabase.from('messages').update({ message: 'x' }, { count }).throwOnError()"],
            "count: 'exact' | 'planned'"
          )
        ),
        [2]
      ),
  ],
  [
    'r41p F7: literal options and none are quiet',
    () => {
      const r = r41p([
        "await supabase.from('messages').update({ message: 'x' }, { count: 'exact' }).eq('id', 1).throwOnError()",
        "await supabase.from('messages').insert({ message: 'x' }, { count: 'exact' }).throwOnError()",
        "await supabase.from('messages').delete({ count: 'exact' }).eq('id', 1).throwOnError()",
        "await supabase.from('messages').delete().eq('id', 1).throwOnError()",
        "await supabase.from('messages').update({ message: 'x' }).eq('id', 1).throwOnError()",
      ])
      return [
        ...expectEqual('warnings', escapedLines(r), []),
        ...expectEqual('failures', failing(r), []),
      ]
    },
  ],
  // conf69 F11: a held and a nonplain explain container warn
  [
    'a held explain container warns',
    () =>
      expectEqual(
        'warnings',
        escapedLines(r60p(["const config = { options: { format: 'json' } }", 'touch(config)'])),
        [5]
      ),
  ],
  [
    'a nonplain explain container (a computed key) warns',
    () =>
      expectEqual(
        'warnings',
        escapedLines(explainBag('{ [key]: "json" }', ['  const key = pick()'])).length,
        1
      ),
  ],
]

const ALL = cases(ENGINE_LEAVES, ENGINE_SHAPES)
const BOOLS = boolCases()

type Row = [string, string, () => string[]]

const ROWS: Row[] = [
  ...Object.entries(READERS).flatMap(([reader, r]) =>
    ALL.filter((c) => r.applies?.(c.built.facts) ?? true).map(
      (c): Row => [reader, c.name, () => violations(r, c.built)]
    )
  ),
  // a column that may be `undefined` or a container is no column the order reads; one that keeps the order reader's own
  // failure (an unresolved or external one) is graded beside an embedding select by the embedding (`ifEmbedding`),
  // which is no second cause warned: those are the order reader's rows
  ...ALL.filter((c) => {
    const f = c.built.facts
    return !f.absent && string(f) && !f.failing && !f.external
  }).map((c): Row => ['attribution', c.name, () => attributionViolations(c.built)]),
  ...objectCases().map(
    (c): Row => ['rpc argument object', c.name, () => objectViolations(c.built)]
  ),
  ...objectCases(MATCH_SHAPES).map(
    (c): Row => ['match object', c.name, () => matchViolations(c.built)]
  ),
  ...BOOLS.flatMap((c) =>
    Object.keys(CONTAINERS).flatMap((container): Row[] => [
      ...Object.keys(CHANGES).map(
        (change): Row => [
          `get ${change}`,
          `${container}(${c.name})`,
          () => getViolations(c.built, container, change),
        ]
      ),
      ['select head', `${container}(${c.name})`, () => headViolations(c.built, container)],
      ...Object.keys(ARGUMENTS).map(
        (argument): Row => [
          'rpc interval',
          `${container}(${c.name}), ${argument}`,
          () => intervalViolations(c.built, container, argument),
        ]
      ),
      ...Object.keys(RPC_HEADS).flatMap((form) =>
        Object.keys(RPC_CHANGES).map(
          (change): Row => [
            `rpc ${form} ${change}`,
            `${container}(${c.name})`,
            () => rpcHeadViolations(c.built, container, form, change),
          ]
        )
      ),
    ])
  ),
  ...Object.keys(COUNTS).flatMap((count) =>
    Object.keys(CONTAINERS).flatMap((container) =>
      Object.keys(MUTATIONS).map(
        (mutation): Row => [
          'mutation count options',
          `${mutation} ${container}(${count})`,
          () => countViolations(count, container, mutation),
        ]
      )
    )
  ),
  ...CONTROLS.map(([name, check]): Row => ['control', name, check]),
]

describe('the composition matrix of the readers (scanner level)', () => {
  it('composes every reader with every shape at depth 2', () => {
    const readers = new Set(ROWS.map(([reader]) => reader))
    // the readers, the attribution, the two object readers, the get changes, the select head, the controls, the rpc
    // interval, the rpc head changes and the mutation count options
    expect(readers.size).toBe(
      Object.keys(READERS).length +
        4 +
        Object.keys(CHANGES).length +
        1 +
        1 +
        Object.keys(RPC_HEADS).length * Object.keys(RPC_CHANGES).length +
        1
    )
    expect(ROWS.length).toBeGreaterThan(8000)
  })

  it.each(ROWS)('%s: %s', (_reader, _name, check) => {
    expect(check()).toEqual([])
  })
})
