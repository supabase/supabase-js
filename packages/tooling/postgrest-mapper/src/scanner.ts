import { visitorKeys } from 'oxc-parser'
import {
  COLUMN_LIST,
  childScope,
  enterScope,
  isNode,
  patternIds,
  type Binding,
  type Scope,
  type Node,
} from './ast'
import {
  BUILDER_METHODS,
  COLUMN_METHOD_SET,
  FALLBACK_PAIR_LIMIT,
  MATCH_METHOD_SET,
  MAX_CALL_REQUESTS,
  MAX_RESOLVED_VALUES,
  MUTATION_METHODS,
  NOT_A_CLIENT,
  NOT_A_CLIENT_NAMESPACED,
  OPTIONS_ARG_INDEX,
  REFERENCED_TABLE_METHOD_SET,
  type ReferencedTableMethod,
} from './methods'
import { ModuleGraph } from './modules'
import {
  argumentKeys,
  classify,
  alternativeStrings,
  discover,
  discoverElement,
  discoverMember,
  discoverStrings,
  explainUnresolved,
  isPrimitive,
  isUndefinedLiteral,
  objectKeys,
  provenProperty,
  provenString,
  plainContainer,
  propertyRead,
  provenUndefined,
  staticKey,
  stringsOf,
  union,
  unwrapReceiver,
  unwrapValue,
  writtenKey,
  type Access,
  type Alternative,
  type Classified,
  type Discovery,
  type Gap,
  type Key,
  type Strings,
  type StringsState,
  type Reach,
  type Sent,
} from './resolve'
import { WarnedRequests } from './warned'
import type {
  CoverageEntry,
  CoverageKind,
  FallbackPair,
  FileScan,
  FunctionTarget,
  OperandRequest,
  PlanTarget,
  RelationTarget,
  RpcMethod,
  ScanOptions,
  ScanResult,
  SchemaScope,
  SelectRequest,
  SourceFile,
  SourceLocation,
} from './types'

// ---------------------------------------------------------------- chain state
type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'
/**
 * `head`: a select of the request has a `head` option that is a proven literal `true`, so the SDK sends HEAD for what
 * would be a GET (a relation read, an rpc call that sends GET). `sent` (an rpc call): the method its own options are
 * proven to send, `HEAD` for a literal `head: true` (`head` wins over `get`) and `GET` for a literal `get: true` with no
 * `head`, whatever TypeScript widens the options to: the methods it is planned for beyond it are not sent. The planned
 * methods stay the ones the call is typed with: only the grading of a discarded change reads them (`discardedWidening`).
 * `unseenGet` (an rpc call): where the options write a `get` that is `true` and the proof of it is withheld
 * (`optionsEvidence`): the node that says so, `'foreign'` when it stands in another module, which has no position here.
 */
type Root =
  | { type: 'relation'; names: string[] | undefined; method: HttpMethod; head?: true }
  | {
      type: 'function'
      names: string[] | undefined
      keys: string[] | null
      maybe: string[]
      /** the argument is recovered through a held key (`Sent.open`): every key set is planned too */
      open?: true
      methods: RpcMethod[]
      head?: true
      sent?: 'GET' | 'HEAD'
      unseenGet?: Node | 'foreign'
    }

/**
 * Whether an rpc call is proven to send HEAD: its own options say so, or a select with a literal `head: true` turns the
 * GET they prove into one (`Root.sent`). A call whose method is not proven keeps the alternatives it is planned for.
 */
function sendsHead(root: Extract<Root, { type: 'function' }>): boolean {
  return root.sent === 'HEAD' || (root.sent === 'GET' && root.head === true)
}

/**
 * What a builder chain looks like at one point, mirroring the builder's type state: the schema (`undefined`: no
 * `.schema()` call, so the default schema; `'unresolved'`: a `.schema()` whose argument does not resolve, so any exposed
 * schema; `'exposed'`: one that may name a schema besides those it finds, where no exposed schemas are known), what `.from()` / `.rpc()` named, and the select the builder carries.
 */
interface Chain {
  schemas: string[] | 'unresolved' | 'exposed' | undefined
  root: Root | undefined
  /** the current select: `['*']` until a `.select(q)`; `undefined` when it doesn't resolve */
  select: string[] | undefined
  /**
   * The call that created the request the chain is a builder of, when it is a filter builder, which a call changes in
   * place: `rpc()` returns one, and the first `.select()` / `.insert()` / ... of the bare query builder `.from()` returns
   * clones its state into a new one. A bare relation builder has none: it is reusable, and each such call starts a
   * request of its own. Two chains with the same request are one builder, however many variables hold it.
   */
  request: Node | undefined
  /**
   * Where a relation or schema name of the chain was read out of an object that something else holds (`holdsName`): the
   * request the chain starts is created later (`select`, `insert`, ...), so it warns from there when it is created.
   * `'foreign'` when the object is in a module no walk covers (the module is not scanned): nothing there warns, so the
   * use that creates the request does (`startHeld`). `'walked'` when it is in a module the scan walks and that walk
   * warns at the name itself: the use that creates the request only takes the warning as its own (`startHeld`).
   */
  held?: number | 'foreign' | 'walked'
}
/**
 * The select strings an argument stands for. No argument, or one that is `undefined` (an alias of it too), selects the
 * star, as the SDK does: the candidate, whether or not it is proven (`provenUndefined`), so that withholding the proof
 * never loses it; `apply` warns where the request depends on the proof (`unprovenSelect`). A column list
 * (`.select(['id', 'name'] as const)`, a parameter annotated with a list of literals) selects plain columns of the
 * relation, so it plans like the star: nothing in it names an embed, a cast or a JSON path. The argument is read at each
 * alternative it was written as (`discover`: an annotated alias, a `let`, a destructured name, a tuple element, a
 * default, each element of a loop, each alternative of a conditional, each export a namespace key names, a property
 * established absent), each a selection of its own: a candidate, never a proof. `complete` says whether the candidates
 * are all the selections (an alternative that does not resolve is left out, and the result is incomplete), and
 * `unresolved` whether one did not resolve, a cause of its own that no warning at a key explains. Each reader of the
 * select (`apply`, `unprovenSelect`, `recordSelect`) projects this one result (`FileScanner.selection`).
 */
interface Selection {
  values: string[] | undefined
  complete: boolean
  unresolved: boolean
  found: Discovery
  /** The gaps of the discovery and of each template substitution it reads (`StringsState`) */
  gaps: Gap[]
  /** The computed keys that selected an alternative, a substitution's included */
  keys: Key[]
  /** The grade of the argument, of this discovery (`classify`) */
  classified: Classified
  /** What each alternative selects, `undefined` where it does not resolve */
  parts: { alt: Alternative; values: string[] | undefined }[]
}

function selectValues(arg: Node, scope: Scope, access: Access): Selection {
  const found = discover(arg, scope)
  const state = { complete: found.complete, gaps: [...found.gaps], keys: [] as Key[] }
  const parts = found.alternatives.map((alt) => {
    // `undefined` (the star, an absent property too) and a list of columns are selections too: read here, where
    // `undefined` is no string
    const star =
      alt.absent ||
      isUndefinedLiteral(alt.node, alt.scope) ||
      alt.node.type === 'ArrayExpression' ||
      alt.node.type === COLUMN_LIST
    return { alt, values: star ? ['*'] : alternativeStrings(alt, new Set(), state, found.budget) }
  })
  const resolved = parts.flatMap((p) => (p.values ? [p.values] : []))
  const values = resolved.length > 0 ? union(resolved) : undefined
  const unresolved = values === undefined || resolved.length < parts.length
  const classified = classify(arg, scope, access, found)
  return {
    values,
    complete: state.complete && !unresolved,
    unresolved,
    found,
    gaps: state.gaps,
    keys: [...found.alternatives.flatMap((alt) => alt.keys), ...state.keys],
    classified,
    parts,
  }
}

const EMPTY: Chain = { schemas: undefined, root: undefined, select: ['*'], request: undefined }

/**
 * Whether a gap of a reader's discovery is explained by a warning at its cause (scope4 §1, `FileScanner.gapCauses`): a
 * value the program writes that discovery drops (`unsupported`), or a computed key that may name more than it finds
 * (`key`). A caller's value (`external`) and an alternative that does not resolve (`unresolved`) are explained by none:
 * the reader keeps its failure for them. Nor is a read with no end, or a selected export that does not resolve
 * (`unsupported` at a binding nothing writes or the one a cycle reads, or at a namespace member: a name no export is,
 * or an export written again): what it selects does not resolve (scope4 §4 trap 4). Precision loss: a namespace member
 * the bound of discovery stops at reads as one of those.
 */
function explainedGap(g: Gap): boolean {
  if (g.kind === 'key') return true
  if (g.kind !== 'unsupported') return false
  if (g.key) return true
  const object = g.node.type === 'MemberExpression' ? unwrapValue(g.node.object as Node) : undefined
  if (object?.type === 'Identifier' && g.scope.resolve(object.name)?.namespace !== undefined)
    return false
  return g.binding === undefined || (g.binding.scope.host?.isWritten(g.binding) ?? true)
}

/**
 * Whether an alternative that does not resolve (its `unresolved` gap, or the alternative of a reader) stands for what an
 * explained gap leaves out: the member an incomplete key reads, which may be any export.
 */
function coveredBy(node: Node, gaps: Gap[]): boolean {
  return gaps.some((g) => explainedGap(g) && (g.node === node || g.key?.member === node))
}

/**
 * Whether a gap of a reader's discovery is a cause of its own (`explainedGap`, `coveredBy`): the reader keeps its failure,
 * and no warning beside it takes effect on the request (`FileScanner.warn`). A template that does not resolve is graded
 * by the gaps of its substitutions (precision loss: one past `MAX_RESOLVED_VALUES` has none, and is a cause of its own
 * only where nothing else warns).
 */
function independentGap(gaps: Gap[]): boolean {
  return gaps.some(
    (g) =>
      !explainedGap(g) &&
      !(g.kind === 'unresolved' && (g.node.type === 'TemplateLiteral' || coveredBy(g.node, gaps)))
  )
}

/** The one discovery of the column (`order`'s) or the `match` object of a filter call, with what it may be (`operandOf`) */
interface Operand {
  found: Discovery
  values: string[]
  complete: boolean
  gaps: Gap[]
}

/** Why the options of a call are not what the scanner reads: their value is not proven (`optionsEvidence`). */
function optionsReason(what: string, effect: string): string {
  return `the options of ${what} may differ from what is written: ${effect}`
}

/**
 * `any`: the position defaults to `any`, so only a type that is named is read. `absent`: the value is checked against the
 * type (a select string), so the position is read only where the value may be missing.
 */
type TypedPosition = { type: number; arg: number; any?: true; absent?: true }
const MUTATION_OPTIONS: readonly TypedPosition[] = [{ type: 1, arg: 1, any: true }]

/**
 * The type positions of an SDK call that feed the response or the overload the consumer picks, with the argument the
 * request is built from (`checkTypeArguments`). The consumer reads the type, the SDK sends the value, and an explicit type
 * argument fixes the type whatever the value holds (`{}` or a narrower object stands for one that carries more), while a
 * type argument that is left out takes its default once any is named, not the type of the value. `type` is the index
 * of the position among the type arguments, `arg` the index of the value.
 *
 *   method                 position (what the consumer reads from it)                value
 *   select                 O, 1  (HEAD or GET, the count)                            1
 *                          Q, 0  (the columns of the response; only where the        0
 *                                 columns are missing: a string is checked against it)
 *   explain                O, 0  (the body, from the `format`)                       0
 *   delete                 O, 0  (the count)                                         0
 *   insert upsert update   O, 1  (the count; defaults to any: only a named one)      1
 *   rpc                    A, 1  (the overload a key set picks)                      1
 *                          O, 2  (HEAD or GET, the count)                            2
 *   limit range            O, 0  (the embedded node a table option reaches)          1, 2
 *   order or               O, 1  (the embedded node, or the root)                    1
 *   filter                 O, 3  (the embedded node, or the root)                    3
 *   match                  Q, 0  (the keys the consumer reads)                       0
 *
 * Quiet, because the value is checked against the type or the type only widens what it names: the function, the select
 * string or column list, the row of a mutation, the column, operator, value and tree of a filter, `from`, `schema`; and
 * the response a call states itself (`single<T>`, `maybeSingle<T>`, `cast`, `returns`, `overrideTypes`).
 * Precision loss: type arguments with a value always warn, whatever it holds, and a type that names something with no
 * value warns though it may be the conservative one; an empty type (`{}`, `undefined`) with no value is the default.
 */
const TYPED_POSITIONS: ReadonlyMap<string, readonly TypedPosition[]> = new Map([
  [
    'select',
    [
      { type: 1, arg: 1 },
      { type: 0, arg: 0, absent: true },
    ],
  ],
  ['explain', [{ type: 0, arg: 0 }]],
  ['delete', [{ type: 0, arg: 0 }]],
  ['insert', MUTATION_OPTIONS],
  ['upsert', MUTATION_OPTIONS],
  ['update', MUTATION_OPTIONS],
  [
    'rpc',
    [
      { type: 1, arg: 1 },
      { type: 2, arg: 2 },
    ],
  ],
  ['limit', [{ type: 0, arg: 1 }]],
  ['range', [{ type: 0, arg: 2 }]],
  ['order', [{ type: 1, arg: 1 }]],
  ['or', [{ type: 1, arg: 1 }]],
  ['filter', [{ type: 3, arg: 3 }]],
  ['match', [{ type: 0, arg: 0 }]],
])

/** Whether the explicit select type is the star, what a select with no columns sends: left out, `undefined` or `'*'` */
function starType(type: Node | undefined): boolean {
  return (
    !type ||
    type.type === 'TSUndefinedKeyword' ||
    (type.type === 'TSLiteralType' && (type.literal as Node).value === '*')
  )
}

/** Whether a type argument is the default of the position: left out, `{}` or `undefined` */
function emptyType(type: Node | undefined): boolean {
  return (
    !type ||
    type.type === 'TSUndefinedKeyword' ||
    (type.type === 'TSTypeLiteral' && (type.members as Node[]).length === 0)
  )
}

/**
 * The one builder the bare relation builders of several exports are (`db[key]` of a key that names them): the relations
 * they name together, over the schema, the method and the select they share (as `from(a ? 'x' : 'y')` names both).
 * `undefined` for any other chains: a request already made, a function, or builders that differ: the scan follows none.
 */
function joinChains(a: Chain, b: Chain): Chain | undefined {
  if (a.request || b.request || a.root?.type !== 'relation' || b.root?.type !== 'relation') {
    return undefined
  }
  const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y)
  if (!same(a.schemas, b.schemas) || !same(a.select, b.select)) return undefined
  if (a.root.method !== b.root.method || a.root.head !== b.root.head) return undefined
  const names =
    a.root.names && b.root.names
      ? [...new Set([...a.root.names, ...b.root.names])].sort()
      : undefined
  return { ...a, root: { ...a.root, names }, held: a.held ?? b.held }
}

interface NameUse {
  /** The schemas of every use (`scopeOf` of each): `'exposed'` once one of them is any exposed schema */
  schemas: Set<string> | 'exposed'
  kinds: Set<'r' | 'w'>
}

interface Unconnected {
  select: string
  location: SourceLocation
}

/** A call that changes the request of a held builder in place, and why it matters (`Widening`). */
interface Change extends Widening {
  call: Node
}

/**
 * Why a call changes the request of a builder without changing its type; `rpc` and `partial` as in `CoverageEntry`.
 * `uncertain` is the argument whose value the scanner does not see when only some of the key sets it may send give the
 * change (a `match` property that is `undefined` is not sent) and the generator has no function to grade it by: a
 * warning at it, not a finding (`decideWarnings`). `condition` says what the change depends on when that is not the
 * value of a key.
 */
interface Widening {
  reason: string
  rpc?: FunctionTarget[]
  partial?: true
  uncertain?: Node
  condition?: string
}

/** Methods that change what the response is (a header, a mode) and that the builder's type follows only in the result. */
const RESPONSE_MODIFIERS: ReadonlySet<string> = new Set([
  'single',
  'maybeSingle',
  'csv',
  'geojson',
  'explain',
  'stripNulls',
])

/**
 * The headers (lower case) that change what a request answers with, which the builder's type keeps describing as it
 * was: the format (`Accept`), the representation (`Prefer`), the rows (`Range`, `Range-Unit`) and the schema
 * (`Accept-Profile`, `Content-Profile`).
 */
const RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'prefer',
  'range',
  'range-unit',
  'accept-profile',
  'content-profile',
])

/** Accumulates deduplicated requests across files. */
export class Accumulator {
  readonly selects = new Map<string, SelectRequest>()
  readonly operands = new Map<string, OperandRequest>()
  readonly fallbacks = new Map<string, FallbackPair>()
  readonly coverage = new Map<string, CoverageEntry>()
  readonly files: FileScan[] = []
  /**
   * How often each file reads each variable and which it exports, by the identifier that declares it
   * (`FileScanner.reachIn`), by file name
   */
  readonly reads = new Map<string, { reads: Map<Node, number>; exported: Set<Node> }>()
}

function mergeLocations(into: SourceLocation[], from: SourceLocation): void {
  if (!into.some((l) => l.fileName === from.fileName && l.start === from.start)) into.push(from)
}

export function compareLocations(a: SourceLocation, b: SourceLocation): number {
  return a.fileName < b.fileName
    ? -1
    : a.fileName > b.fileName
      ? 1
      : a.start - b.start || a.end - b.end
}

function scopeKey(schemas: SchemaScope): string {
  return schemas === 'exposed' ? '*' : schemas.join(',')
}

function targetKey(t: PlanTarget): string {
  return t.kind === 'f'
    ? JSON.stringify([t.kind, scopeKey(t.schemas), t.function, t.keys, t.maybe ?? [], t.method])
    : JSON.stringify([t.kind, scopeKey(t.schemas), t.relation])
}

export function selectRequestKey(r: SelectRequest): string {
  return JSON.stringify([targetKey(r.target), r.select])
}
export function operandRequestKey(r: OperandRequest): string {
  return JSON.stringify([targetKey(r.target), r.select, r.via, r.operand, r.table ?? null])
}

export class LineIndex {
  private readonly starts: number[] = [0]
  constructor(text: string) {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (c === 10 || c === 0x2028 || c === 0x2029) this.starts.push(i + 1)
      else if (c === 13) {
        if (text.charCodeAt(i + 1) === 10) i++
        this.starts.push(i + 1)
      }
    }
  }
  at(offset: number): { line: number; column: number } {
    let lo = 0
    let hi = this.starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return { line: lo + 1, column: offset - this.starts[lo] + 1 }
  }
}

/**
 * Methods whose call ends the builder: the value is a promise of a result, not something a receiver can still filter,
 * and an explicit `.then()` sends the request now (`PostgrestBuilder.then` reads the URL when it is called).
 */
const RESULT_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally'])
const PROMISE_COMBINATORS: ReadonlySet<string> = new Set(['all', 'allSettled', 'race', 'any'])

/**
 * The filters whose column the consumer narrows the row type on (`eq`, `in`, `is`, `not`): the column, and the operands
 * that make the fact (the value, the operator of `not`), are part of what the type says, so one that may differ from
 * what is written is a warning where the others have no such effect.
 */
const NARROWING_METHODS: ReadonlySet<string> = new Set(['eq', 'in', 'is', 'not'])

/** Wrappers that change nothing about the value they hold: `(x)`, `x!`, `x as T`, `x satisfies T`, `x?.y`. */
const TRANSPARENT: ReadonlySet<string> = new Set([
  'ParenthesizedExpression',
  'ChainExpression',
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
])

/** Where a variable's uses run on their own schedule: a function, a loop (its body runs again), a class field or block. */
const CONTAINERS: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'PropertyDefinition',
  'AccessorProperty',
  'StaticBlock',
])

/** Where a `return` leaves: the function it is in. */
const FUNCTIONS: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

/** The parents of a declaration whose bindings the scanner declares in one scope, at the top of a block. */
const STATEMENT_LEVEL: ReadonlySet<string> = new Set([
  'Program',
  'BlockStatement',
  'SwitchCase',
  'StaticBlock',
  'TSModuleBlock',
])

function memberName(callee: Node): string | undefined {
  if (callee.type !== 'MemberExpression') return undefined
  const p = callee.property as Node
  if (!callee.computed) return p.type === 'Identifier' ? p.name : undefined
  return p.type === 'Literal' && typeof p.value === 'string' ? p.value : undefined
}

/** The name an identifier or a static member goes by (`a`, `x.a`). */
function nameOf(node: Node): string | undefined {
  return node.type === 'Identifier' ? node.name : memberName(node)
}

/**
 * A filter column that belongs to an embed: `channels.id`, `channels.metadata->>tier`, `"x->y".id`. The separators are
 * the ones outside double quotes (PostgREST reads a quoted name up to its closing quote, `\` escaping the next
 * character): the dots of a JSON path do not count, nor does `.` or `->` inside a name (`"s109_ref.id"` is a column).
 * An unterminated quote is a malformed filter that PostgREST refuses, so it names no embed here.
 */
function onEmbed(column: string): boolean {
  let quoted = false
  for (let i = 0; i < column.length; i++) {
    const c = column[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '.') return true
    else if (c === '-' && column[i + 1] === '>') return false
  }
  return false
}

/** The parents through which an identifier exports a variable: `export { a }`, `export default a`, `export = a` */
const EXPORTING: ReadonlySet<string> = new Set([
  'ExportSpecifier',
  'ExportDefaultDeclaration',
  'TSExportAssignment',
])

/**
 * Whether an identifier reads the variable it names: not a property or binding name, a label, an import or a type.
 */
function isReference(node: Node, parent: Node | undefined): boolean {
  switch (parent?.type) {
    case 'MemberExpression':
      return parent.property !== node || parent.computed
    case 'Property':
      return parent.computed || parent.key !== node || parent.value === node
    case 'PropertyDefinition':
    case 'MethodDefinition':
      return parent.key !== node || parent.computed
    case 'VariableDeclarator':
      return parent.id !== node
    case 'ExportSpecifier':
      return parent.exported !== node || parent.local === node
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return false
    default:
      // `export = q` is a runtime export: the other `TS*` parents are types
      return (
        !parent?.type.startsWith('TS') ||
        TRANSPARENT.has(parent.type) ||
        parent.type === 'TSExportAssignment'
      )
  }
}

/**
 * `Readable.from(x)`, `client.storage.from(x)`, `Temporal.Instant.from(x)`: a receiver that is never a PostgREST client
 * (`NOT_A_CLIENT`, `NOT_A_CLIENT_NAMESPACED`).
 */
function isForeignReceiver(receiver: Node): boolean {
  if (receiver.type === 'Identifier') return NOT_A_CLIENT.has(receiver.name)
  const name = receiver.type === 'MemberExpression' ? memberName(receiver) : undefined
  if (name === undefined) return false
  const owner = NOT_A_CLIENT_NAMESPACED.get(name)
  return (
    NOT_A_CLIENT.has(name) ||
    (owner !== undefined && nameOf(unwrapReceiver(receiver.object as Node)) === owner)
  )
}

/**
 * Whether the call that created a request is written out in the expression (`supabase.rpc('f').eq(...)`,
 * `users.select('a').single()`) rather than held in a variable: no other use holds that request yet, so what the
 * expression does to it cannot reach one (a statement that drops it sends nothing).
 */
function createdIn(expression: Node, request: Node): boolean {
  let node = unwrapReceiver(expression)
  while (node.type === 'CallExpression') {
    if (node === request) return true
    const callee = unwrapReceiver(node.callee as Node)
    if (callee.type !== 'MemberExpression') return false
    node = unwrapReceiver(callee.object as Node)
  }
  return false
}

/**
 * Whether a call or member `node` is on the short-circuited side of an optional chain: the `?.` is its own or one of
 * the links below it, up to the chain's end (a parenthesis ends it).
 */
function inOptionalChain(node: Node): boolean {
  for (let n: Node | undefined = node; n; ) {
    if (n.optional) return true
    n =
      n.type === 'CallExpression'
        ? n.callee
        : n.type === 'MemberExpression' || n.type === 'TSNonNullExpression'
          ? (n.object ?? n.expression)
          : undefined
  }
  return false
}

/**
 * Whether `child` of `parent` runs only on some of the paths through `parent`: an alternative of `? :` or `if`, the
 * right of `&&`, `||`, `??` (and their assignments), a `case`, a `catch` or `finally`, the protected block of a `try`
 * (an earlier throw skips what follows it, so a use in its `catch` or `finally` or after it may not see it), an argument
 * of a call or a computed key in an optional chain after its `?.` (`f?.(x)`, `a?.b.c(x)`, `a?.[k]`, `a?.b[k]`: it runs
 * only when the chain does), a default value (`{ a = x }`,
 * `(p = x) => …`), and anything in a function or a loop (the body runs any number of times, the rest of a loop header
 * counted with it).
 */
function isBranch(parent: Node, child: Node): boolean {
  switch (parent.type) {
    case 'ConditionalExpression':
    case 'IfStatement':
      return child !== parent.test
    case 'LogicalExpression':
      return child === parent.right
    case 'AssignmentExpression':
      return child === parent.right && ['&&=', '||=', '??='].includes(parent.operator)
    case 'AssignmentPattern':
      return child === parent.right
    case 'CallExpression':
      return child !== parent.callee && inOptionalChain(parent)
    case 'MemberExpression':
      return child === parent.property && parent.computed && inOptionalChain(parent)
    case 'SwitchStatement':
      return child !== parent.discriminant
    case 'TryStatement':
      return child === parent.block || child === parent.handler || child === parent.finalizer
    default:
      return CONTAINERS.has(parent.type)
  }
}

/**
 * What the options of an rpc call or of a select say: the methods an rpc call can send, over every value its `get` /
 * `head` can take (head wins over get), and whether the options may differ from what is written (`unstable`): an options
 * object that may differ from what is written (`argumentKeys`), or a `head` or `count` that is not a literal (`head`
 * changes the method, `count` the response). A flag counts only where the object and the flag are proven (`classify`),
 * and TypeScript widens a flag that a `const` object holds, or a member of one, to `boolean`, so the strict consumer
 * asks for both methods when the options are read through a `const` (or a member) that is not `as const`, or when the
 * flag is read through a member that is not. `head` and `get` are the proof of the method the request is sent with,
 * apart from those alternatives: a `head: true` that is written as a literal is sent as HEAD, and a `get: true` that is
 * written as a literal with no `head` that can override it is sent as GET, whatever the types widen them to.
 * `unseenGet` is a `get` that is written `true` where that proof is withheld: both methods stay planned, and where a
 * later HEAD makes it matter the grading of a discarded change warns (`discardedWidening`).
 */
function optionsEvidence(
  options: Node | undefined,
  scope: Scope,
  access: Access
): { methods: RpcMethod[]; unstable: boolean; head: boolean; get: boolean; unseenGet: boolean } {
  if (!options || provenUndefined(options, scope, access)) {
    return { methods: ['POST'], unstable: false, head: false, get: false, unseenGet: false }
  }
  // the one discovery of the options, for their grade and their keys alike (conf69 F13)
  const found = discover(options, scope)
  const object = classify(options, scope, access, found)
  const widenedObject = object.via !== 'inline' && !object.asConst
  // what a flag is proven to hold, `'absent'` when the object proves it is not written; `widened` when TypeScript widens
  // it to `boolean` (only the types of the strict consumer see that, not the request)
  const proven = (name: string): { value: boolean; widened: boolean } | 'absent' | undefined => {
    const p = provenProperty(options, scope, name)
    if (object.kind !== 'literal' || p === 'unknown') return undefined
    if (p === 'absent' || provenUndefined(p.value, p.scope, access)) return 'absent'
    const value = classify(p.value, p.scope, access)
    if (
      value.kind !== 'literal' ||
      value.node.type !== 'Literal' ||
      typeof value.node.value !== 'boolean'
    ) {
      return undefined
    }
    // a flag written `true as const` is not widened, whatever object holds it
    const widened = !value.asConst && (widenedObject || value.via === 'member')
    return { value: value.node.value, widened }
  }
  const flag = (name: string): boolean[] => {
    const f = proven(name)
    if (f === 'absent') return [false]
    return !f || f.widened ? [true, false] : [f.value]
  }
  const written = (name: string): boolean => {
    const p = provenProperty(options, scope, name)
    if (p === 'absent') return true
    if (p === 'unknown') return false
    const { kind, node, scope: s } = classify(p.value, p.scope, access)
    return kind === 'literal' && isPrimitive(node, s)
  }
  const methods = new Set<RpcMethod>()
  for (const head of flag('head')) {
    for (const get of flag('get')) methods.add(head ? 'HEAD' : get ? 'GET' : 'POST')
  }
  const head = proven('head')
  const get = proven('get')
  // the `get` the options are written with where the proof is withheld (the object, or the object the flag is read from,
  // has a method, or the `const` that holds the flag is annotated, destructured or a `let`): its candidate, which
  // resolves as `true`, is not lost with it. Precision loss: an annotated `const read: boolean = true` is the candidate
  // `true` too, and so is a destructured or `let` name written `true`: each warns
  // any alternative it was written as (`discover`: each element of a loop, each export a key names, what a spread writes)
  const candidateGet = discover(propertyRead(options, 'get'), scope).alternatives.some(
    ({ node }) => node.type === 'Literal' && node.value === true
  )
  return {
    methods: [...methods].sort(),
    unstable:
      argumentKeys(options, scope, access, found).unstable !== undefined ||
      !written('head') ||
      !written('count'),
    // the request is sent HEAD when a literal `head: true` is written, as it is for the SDK whatever the types widen:
    // the planned methods keep the alternatives the strict consumer asks for, this says which one is sent
    head: typeof head === 'object' && head.value,
    // and a literal `get: true` that no `head` can override is sent GET, the other planned methods are not
    get:
      typeof get === 'object' &&
      get.value &&
      (head === 'absent' || (typeof head === 'object' && !head.value)),
    unseenGet: get === undefined && candidateGet,
  }
}

/**
 * Whether a select may name an embed: it has a `(` (an embed, but an aggregate or a cast too) or it does not resolve
 * (`undefined`). A column that is not a constant can reach an embedded relation only through such a select; `*` holds
 * none (on an rpc or a mutation builder it is the select that `.select(q)` has yet to set).
 */
function mayEmbed(select: string[] | undefined): boolean {
  return select === undefined || select.some((q) => q.includes('('))
}

/**
 * The first spread among the arguments of a call up to `position`. It stands for any number of values, so the argument
 * written at `position` need not be the one the call reads there, and a slot that is not written after it is no proof
 * that the call has none. Precision loss: a spread of a tuple the scanner could read warns like any other.
 */
function spreadUpTo(args: Node[], position: number): Node | undefined {
  return args.slice(0, position + 1).find((a) => a.type === 'SpreadElement')
}

type RefTable =
  | { none: true }
  | { unknown: true }
  | { unresolved: true }
  | { tables: string[]; root: boolean; partial: boolean; held: boolean }

/** The options of a call with a `referencedTable` option, read once (`FileScanner.refOf`) */
interface RefRead {
  ref: RefTable
  options?: Node
  /** A spread at or before the options: they are not where they are written */
  spread?: Node
  /** The discovery of the options, which the table and the stability of the object are read off */
  found?: Discovery
}

/**
 * The `referencedTable` (or deprecated `foreignTable`) option of a call, read out of every object the options may be
 * (`discoverMember`): the SDK reads `referencedTable`, and `foreignTable` where that is `undefined`, so each object that
 * leaves the first unset is read for the second. Every table discovery finds is a candidate (`partial`: the walk is
 * incomplete, so another may be named), kept beside the root where an object names none or may name any (`unknown`),
 * or where one leaves it unset beside a table that does not resolve (conf67 F12). `held` where something else holds a
 * table it reads (`classify`). A caller that holds the discovery of the options passes it (`bags`).
 */
function refTableOf(
  options: Node | undefined,
  scope: Scope,
  access: Access,
  given?: Discovery
): RefTable {
  if (!options || provenUndefined(options, scope, access)) return { none: true }
  const bags = given ?? discover(options, scope)
  const tables = new Set<string>()
  // an object discovery lost a value of may name any table
  let unknown = bags.lost
  let root = false
  let partial = !bags.complete
  let unresolved = false
  let held = false
  /**
   * Reads `name` out of one object, the tables it names collected: whether it may be `undefined` there, `'held'` where
   * only evidence that something else holds may make it so (its fallback is read, and the root where that is absent:
   * conf71 F5), or `'unresolved'` where only a value that does not resolve, or lost evidence, may (its fallback is read,
   * the root is not planned)
   */
  const unset = (bag: Alternative, name: string): boolean | 'unresolved' | 'held' => {
    // the candidates: what is written, whatever the object has become (`tableStable` asks whether it is proven)
    const read = propertyRead(options, name)
    const found = discoverMember(bag, name, read, bags.budget)
    const changed = classify(read, scope, access, found).kind === 'changed'
    if (changed) held = true
    const state = { complete: found.complete }
    // an object discovery does not read into, or one it lost a value of, may name any table
    if (found.lost) unknown = true
    let none: boolean | 'unresolved' | 'held' = false
    for (const alt of found.alternatives) {
      if (alt.absent || isUndefinedLiteral(alt.node, alt.scope)) none = true
      else if (alt.node === read) unknown = true
      else {
        const strings = alternativeStrings(alt, new Set(), state, found.budget)
        // a table that does not resolve may be `undefined`: the fallback is read beside it (conf67 F12)
        if (!strings) {
          unresolved = true
          if (!none) none = 'unresolved'
        }
        // the runtime prefixes only a truthy table: '' sends the filter unprefixed, to the root, as an absent one does
        for (const t of strings ?? []) {
          if (t === '') root = true
          else tables.add(t)
        }
      }
    }
    if (!state.complete) partial = true
    // what is held or lost may be `undefined` by the time the request is sent: the fallback is read beside the tables
    // found (conf69 F5), and the root where a held table falls back to none or to a held fallback (conf71 F5, r73).
    // Precision loss: lost evidence plans the root as unknown options do
    if (none === true) return true
    if (changed) return 'held'
    return none === 'unresolved' || found.lost ? 'unresolved' : false
  }
  for (const bag of bags.alternatives) {
    if (bag.absent || isUndefinedLiteral(bag.node, bag.scope)) root = true
    else {
      const ref = unset(bag, 'referencedTable')
      // the fallback is read wherever the primary may be `undefined`; the SDK sends the root where that may be `undefined`
      // too, which a held fallback may be (r73: the mirror of a held primary)
      const fallback = ref ? unset(bag, 'foreignTable') : false
      if ((fallback === true || fallback === 'held') && (ref === true || ref === 'held'))
        root = true
    }
  }
  if (tables.size > MAX_RESOLVED_VALUES) return { unresolved: true }
  if (tables.size === 0) {
    if (unknown) return { unknown: true }
    // a table that does not resolve beside an object that names none: the root is planned, the table is not seen
    if (unresolved && root) return { tables: [], root: true, partial: true, held }
    return unresolved ? { unresolved: true } : { none: true }
  }
  // options that may name any table keep the column on the root, as unknown ones do, beside the tables they may name
  return {
    tables: [...tables],
    root: root || unknown,
    partial: partial || unknown || unresolved,
    held,
  }
}

/** The column of one condition of an `or([...])` tree (`treeColumns`). */
interface TreeColumn {
  /**
   * Where the condition writes it: the value of its last `column` property, or where the value it reads is written
   * (a spread supplies it, conf67 F15), or the condition
   */
  node: Node
  scope: Scope
  /** The column's discovery, read out of the containers of the tree: what holds them is kept (`classify`) */
  found: Discovery
  values: string[]
  /** The column and every container it is read out of are all their values, none lost */
  complete: boolean
}

/**
 * Where a condition object writes its column (`TreeColumn.node`): a location, read off the syntax. `undefined` where a
 * spread after the last `column` property, or in place of one, may supply it.
 */
function columnAt(condition: Node): Node | undefined {
  const properties = condition.properties as Node[]
  for (let i = properties.length - 1; i >= 0; i--) {
    const p = properties[i]!
    if (p.type === 'SpreadElement') return undefined
    if (p.type === 'Property' && writtenKey(p) === 'column') return p.value as Node
  }
  return undefined
}

/**
 * The column of every condition in an `or([...])` tree, over every value each part may be: the tree's discovery, and
 * every element of an array of conditions, `{ and: [...] }` / `{ or: [...] }` group and `{ not: ... }` object read out
 * of the alternative it is in (`discoverMember`; an element written in place whatever index a spread before it shifts it
 * to, `discoverElement`, conf67 F13), so that a column keeps what holds the containers it is read out of and their
 * uncertainty (`complete`). Every column a condition may name is a candidate. A column with no candidate that something
 * else holds is kept, with none (it warns). `lost` where a value written into the tree is dropped before any column of
 * it is located, `held` where something else holds a tree none is located in (conf67 F14), each kept for every part
 * of it that locates none whatever a sibling locates (`cause`, conf69 F7): the use of the tree warns. The conditions a
 * spread of the tree writes are read where discovery finds them. Precision loss: a column with no candidate otherwise,
 * and a part discovery does not see (a call, a parameter, a spread of one) are skipped, as an `or(filters)` is no tree.
 */
function treeColumns(
  tree: Node,
  scope: Scope,
  access: Access
): {
  columns: TreeColumn[]
  lost: boolean
  held: boolean
  /** The first part held or lost evidence of which locates no column: where the tree warns (conf69 F7) */
  cause?: { node: Node; scope: Scope }
} {
  const top = discover(tree, scope)
  const columns: TreeColumn[] = []
  const seen = new Set<Node>()
  let lost = false
  let held = false
  let cause: { node: Node; scope: Scope } | undefined
  // the columns located in the parts of one container `read`, which is whole when it and those it is read out of are;
  // one that locates none keeps its own held or lost evidence, whatever a sibling locates (conf69 F7)
  const visit = (
    parts: Discovery,
    outer: boolean,
    read: Node,
    at: Scope,
    probe = false
  ): number => {
    const whole = outer && parts.complete && !parts.lost
    let located = 0
    // whether something else holds what this one alternative reads (`classify` of it alone)
    const holds = (alt: Alternative): boolean =>
      classify(read, at, access, { ...parts, alternatives: [alt], provenance: [] }).kind ===
      'changed'
    for (const alt of parts.alternatives) {
      const n = alt.node
      // the element or member of a held container that nothing written holds reads `undefined`, which what holds the
      // container may replace by a condition: it warns where it is read (r73). A group key the object does not write
      // (`probe`) is no such read. Precision loss: no column is located
      if (alt.absent) {
        if (!(probe && n === read) && holds(alt)) {
          held = true
          cause ??= { node: read, scope: at }
        }
        continue
      }
      // an array that holds itself has no end
      if (seen.has(n)) continue
      seen.add(n)
      const before = located
      if (n.type === 'ArrayExpression') {
        for (const e of n.elements as (Node | null)[]) {
          if (!e) continue
          // the conditions a spread writes are read where discovery finds them written (conf69 F7), with what holds the
          // array it is spread into (conf71 F7); a spread of a part discovery does not see is skipped, as before
          const part = e.type === 'SpreadElement' ? (e.argument as Node) : e
          located += visit(discoverElement(alt, part, top.budget), whole, part, alt.scope)
        }
      } else if (n.type === 'ObjectExpression') {
        for (const key of ['and', 'or', 'not']) {
          const member = propertyRead(n, key)
          located += visit(
            discoverMember(alt, key, member, top.budget),
            whole,
            member,
            alt.scope,
            true
          )
        }
        const found = discoverMember(alt, 'column', propertyRead(n, 'column'), top.budget)
        // a substitution's loss is the column's (`StringsState.lost`)
        const state: StringsState = {
          complete: whole && found.complete && !found.lost,
          lost: found.lost,
        }
        const parts: string[][] = []
        for (const a of found.alternatives) {
          // the absence a spread found to write the column leaves is no column the strings miss (conf69 F2)
          if (a.unproven) continue
          const strings = a.absent ? undefined : alternativeStrings(a, new Set(), state, top.budget)
          if (strings) parts.push(strings)
          else state.complete = false
        }
        const values = union(parts) ?? []
        const held =
          classify(propertyRead(n, 'column'), alt.scope, access, found).kind === 'changed'
        const written = columnAt(n)
        if (values.length === 0 && !held) {
          // a column whose value is lost warns where it is written (conf69 F7, F12), not at the tree
          if (state.lost) {
            lost = true
            cause ??= { node: written ?? n, scope: alt.scope }
          }
          continue
        }
        const at = written
          ? { node: written, scope: alt.scope }
          : (found.alternatives.find((a) => !a.absent) ?? { node: n, scope: alt.scope })
        columns.push({ node: at.node, scope: at.scope, found, values, complete: state.complete })
        located++
      }
      // an alternative that locates no column keeps its own held evidence, whatever another one locates (conf71 F7)
      if (located === before && holds(alt)) {
        held = true
        cause ??= { node: read, scope: at }
      }
    }
    if (located === 0) {
      const changed =
        parts.alternatives.some((a) => !a.absent) &&
        classify(read, at, access, parts).kind === 'changed'
      if (changed) held = true
      if (parts.lost) lost = true
      if (changed || parts.lost) cause ??= { node: read, scope: at }
    }
    return located
  }
  visit(top, true, tree, scope)
  return { columns, lost, held, ...(cause ? { cause } : {}) }
}

// ---------------------------------------------------------------- per-file scan
export class FileScanner {
  private readonly lines: LineIndex
  private readonly memo = new WeakMap<Node, Chain | 'pending'>()
  /** Whether the alias `chainOf` follows is consumed as a request (`consumesBuilder` of its initializer, conf71 F6) */
  private consumedAlias = false
  /** The one discovery of each select argument, which `apply`, `unprovenSelect` and `recordSelect` project */
  private readonly selections = new WeakMap<Node, Selection>()
  /** Initializers being followed through identifiers: an alias cycle (`const a = b; const b = a`) is not a builder */
  private readonly aliasing = new Set<Node>()
  private readonly relations = new Map<string, NameUse>()
  private readonly functions = new Map<string, NameUse>()
  private readonly unconnected: Unconnected[] = []
  private readonly parents = new WeakMap<Node, Node>()
  /** The calls of the discarded chains (`checkDiscarded`): reported there, so not read again as changes of a builder */
  private readonly discarded = new Set<Node>()
  /**
   * What changed a request held in a traced `const` in place, where the result of the call did not replace it, by the
   * call that created the request (`Chain.request`), whichever variable the call went through (`noteChange`)
   */
  private readonly changes = new Map<Node, Change[]>()
  /** The uses of a traced request that `checkPending` reads once the whole file has been walked (`checkUse`) */
  private readonly holds: { use: Node; scope: Scope; request: Node }[] = []
  /**
   * Where each request was first given an `escaped-builder` warning for a use the scanner does not follow (`warn`), as
   * the effect position of that use (`effectOf`): what it finds out about the request from there on is no finding
   * (`traced`)
   */
  private readonly warned = new WarnedRequests<Node>()
  /**
   * What the walk collects and `scan` grades once it is over, when every warning is known and a finding is compared with
   * them by effect position: the changes a dropped chain makes (`checkDiscards`), the uses of a variable (`checkUses`),
   * the evidence that warns only where a select embeds (`decideWarnings`), the defaults of a destructuring
   * (`decideWarnings`) and the selects and operands that do not resolve (`reportUnresolved`)
   */
  private readonly discards: { call: Node; request: Node | undefined; widening: Widening }[] = []
  private readonly uses: { node: Node; scope: Scope }[] = []
  private readonly evidence: { node: Node; request: Node; reason: string }[] = []
  private readonly destructurings: { pattern: Node; init: Node; scope: Scope }[] = []
  private readonly unresolved: {
    kind: 'unresolved-select' | 'unresolved-operand'
    request: Node | undefined
    location: SourceLocation
    at: number
    reason: string
  }[] = []
  /** The calls whose change of a request only some key sets give (`Widening.uncertain`): `decideWarnings` warns at them */
  private readonly uncertain: { call: Node; request: Node | undefined; widening: Widening }[] = []
  /** The requests with a select that may name an embed (`mayEmbed`), every select they have counted: `apply` fills it */
  private readonly embedding = new Set<Node>()

  constructor(
    private readonly acc: Accumulator,
    private readonly graph: ModuleGraph,
    private readonly fileName: string,
    private readonly options: ScanOptions,
    /** The files of this scan: each one walks what it holds, so the modules the graph loads besides are not */
    private readonly walked: ReadonlySet<string>
  ) {
    this.lines = new LineIndex(graph.module(fileName)!.sourceText)
  }

  scan(): void {
    const module = this.graph.module(this.fileName)!
    const scope = this.graph.moduleScope(this.fileName)
    for (const statement of module.program.body as Node[]) {
      this.parents.set(statement, module.program)
      this.walk(statement, scope)
    }
    // grading, in this order: the warnings first (they decide what is a finding), then the findings against them
    this.decideWarnings()
    this.checkUses()
    this.checkDiscards()
    this.checkPending()
    this.reportUnresolved()
    const truncated = this.finishFallbacks()
    this.acc.files.push({
      fileName: this.fileName,
      parseErrors: module.parseErrors,
      fallbackTruncated: truncated,
    })
  }

  // -------------------------------------------------------------- walking
  private walk(node: Node, parent: Scope): void {
    const scope = enterScope(node, parent)
    if (node.type === 'CallExpression') this.handleCall(node, scope)
    this.checkUse(node, scope)
    this.noteChange(node, scope)
    this.noteDestructuring(node, scope)
    const keys = visitorKeys[node.type]
    if (!keys) return
    for (const key of keys) {
      const child = node[key] as unknown
      if (Array.isArray(child)) {
        for (const c of child) {
          if (isNode(c)) {
            this.parents.set(c, node)
            this.walk(c, childScope(node, key, scope, parent))
          }
        }
      } else if (isNode(child)) {
        this.parents.set(child, node)
        this.walk(child, childScope(node, key, scope, parent))
      }
    }
  }

  /**
   * A pattern with a default value that is given a value (`const [a = x] = init`, `[a = x] = init`): `init` is evaluated
   * before the pattern's defaults, whichever is written first. Graded in `decideWarnings`, once the parents are known.
   */
  private noteDestructuring(node: Node, scope: Scope): void {
    const [pattern, init] =
      node.type === 'VariableDeclarator'
        ? [node.id as Node, node.init as Node | null]
        : node.type === 'AssignmentExpression' && node.operator === '='
          ? [node.left as Node, node.right as Node]
          : []
    if (!pattern || !init || this.defaultsOf(pattern).length === 0) return
    this.destructurings.push({ pattern, init, scope })
  }

  // -------------------------------------------------------------- locations
  private locate(start: number, end: number): SourceLocation {
    return { fileName: this.fileName, start, end, ...this.lines.at(start) }
  }
  private locateNode(node: Node): SourceLocation {
    return this.locate(node.start, node.end)
  }
  /** `.method(…)`: from the method name to the closing parenthesis */
  private locateCall(call: Node): SourceLocation {
    const callee = unwrapReceiver(call.callee as Node)
    return this.locate((callee.property as Node)?.start ?? call.start, call.end)
  }

  /**
   * `request` and `at` (the effect position of the finding, `effectOf`) say which request a finding is about and when it
   * takes effect on it, which the generator needs to put a warning it decides after the scanner's own
   * (`CoverageEntry.request`, `WarnedRequests`).
   */
  private addCoverage(
    kind: CoverageKind,
    location: SourceLocation,
    reason: string,
    extra: { rpc?: FunctionTarget[]; partial?: true; request?: Node; at?: number } = {}
  ): void {
    const { rpc, partial, request, at } = extra
    this.acc.coverage.set(`${kind}|${location.fileName}|${location.start}`, {
      kind,
      location,
      reason,
      ...(rpc ? { rpc } : {}),
      ...(partial ? { partial } : {}),
      ...(request && at !== undefined
        ? { request: { id: `${this.fileName}:${request.start}`, at } }
        : {}),
    })
  }

  /** A call on a builder whose `what` does not resolve: `node` is the expression that does not. */
  private unresolvedUse(what: 'relation' | 'function' | 'schema', node: Node, scope: Scope): void {
    this.addCoverage(`unresolved-${what}`, this.locateNode(node), explainUnresolved(node, scope))
  }

  private scopeOf(schemas: Chain['schemas']): SchemaScope {
    if (Array.isArray(schemas)) return [...new Set(schemas)].sort()
    const { defaultSchema, exposedSchemas } = this.options
    if (schemas === undefined && defaultSchema !== undefined) return [defaultSchema]
    return exposedSchemas ? [...new Set(exposedSchemas)].sort() : 'exposed'
  }

  // -------------------------------------------------------------- chain evaluation
  private chainOf(expr: Node, scope: Scope): Chain {
    const e = unwrapReceiver(expr)
    if (e.type === 'Identifier') {
      // a const alias consumed as a request consumes what it is initialized with (conf71 F6)
      const consumed = this.consumedAlias
      this.consumedAlias = this.consumesBuilder(expr)
      try {
        return this.chainOfBinding(scope.resolve(e.name))
      } finally {
        this.consumedAlias = consumed
      }
    }
    if (e.type === 'MemberExpression') {
      const member = this.namespaceMember(e, scope)
      if (!member) return EMPTY
      const chains = member.bindings.map((b) => this.chainOfBinding(b))
      const rooted = chains.filter((c) => c.root)
      // a key that names several exports follows the builders of them that are one (`joinChains`), a single export as it is
      const chain =
        chains.length === 1
          ? chains[0]
          : rooted
              .slice(1)
              .reduce<Chain | undefined>((j, next) => j && joinChains(j, next), rooted[0])
      // exports that are no builder hold no request, unless the key lost a name it was written (`lost`) or something else
      // holds it (`held`): that one may be a builder
      if (
        !member.unproven ||
        (rooted.length === 0 && chains.length > 0 && !member.lost && !member.held)
      )
        return chain ?? EMPTY
      // builders that are not one are followed by none, and the key warns for them as it does for a key that is not proven
      const held = this.holdsKey(
        member.unproven,
        scope,
        chain?.held ?? rooted.find((c) => c.held !== undefined)?.held
      )
      if (chain) return { ...chain, held }
      // The key of a module no walk covers (`'foreign'`) warns nowhere, so the use does, as for the request of such a
      // module: the choice is one request the scan does not read (a relation that does not resolve, the member as its
      // request), whichever builders it holds. A key that warns elsewhere (`holdsKey`) leaves the chain unfollowed
      return held === 'foreign'
        ? {
            schemas: undefined,
            root: { type: 'relation', names: undefined, method: 'GET' },
            select: ['*'],
            request: e,
          }
        : EMPTY
    }
    if (e.type !== 'CallExpression') return EMPTY
    const cached = this.memo.get(e)
    if (cached === 'pending') return EMPTY
    if (cached) return cached
    this.memo.set(e, 'pending')
    const callee = unwrapReceiver(e.callee as Node)
    const name = memberName(callee)
    const chain = name ? this.apply(name, e, callee, scope) : EMPTY
    this.memo.set(e, chain)
    return chain
  }

  /**
   * Whether a variable is declared in a module that no walk covers (`'foreign'`, `Chain.held`): nothing warns there, so
   * what it holds is read, and warned, at its use here.
   */
  private isUnwalked(b: Binding): boolean {
    const file = b.scope.file
    return file !== undefined && file !== this.fileName && !this.walked.has(file)
  }

  /**
   * The chain a variable holds: the builder it was initialized with, when the scanner follows it. An annotated one is not
   * followed (the walk of its own file warns where the annotation hides the builder), except in a module no walk covers: the
   * annotation keeps the evidence there as it does not for the unannotated alias, which warns at each use here
   * (`checkUse`). Precision loss: an annotated alias of a builder in such a module warns at its uses, as the plain one does.
   */
  private chainOfBinding(b: Binding | undefined): Chain {
    if (!b?.init || (b.annotated && !this.isUnwalked(b)) || this.aliasing.has(b.init)) return EMPTY
    this.aliasing.add(b.init)
    try {
      return this.chainOf(b.init, b.scope)
    } finally {
      this.aliasing.delete(b.init)
    }
  }

  /**
   * The exports a member of a namespace import names (`db.base` of `import * as db from './base'`), resolved through the
   * module graph as a named import is: a `const` with an initializer the scanner follows. The name of an export is what
   * the member says, written inline or through a key that resolves to strings, proven or not (`discoverStrings`, the candidate
   * discovery reads for a value too, a `let`, a destructured name or a finite annotated `const` among them): withholding
   * the proof of a key (a typed `const`, a parameter of a literal type, a constant of another module) never loses an
   * export it names, and a key that names several keeps each that is one.
   * `unproven` is that key when it is not proven (`provenString`): the use warns at it (`holdsKey`), apart from the proof
   * of the builder the export is. Precision loss: exports that are builders of different requests, or of different
   * schemas or methods, are followed as none (`joinChains`: the key warns), and a namespace member is not traced as a
   * variable of its own (`readsIn`, `noteChange`): the request of another file warns at each use here (`isCaptured`),
   * where an imported name is also compared with the changes made to it in this file.
   */
  private namespaceMember(
    member: Node,
    scope: Scope
  ): { bindings: Binding[]; unproven?: Node; lost?: true; held?: true } | undefined {
    const property = member.property as Node
    const written = staticKey(member)
    const object = unwrapReceiver(member.object as Node)
    if (object.type !== 'Identifier') return undefined
    const namespace = scope.resolve(object.name)?.namespace
    if (namespace === undefined) return undefined
    // the one discovery of a computed key: its names, its proof and what holds it are read off it (conf67 F11)
    const discovery =
      written === undefined && member.computed ? discover(property, scope) : undefined
    const found =
      written !== undefined
        ? { values: [written], lost: false }
        : discovery
          ? stringsOf(discovery)
          : { values: [], lost: false }
    const bindings = found.values
      .map((key) => scope.host?.exportOf(namespace, key))
      .filter((b): b is Binding => !!b?.init && (!b.annotated || this.isUnwalked(b)))
    const unproven =
      written === undefined && provenString(property, scope, this.access, discovery) === undefined
    // a key that something else holds may name another export by the time the use runs. Precision loss: only where the
    // member is consumed as a request (awaited, or the receiver of a builder or result method) is that export taken to
    // be a builder; read as a value, the value warns of itself
    const held =
      discovery !== undefined &&
      this.consumesBuilder(member) &&
      classify(property, scope, this.access, discovery).kind === 'changed'
    // a key the program writes a name into that discovery drops (`lost`), or one that something else holds, may name a
    // builder: it warns, never silently
    if (bindings.length === 0) {
      return unproven && (found.lost || held)
        ? {
            bindings,
            unproven: property,
            ...(found.lost ? { lost: true as const } : {}),
            ...(held ? { held: true as const } : {}),
          }
        : undefined
    }
    return {
      bindings,
      ...(unproven ? { unproven: property } : {}),
      ...(unproven && found.lost ? { lost: true as const } : {}),
      ...(unproven && held ? { held: true as const } : {}),
    }
  }

  /**
   * Where a namespace member is read through a key that is not proven or names several exports (`namespaceMember`): a
   * warning at the key, and the position the request the chain creates warns from, as for a held name (`holdsName`). The
   * chain keeps the evidence it has of its own (`before`: what the builder the export is holds), which warns apart from
   * the key. A key of another module warns there when that module is walked, and at the use that creates the request
   * when it is not. Precision loss: where the exports are no one builder (`joinChains`) none is followed, and the use of
   * a key of a module that is not walked warns for the choice (`chainOf`).
   */
  private holdsKey(key: Node, scope: Scope, before: Chain['held']): Chain['held'] {
    const file = scope.file
    if (file !== this.fileName) {
      return file === undefined
        ? before
        : (before ?? (this.walked.has(file) ? 'walked' : 'foreign'))
    }
    this.warn(
      key,
      undefined,
      'the key of the namespace member is a constant the scanner does not prove (a typed or imported one) or names several exports: the exports it names are planned as written, whether the key holds one is not seen'
    )
    return before ?? key.start
  }

  /**
   * A call that names type arguments, read once for every method (`TYPED_POSITIONS`): it warns at the value of a position
   * the types fix (`select<'a'>('a', { head: true })`, `limit<{}>(0, { referencedTable: 'channels' })`, `rpc<'f'>('f', { p: 1 })`),
   * and where no value is passed, at the type that names something (`explain<{ format: 'json' }>()`), since the SDK sends
   * what the call passes where the consumer reads the response from the types. One warning per call; the candidates the
   * value supplies are planned as before (`warn`).
   */
  private checkTypeArguments(call: Node, name: string, args: Node[], scope: Scope): void {
    const positions = TYPED_POSITIONS.get(name)
    if (!positions) return
    const after = this.chainOf(call, scope)
    if (!after.request || !after.root?.names) return
    const types = call.typeArguments.params as Node[]
    for (const { type, arg, any, absent } of positions) {
      if (any && types.length <= type) continue
      const spread = spreadUpTo(args, arg)
      const value = spread ?? args[arg]
      const given = value !== undefined && !provenUndefined(value, scope, this.access)
      // the select type of a call with no columns (`select<'a:b'>()`) decides the response while the SDK sends the star:
      // with columns the string is checked against it, a spread may be empty. Precision loss: a spread warns whatever it holds
      if (absent && (starType(types[type]) || (given && !spread))) continue
      const node = given ? value : !absent && emptyType(types[type]) ? undefined : types[type]
      if (node) {
        this.warn(
          node,
          after.request,
          `the explicit type arguments of \`${name}\` fix a type the consumer reads the response from, whatever the call passes: the request is sent with what it passes, so the two may differ`
        )
        return
      }
    }
  }

  private apply(name: string, call: Node, callee: Node, scope: Scope): Chain {
    const receiver = unwrapReceiver(callee.object as Node)
    const args = call.arguments as Node[]
    if (name === 'from' && isForeignReceiver(receiver)) return EMPTY
    // a promise of the result, not the builder: a later change of the request is not a change of it (its receiver is
    // still read where it is used, for what was changed before)
    if (RESULT_METHODS.has(name)) return EMPTY
    const recv = this.chainOf(receiver, scope)
    switch (name) {
      case 'schema': {
        if (!args[0]) return { ...recv, schemas: undefined }
        // every candidate is planned, as for `from`; one that may be another warns (`holdsName`)
        const discovery = discover(args[0], scope)
        const found = stringsOf(discovery)
        // a name that may be another may be any exposed schema: those are planned beside the ones found, for a name read
        // out of an object that something else holds too (conf67 F10; precision loss: where none are configured, the
        // request is planned in every schema)
        const exposed = this.options.exposedSchemas
        const partial = exposed ? [...found.values, ...exposed] : 'exposed'
        const changed = classify(args[0], scope, this.access, discovery).kind === 'changed'
        return {
          ...recv,
          schemas:
            found.values.length === 0
              ? 'unresolved'
              : found.complete && !changed
                ? found.values
                : partial,
          held: this.holdsName(args[0], scope, 'schema name', recv.held, found, discovery),
        }
      }
      case 'from': {
        if (!args[0]) return recv
        // every candidate is planned; a relation that may be another warns (`holdsName`)
        const discovery = discover(args[0], scope)
        const found = stringsOf(discovery)
        const names = found.values.length > 0 ? found.values : undefined
        return {
          schemas: recv.schemas,
          root: { type: 'relation', names, method: 'GET' },
          select: ['*'],
          request: undefined,
          held: this.holdsName(args[0], scope, 'relation name', recv.held, found, discovery),
        }
      }
      case 'rpc': {
        if (!args[0]) return recv
        // the request starts here: a held schema name before it warned for it (`holdsName`)
        this.startHeld(call, recv.held, scope)
        const discovery = discover(args[0], scope)
        const found = stringsOf(discovery)
        const names = found.values.length > 0 ? found.values : undefined
        const a = args[1]
        const sent: Sent =
          !a || provenUndefined(a, scope, this.access)
            ? { keys: [], maybe: [] }
            : argumentKeys(a, scope, this.access)
        // a spread in the place of the arguments or the options means the options are not where they are written
        const optionsArg = args.slice(1, 3).find((x) => x.type === 'SpreadElement') ?? args[2]
        const options = optionsEvidence(optionsArg, scope, this.access)
        // each cause of a name it may lose warns where it is (`gapCauses`), whether it finds names or none (a name
        // failure is never a warned one: `unresolvedUse`), and so does a name that something else holds
        const changed = classify(args[0], scope, this.access, discovery).kind === 'changed'
        if (scope.file === this.fileName) {
          for (const w of this.gapCauses(found.gaps, args[0], 'the function name').warnings) {
            if (w.at !== args[0] || !names) this.warn(w.at, names ? call : undefined, w.reason)
          }
          if (!names && changed) {
            this.warn(
              args[0],
              undefined,
              'the function name may differ from what is written: it is read out of an object that something else holds'
            )
          }
        }
        // an imported builder is followed into another file: its own walk reports what is wrong with it, here
        if (names && scope.file === this.fileName) {
          // the name is what the object it is read from says, and something else holds that object
          if (changed) {
            this.warn(
              args[0],
              call,
              `the function name ${names.join(' | ')} may differ from what is written: it is read out of an object that something else holds`
            )
          } else if (!found.complete) {
            this.warn(
              args[0],
              call,
              `the function name may be one the scanner does not see: ${names.join(' | ')} ${names.length > 1 ? 'are' : 'is'} planned`
            )
          }
          if (a && (sent.keys === null || sent.unstable || sent.guessed)) {
            const node = sent.unstable ?? sent.guessed ?? a
            // the request starts here, after what the argument holds was written wherever that stands in the file (a
            // function declared above it runs later): the warning takes effect from the call, as `startHeld` does, and is
            // placed where the evidence is
            this.warn(
              node,
              call,
              `the argument object of ${names.join(' | ')} ${sent.keys ? 'may change before the request sends it: the keys it is planned for are the ones it is written with' : 'is not an object literal the scanner reads, or may change before the request sends it: it is planned for every key set the function takes'}`,
              Math.min(node.start, call.start)
            )
          }
          if (optionsArg && options.unstable) {
            this.warn(
              optionsArg,
              call,
              optionsReason(names.join(' | '), 'the method the request is sent with is not seen')
            )
          }
        }
        return {
          schemas: recv.schemas,
          root: {
            type: 'function',
            names,
            keys: sent.keys,
            maybe: sent.maybe,
            ...(sent.open ? { open: true as const } : {}),
            methods: options.methods,
            ...(options.head
              ? { sent: 'HEAD' as const }
              : options.get
                ? { sent: 'GET' as const }
                : {}),
            ...(optionsArg && options.unseenGet
              ? { unseenGet: scope.file === this.fileName ? optionsArg : ('foreign' as const) }
              : {}),
          },
          select: ['*'],
          request: call,
        }
      }
      case 'insert':
      case 'upsert':
      case 'update':
      case 'delete': {
        if (recv.root?.type !== 'relation') return recv
        const created = recv.request ?? call
        if (!recv.request) this.startHeld(created, recv.held, scope)
        // the count option changes the response of the request (`MutM`), as the options of a select do
        const at = name === 'delete' ? 0 : 1
        const optionsArg = spreadUpTo(args, at) ?? args[at]
        if (
          optionsArg &&
          recv.root.names &&
          scope.file === this.fileName &&
          optionsEvidence(optionsArg, scope, this.access).unstable
        ) {
          this.warn(
            optionsArg,
            created,
            optionsReason(name, 'the response of the request is not seen')
          )
        }
        return {
          ...recv,
          root: { ...recv.root, method: MUTATION_METHODS[name] },
          select: ['*'],
          request: created,
        }
      }
      case 'select': {
        if (!recv.root) return recv
        const select = args[0] ? this.selection(args[0], scope).values : ['*']
        const request = recv.request ?? call
        if (!recv.request) this.startHeld(request, recv.held, scope)
        // whether or not the candidate resolves (`select(columns[0])` of a held array does not): a warned request is
        // not graded by the select it may have lost (`WarnedRequests`)
        const arg = args[0]
        const kind =
          arg && scope.file === this.fileName
            ? this.selection(arg, scope).classified.kind
            : undefined
        if (arg && scope.file === this.fileName) {
          // a key warns where it is written beside a changed select, a cause of its own; every cause warns, the held
          // source among them, and a gap no warning explains leaves the failure of the selection (`independent`): no
          // warning then takes effect on the request (conf67 F9)
          const unproven = this.unprovenSelect(arg, scope)
          const by = unproven.independent ? undefined : request
          if (kind === 'changed') {
            this.warn(
              arg,
              by,
              'the select string may differ from what is written: it is read out of an object that something else holds'
            )
          }
          for (const w of unproven.warnings) {
            if (kind !== 'changed' || w.at) this.warn(w.at ?? arg, by, w.reason, arg.start)
          }
        }
        // each select the request has counts, the ones that follow a filter too: `decideWarnings` asks
        if (mayEmbed(select)) this.embedding.add(request)
        // the head and count of a select change the method and the response of the request, not its builder's type
        const optionsArg = args.slice(0, 2).find((x) => x.type === 'SpreadElement') ?? args[1]
        const options = optionsArg ? optionsEvidence(optionsArg, scope, this.access) : undefined
        if (optionsArg && options?.unstable && recv.root.names && scope.file === this.fileName) {
          this.warn(
            optionsArg,
            request,
            optionsReason('select', 'the method and response of the request are not seen')
          )
        }
        // a head that is proven `true` is the only value that sends HEAD (a non-literal one keeps today's grading, a
        // warning of the request), whether the types widen it or not; an earlier select's head stays
        return {
          ...recv,
          root: options?.head ? { ...recv.root, head: true } : recv.root,
          select,
          request,
        }
      }
      default:
        return recv
    }
  }

  /**
   * The warnings at the causes of a reader's discovery that are lost (scope4 §1: held or lost evidence warns at its
   * cause), and whether the reader keeps its failure (`independent`): a gap a warning explains (`explainedGap`) warns
   * at the computed key that may name more than it finds, or where a value the program writes is dropped (at `value`
   * when that is in another module); any other gap is a cause of its own, beside which no warning may take effect on the
   * request (`warn`), so that its failure is reported.
   */
  private gapCauses(
    gaps: Gap[],
    value: Node,
    what: string
  ): { warnings: { at: Node; reason: string }[]; independent: boolean } {
    const warnings = new Map<Node, string>()
    for (const g of gaps) {
      if (!explainedGap(g)) continue
      const cause = g.key ?? g
      const at = cause.scope.file === this.fileName ? cause.node : value
      if (warnings.has(at)) continue
      warnings.set(
        at,
        g.key
          ? `${what} is read through a computed key that may name a value the scanner does not see: the ones it finds are planned`
          : `${what} may be a value the program writes that the scanner does not read: the ones it finds are planned`
      )
    }
    return {
      warnings: [...warnings].map(([at, reason]) => ({ at, reason })),
      independent: independentGap(gaps),
    }
  }

  /**
   * Why a select argument is planned where the proof of what it selects is withheld, each cause graded together;
   * `selectValues` plans what the argument may be, this is where grading warns.
   * - `undefined` that is not proven: the star is planned for it, and what the request selects is not seen. Not proven is a
   *   member of an object with a method (`opaque`), or an alias that is annotated (a candidate of discovery only);
   * - a string or list that an annotated alias was initialized with (`const columns: string = 'id'`): planned as written,
   *   the annotation is what the call is typed by;
   * - a member of a namespace read through a key that names several exports, or that may hold a name the scanner does not
   *   see: each export it finds is planned, which one is read is not seen. Each such key warns where it is written in
   *   this file (at the argument otherwise).
   * Each is read off the one selection of the argument (`selection`): an alternative's path says whether an annotated
   * alias was followed, its keys which computed keys selected it, the gaps of the discovery (template substitutions
   * included) which key left them. A gap no namespace key explains, or an alternative that does not resolve and that no
   * explained gap covers, is a cause of its own: `independent`, it keeps the failure of the selection (`recordSelect`)
   * beside the warnings (`independentGap`).
   */
  private unprovenSelect(
    arg: Node,
    scope: Scope
  ): { warnings: { reason: string; at?: Node }[]; independent: boolean } {
    const selection = this.selection(arg, scope)
    const found = selection.found
    const gaps = selection.gaps
    const opaque = selection.classified.kind === 'opaque'
    const warnings: { reason: string; at?: Node }[] = []
    for (const { alt, values } of selection.parts) {
      const annotated = alt.followed.some((b) => b.annotated)
      const unseen = alt.absent === true || isUndefinedLiteral(alt.node, alt.scope)
      // a member's `undefined` is unproven where the argument is (precision loss: an argument that is opaque for
      // another reason, a conditional, grades a member of a proven object as unproven too); a property established
      // absent is the star by construction, which withholds nothing
      if (unseen && (annotated || (alt.member && opaque && !alt.absent))) {
        warnings.push({
          reason:
            'the select is `undefined` only as far as the scanner sees: its value is not proven (a member of an object with a method, or a typed constant), so the default star is planned and what the request selects is not seen',
        })
        break
      }
      // planning the initializer of an annotated alias must not silence the unresolved select it replaces: the call is
      // typed by the annotation (`string`), not by the initializer that is planned
      if (annotated && !unseen && values !== undefined) {
        warnings.push({
          reason:
            'the select is read through a constant with a type annotation: what it was initialized with is planned, which is not the type the call sees',
        })
        break
      }
    }
    // the namespace keys of the selection, each once: what they leave out is a gap at the key (`Gap.key`), or a name
    // that is no export at the member they are written in
    // (a key that names no export selects no alternative: it is known by its gap)
    const keys = new Map<Node, { key: Key; namespace: string }>()
    for (const key of [...selection.keys, ...gaps.flatMap((g) => g.key ?? [])]) {
      const object =
        key.member.type === 'MemberExpression' ? unwrapValue(key.member.object as Node) : undefined
      const namespace =
        object?.type === 'Identifier' ? key.scope.resolve(object.name)?.namespace : undefined
      if (namespace !== undefined) keys.set(key.node, { key, namespace })
    }
    const atKey = (g: Gap): boolean =>
      [...keys.values()].some(
        ({ key }) => g.key?.node === key.node || (g.node === key.member && !g.key && !g.binding)
      )
    // every other gap warns at its cause, a dropped value or a key of an object, unless it is a cause of its own
    const causes = this.gapCauses(
      gaps.filter((g) => !atKey(g) && !(g.kind === 'unresolved' && coveredBy(g.node, gaps))),
      arg,
      'the select'
    )
    warnings.push(...causes.warnings)
    // an alternative that does not resolve is a cause of its own, unless it stands for what a gap that warns leaves out
    // (the member an incomplete key reads, which may be any export): every cause warns, and the warnings take no effect
    // where one is independent (`apply`)
    // a template that does not resolve is graded by the gaps of its substitutions (`independentGap`)
    // a name the key selects that no export is (not one it holds only as a kept value: conf71 F9) selects what does not
    // resolve, beside whatever else it holds
    const independent =
      selection.parts.some(
        (p) => !p.values && p.alt.node.type !== 'TemplateLiteral' && !coveredBy(p.alt.node, gaps)
      ) ||
      causes.independent ||
      gaps.some((g) => g.kind === 'unsupported' && atKey(g) && !explainedGap(g))
    const warnedAt = new Set<Node | undefined>()
    for (const { key, namespace } of keys.values()) {
      const at = key.scope.file === this.fileName ? key.node : undefined
      const exported = (key.names ?? []).filter(
        (n) => key.scope.host?.exportOf(namespace, n) !== undefined
      )
      // a namespace key that may hold a name discovery does not see (a default, a variable written again): the exports
      // it does name are planned
      const incomplete = gaps.some((g) => g.key?.node === key.node)
      const reason = incomplete
        ? 'the select is read out of a namespace through a key that may hold a name the scanner does not see: the exports it finds are planned, another may be read'
        : selection.complete && exported.length > 1
          ? 'the select is read out of a namespace through a key that names several exports: each is planned as written, which one the key holds is not seen'
          : undefined
      if (reason && !warnedAt.has(at)) {
        warnedAt.add(at)
        warnings.push({ reason, ...(at ? { at } : {}) })
      }
    }
    // a name with no initializer of its own (a `let`, a destructured name, a loop variable): what it was written as is
    // planned, which may not be the type the call sees (precision loss: a destructured `as const` element warns too)
    if (
      warnings.length === 0 &&
      selection.complete &&
      found.alternatives.some((alt) => alt.followed.some((b) => !b.init))
    ) {
      warnings.push({
        reason:
          'the select is read through a variable with no constant initializer: what it was written as is planned, which may not be the type the call sees',
      })
    }
    return { warnings, independent }
  }

  /**
   * The position a relation or schema name read out of an object that something else holds warns at (`classify`:
   * `changed`), as the function name of `rpc` does; `before` when an earlier name of the chain already did. The names
   * are still planned as written (precision loss: what the object holds now is not seen). An object of another module
   * warns in that module's own walk when it has one (`walked`): the chain carries `'walked'`, the evidence of that walk,
   * and the request made here is a warned one (`startHeld`) without a second warning; when the module has no walk the
   * chain carries `'foreign'` and the use that creates the request warns (`startHeld`). A name that discovery finds
   * incomplete (`partial`: a default, a variable written again) warns the same way, for the names it does find.
   */
  private holdsName(
    arg: Node,
    scope: Scope,
    what: string,
    before: Chain['held'],
    found: Strings,
    discovery: Discovery
  ): Chain['held'] {
    const partial = found.values.length > 0 && !found.complete
    // a module the scan walks is read as its own walk reads it (`reachIn` that file): a name it holds warns there, and the
    // request made from it here carries that evidence (`'walked'`); the other files of the program are `public` to it
    const file = scope.file
    const walked = file !== undefined && file !== this.fileName && this.walked.has(file)
    const access = walked ? (b: Binding) => this.reachIn(file, b) : this.access
    // a name that does not resolve, in a module no walk covers, is no name nobody sees changing: the module reports
    // neither it nor the request made from it, so the use that creates the request warns, as for a held name
    const unseen =
      file !== undefined &&
      file !== this.fileName &&
      !walked &&
      (partial || found.values.length === 0)
    const changed = classify(arg, scope, access, discovery).kind === 'changed'
    // each cause of a name it may lose warns where it is (`gapCauses`), whether it finds names or none (a name failure is
    // never a warned one: `unresolvedUse`)
    if (scope.file === this.fileName) {
      for (const w of this.gapCauses(found.gaps, arg, `the ${what}`).warnings) {
        if (w.at !== arg || found.values.length === 0) this.warn(w.at, undefined, w.reason)
      }
    }
    if (!unseen && !changed && !partial) return before
    if (scope.file !== this.fileName) {
      if (!file) return before
      // a name nobody warns for (`'foreign'`) outranks one a walk does
      return walked
        ? (before ?? 'walked')
        : before === undefined || before === 'walked'
          ? 'foreign'
          : before
    }
    this.warn(
      arg,
      undefined,
      changed
        ? `the ${what} may differ from what is written: it is read out of an object that something else holds`
        : `the ${what} may be one the scanner does not see: the ones it finds are planned`
    )
    return typeof before === 'number' ? Math.min(arg.start, before) : arg.start
  }

  /**
   * The request a chain with a held name creates warns from the name (`holdsName`), or from its creation for a foreign
   * one. A request created in another file warns at its use here instead (`isCaptured`): its nodes have no position in
   * this file.
   */
  private startHeld(request: Node, held: Chain['held'], scope: Scope): void {
    if (scope.file !== this.fileName) return
    if (held === 'foreign') {
      this.warn(
        request,
        request,
        'a relation or schema name of the builder is read out of an object that something else holds, or does not resolve, in a module the scan does not walk'
      )
    } else if (held === 'walked') {
      // the defining module's walk warned at the name; the request made from it here is that warned request. Taking the
      // warning for the request is all that is done: the same warning text is not given twice
      this.warned.warn(request, request.start)
    } else if (held !== undefined) {
      // the name took effect before the request was made, wherever the code that makes it stands in the file: a function
      // declared above the name runs after it
      this.warned.warn(request, Math.min(held, request.start))
    }
  }

  private targets(chain: Chain): PlanTarget[] {
    const { root } = chain
    if (!root?.names) return []
    const schemas = this.scopeOf(chain.schemas)
    if (root.type === 'relation') {
      const kind = root.method === 'GET' ? 'r' : 'w'
      return root.names.map((relation): RelationTarget => ({ kind, schemas, relation }))
    }
    // an open argument is planned as one the scanner does not read too (`keys: null`), beside the keys it recovers
    const intervals = root.open ? [root.keys, null] : [root.keys]
    return root.names.flatMap((fn) =>
      root.methods.flatMap((method) =>
        intervals.map(
          (keys): FunctionTarget => ({
            kind: 'f',
            schemas,
            function: fn,
            keys: keys ? [...keys] : null,
            ...(keys && root.maybe.length > 0 ? { maybe: [...root.maybe] } : {}),
            method,
          })
        )
      )
    )
  }

  // -------------------------------------------------------------- reads of a variable
  /** `reachIn` this file, as the `Access` that `classify` asks */
  private readonly access: Access = (binding) => this.reachIn(this.fileName, binding)

  /**
   * How far the program reads the variable `binding`: `once` when the use being resolved is the only read, so no other
   * read can change the object it holds before the request that keeps it runs, `shared` when the file reads it again,
   * and `public` when the world may read it: an export, a variable another file holds, or a binding no variable declares
   * (`Binding.id`: a default export, an import). A write through it is no reach of its own: the consumer is as sound as
   * TypeScript's view of the request, and a write TypeScript allows is a read of the variable.
   * Precision loss: a harmless read (`args.p`, after the request was sent too) counts like any other. `file` is the file
   * the use is in: a binding of any other file is `public` to it.
   */
  private reachIn(file: string, binding: Binding): Reach {
    const { id } = binding
    if (binding.scope.file !== file || !id) return 'public'
    let known = this.acc.reads.get(file)
    if (!known) {
      const reads = new Map<Node, number>()
      const exported = new Set<Node>()
      const count = (node: Node, parent: Node, outer: Scope): void => {
        const scope = enterScope(node, outer)
        if (node.type === 'Identifier' && isReference(node, parent)) {
          const declared = scope.lookup(node.name as string)?.id
          // the identifier that declares a variable is no read of it
          if (declared && declared !== node) {
            reads.set(declared, (reads.get(declared) ?? 0) + 1)
            if (EXPORTING.has(parent.type)) exported.add(declared)
          }
        } else if (
          node.type === 'ExportNamedDeclaration' &&
          node.declaration?.type === 'VariableDeclaration'
        ) {
          for (const d of node.declaration.declarations as Node[]) {
            for (const id of patternIds(d.id as Node)) exported.add(id)
          }
        }
        for (const key of visitorKeys[node.type] ?? []) {
          const child = node[key] as unknown
          for (const c of Array.isArray(child) ? child : [child])
            if (isNode(c)) count(c, node, childScope(node, key, scope, outer))
        }
      }
      const { program } = this.graph.module(file)!
      for (const statement of program.body as Node[]) {
        count(statement, program, this.graph.moduleScope(file))
      }
      known = { reads, exported }
      this.acc.reads.set(file, known)
    }
    if (known.exported.has(id)) return 'public'
    return known.reads.get(id) === 1 ? 'once' : 'shared'
  }

  // -------------------------------------------------------------- uses of builders
  private checkUse(node: Node, scope: Scope): void {
    if (node.type === 'ExpressionStatement')
      return this.checkDiscarded(node.expression as Node, scope)
    // the value of a sequence is its last expression: the others are dropped wherever the sequence is used
    if (node.type === 'SequenceExpression') {
      for (const e of (node.expressions as Node[]).slice(0, -1)) this.checkDiscarded(e, scope)
      return
    }
    let binding: Binding | undefined
    if (node.type === 'CallExpression') {
      const name = memberName(unwrapReceiver(node.callee as Node))
      if (name === 'from' || name === 'rpc') {
        if (!this.isBuilderUse(node)) return
      } else if (!name || !BUILDER_METHODS.has(name) || RESULT_METHODS.has(name)) {
        return
      }
    } else if (node.type === 'Identifier') {
      binding = scope.resolve(node.name as string)
      if (!binding?.init || !isReference(node, this.parents.get(node))) return
    } else if (node.type === 'MemberExpression') {
      // `db.q` of a namespace import: a use of the request another file made, as the named import `q` is
      const member = this.namespaceMember(node, scope)
      binding = member?.bindings[0]
      // a key that may name a builder though no export survives warns (`chainOf` owns the warning, conf67 F11)
      if (!binding) {
        if (member) this.chainOf(node, scope)
        return
      }
    } else {
      return
    }
    const chain = this.chainOf(node, scope)
    if (!chain.root) return
    // a request of a module the scan does not walk is reported at its use whether or not its names resolve: no walk of that
    // module does. Any other request whose names do not resolve is reported where it is made (`unresolved-relation`)
    const unwalked = binding !== undefined && this.isUnwalked(binding)
    if (!chain.root.names && !(unwalked && chain.request)) return
    const what = chain.root.names?.join(' | ') ?? 'a relation or function the scan does not resolve'
    const how =
      this.escapeContext(node) ??
      (binding && chain.request && this.isCaptured(node, binding)
        ? 'used in a function or loop other than the one that made it'
        : undefined) ??
      (node.type === 'CallExpression' ? this.responseHeader(node, scope) : undefined)
    if (how === undefined) {
      // a use of a request that other uses hold too: `checkPending` reads what runs while this one is unconsumed
      if (binding && chain.request) this.holds.push({ use: node, scope, request: chain.request })
      return
    }
    this.warn(
      node,
      chain.request,
      `a builder for ${what} is ${how}: what the receiver adds to it is not seen`,
      this.effectOf(node)
    )
  }

  /**
   * Where `node` takes effect on a request, in the order the code runs: a call applies after its arguments were
   * evaluated, so at its end, and anything else (an identifier, an argument) at its start. Source order is not that
   * order inside a chain: every call of `q.match(a).limit(1)` starts at `q`, and the walk reaches the outer call before
   * its receiver. The one notion of order the scanner compares a finding with a warning by (`traced`, `unwarned`).
   * Precision loss: code in a function or a loop counts once, where it is written.
   */
  private effectOf(node: Node): number {
    return node.type === 'CallExpression' ? node.end : node.start
  }

  /**
   * An `escaped-builder` warning at `node`, a use of `request` that the scanner does not follow, taking effect at `at`
   * (the start of `node`, an argument, unless the caller says where in the evaluation order it is). A warned request is
   * not traced further: what the scanner finds out about it from `at` on is no finding (`traced`).
   *
   * Where a proof is withheld, one rule: withholding it never loses a recoverable candidate and never silences a verdict.
   * Discovery keeps every candidate it recovers whether or not it is proven (`discover`: `selectValues`,
   * `namespaceMember`, `optionsEvidence`), and grading warns, here, wherever the verdict
   * depends on the evidence that is missing (`checkExplain`, the select of `apply`, `holdsKey`, `discardedWidening`),
   * rather than proving what it does not see or failing hard on what it can plan.
   */
  private warn(node: Node, request: Node | undefined, reason: string, at = node.start): void {
    this.addCoverage('escaped-builder', this.locateNode(node), reason)
    if (request) this.warned.warn(request, at)
  }

  /** Whether `request` has not warned at or before `at` (`warned`): what is found out about it there is a finding. */
  private unwarned(request: Node | undefined, at: number): boolean {
    return this.warned.unwarned(request, at)
  }

  /**
   * `setHeader` with a header the response depends on (`RESPONSE_HEADERS`), or with a name that is not a constant
   * string (`provenString`: it may be one of them). The builder's type keeps the one it had while the response changes
   * (`csv()` does it through `Accept`). Any other constant header (a tracing id, an authorization) does not change what
   * the response is. A constant name is a string literal, a `const` alias of one, or a direct member of an object
   * literal that nothing else reads (`const H = { name: 'x-id' }`, read once); a name behind `as T`, a member of an
   * object that is read again, a parameter, a `let` and an annotated `const` are not. Precision loss: those warn though
   * the name may be a harmless header.
   */
  private responseHeader(call: Node, scope: Scope): string | undefined {
    if (memberName(unwrapReceiver(call.callee as Node)) !== 'setHeader') return undefined
    const name = call.arguments[0] as Node | undefined
    const constant = name && provenString(name, scope, this.access)
    return constant !== undefined && !RESPONSE_HEADERS.has(constant.toLowerCase())
      ? undefined
      : 'given a header that may change the response, which its type does not follow'
  }

  /**
   * How a builder (`q`, `q.eq(...)`, `supabase.rpc(...)`) leaves the code the scanner reads, if it does. The scanner
   * follows a request only through the positions below, an allowlist: a form it has not met warns, it does not pass.
   * - dropped (`q;`, `void q`, `cond && q;`, a test): `checkDiscarded` reads what the expression does to it;
   * - consumed: `await q`; the receiver of a call of a builder method by a static name (`q.eq(...)`, `q.then(...)`);
   * - held: an unannotated `const x = q` that is a statement of its own, which `chainOf` follows through `x`;
   * - an input of `Promise.all` / `allSettled` / `race` / `any` (an element of the array literal that is its only
   *   argument, or the body of the callback of a `.map` that is) when the combinator is awaited or returned where it is
   *   written, so that nothing runs between its inputs being built and sent. A `return` is not that where a `finally`
   *   runs after it (`runsFinalizer`): the finalizer runs before the combinator sends its inputs.
   * A request held by one of these positions (an input, or the receiver of a call whose arguments are still being
   * evaluated) is read only while what runs before it is sent neither suspends nor touches it: `checkPending` warns at
   * the builder when an `await` or `yield` runs meanwhile or a builder method is called on the same request, and reports
   * a `discarded-widening` when an unconditional call that widens it runs meanwhile.
   * Everything else warns: a logical, conditional or sequence operand whose value is used, a computed or unknown member,
   * a default value, an argument, a property, a nested or spread array, a combinator whose promise is kept (it sends
   * its inputs later, after what follows has changed them), `return q` (the caller holds it), a `let`, an annotated or
   * destructured binding, an export (`export default q`, `export = q`, `export { q }`), and a `setHeader` of a header the
   * response depends on or of a name that is not a constant string (`responseHeader`). Precision losses: a warned
   * request is not traced further (`warn`), so what is done to it there is not seen and no later finding is made about
   * it (the findings made before it, a use after a change or a sibling input, are kept); and ordinary code the list
   * does not name warns (a conditional builder that is awaited at once, a builder returned to a caller that only awaits
   * it).
   */
  private escapeContext(node: Node): string | undefined {
    if (this.isDropped(node)) return undefined
    let child = node
    let parent = this.parents.get(child)
    while (parent && TRANSPARENT.has(parent.type)) {
      child = parent
      parent = this.parents.get(child)
    }
    switch (parent?.type) {
      case 'AwaitExpression':
        return undefined
      case 'MemberExpression': {
        const call = this.parents.get(parent)
        const name = memberName(parent)
        return parent.object === child &&
          call?.type === 'CallExpression' &&
          call.callee === parent &&
          name !== undefined &&
          BUILDER_METHODS.has(name)
          ? undefined
          : 'used through a member the scanner does not read'
      }
      case 'VariableDeclarator': {
        const declaration = this.parents.get(parent)!
        const holder = this.parents.get(declaration)!
        if (holder.type === 'ExportNamedDeclaration') return 'exported'
        return declaration.kind === 'const' &&
          parent.id.type === 'Identifier' &&
          parent.id.typeAnnotation == null &&
          STATEMENT_LEVEL.has(holder.type)
          ? undefined
          : 'held in a variable the scanner does not follow'
      }
      case 'ArrayExpression': {
        const combinator = this.combinatorOf(parent)
        if (!combinator) return 'stored in an array'
        return this.isSettled(combinator)
          ? undefined
          : 'handed to a promise combinator whose promise is not awaited here'
      }
      case 'ArrowFunctionExpression':
        return parent.body === child && this.isMapCallback(parent) ? undefined : 'returned'
      case 'ReturnStatement':
        return 'returned'
      case 'ExportDefaultDeclaration':
      case 'TSExportAssignment':
        return 'exported'
      // `export { q }`: the local binding of a specifier that does not re-export another module's
      case 'ExportSpecifier':
        return parent.local === child && this.parents.get(this.parents.get(parent)!)?.source == null
          ? 'exported'
          : undefined
      case 'CallExpression':
      case 'NewExpression':
        return 'passed as an argument'
      case 'Property':
        return 'stored in an object'
      case 'AssignmentExpression':
        return parent.right === child ? 'assigned, where the scanner does not follow it' : undefined
      case 'AssignmentPattern':
        return parent.right === child
          ? 'a default value, where the scanner does not follow it'
          : undefined
      case 'PropertyDefinition':
        return 'stored in a class field'
      default:
        return 'used where the scanner does not follow it'
    }
  }

  /**
   * Whether the value of `node` is thrown away or only tested (`q;`, `void q`, `!q`, `cond && q;`, `(log(), q);`,
   * `q ? a : b`), whatever wraps it: what the expression does to a builder is `checkDiscarded`'s.
   */
  private isDropped(node: Node): boolean {
    let child = node
    for (;;) {
      const parent = this.parents.get(child)
      if (!parent) return false
      switch (parent.type) {
        case 'ExpressionStatement':
        case 'UnaryExpression':
          return true
        case 'ConditionalExpression':
          if (parent.test === child) return true
          break
        case 'SequenceExpression':
          if (parent.expressions.at(-1) !== child) return true
          break
        case 'LogicalExpression':
          break
        default:
          if (!TRANSPARENT.has(parent.type)) return false
      }
      child = parent
    }
  }

  /** The `Promise.all` / `allSettled` / `race` / `any` call that takes `input` as its only argument. */
  private combinatorOf(input: Node): Node | undefined {
    let child = input
    let parent = this.parents.get(child)
    while (parent && TRANSPARENT.has(parent.type)) {
      child = parent
      parent = this.parents.get(child)
    }
    if (parent?.type !== 'CallExpression' || parent.arguments.length !== 1) return undefined
    if (parent.arguments[0] !== child) return undefined
    const callee = unwrapReceiver(parent.callee as Node)
    return callee.type === 'MemberExpression' &&
      callee.object?.name === 'Promise' &&
      PROMISE_COMBINATORS.has(memberName(callee) ?? '')
      ? parent
      : undefined
  }

  /**
   * Whether `node` is awaited or returned where it is written (`await p`, `return p`, `() => p`, and `.then(f)`,
   * `.catch(f)` or `.finally(f)` of it, awaited or returned in turn): the function runs nothing else before the
   * promises it takes in have called the `then` of their inputs.
   */
  private isSettled(node: Node): boolean {
    let child = node
    let parent = this.parents.get(child)
    while (parent && TRANSPARENT.has(parent.type)) {
      child = parent
      parent = this.parents.get(child)
    }
    switch (parent?.type) {
      case 'AwaitExpression':
        return true
      // a `finally` runs between the `return` and the combinator calling the `then` of its inputs
      case 'ReturnStatement':
        return !this.runsFinalizer(parent)
      case 'ArrowFunctionExpression':
        return parent.body === child
      case 'MemberExpression': {
        const call = this.parents.get(parent)
        return (
          parent.object === child &&
          RESULT_METHODS.has(memberName(parent) ?? '') &&
          call?.type === 'CallExpression' &&
          call.callee === parent &&
          this.isSettled(call)
        )
      }
      default:
        return false
    }
  }

  /** Whether a `finally` block runs after `node` completes: it is in the `try` or the `catch` of a statement that has one. */
  private runsFinalizer(node: Node): boolean {
    let child = node
    for (let n = this.parents.get(child); n && !FUNCTIONS.has(n.type); n = this.parents.get(n)) {
      if (n.type === 'TryStatement' && n.finalizer && n.finalizer !== child) return true
      child = n
    }
    return false
  }

  /** Whether `fn` is the callback of an `xs.map(fn)` that is the only argument of a combinator that `isSettled`. */
  private isMapCallback(fn: Node): boolean {
    const call = this.parents.get(fn)
    if (call?.type !== 'CallExpression' || call.arguments[0] !== fn) return false
    if (memberName(unwrapReceiver(call.callee as Node)) !== 'map') return false
    const combinator = this.combinatorOf(call)
    return combinator !== undefined && this.isSettled(combinator)
  }

  /**
   * Whether a use of a traced `const` runs in another function or loop than the one that declared it (a closure, a
   * callback, a loop body that runs again), or in another file: the scanner reads source order, which is not the order
   * such code runs in. Precision loss: a bare relation builder is exempt (no request: each call on it starts a request
   * of its own), and so is any use in the declaring function or loop, however the code is branched.
   */
  private isCaptured(node: Node, binding: Binding): boolean {
    return (
      binding.scope.file !== this.fileName ||
      this.containerOf(node) !== this.containerOf(binding.init!)
    )
  }

  private containerOf(node: Node): Node | undefined {
    for (let n = this.parents.get(node); n; n = this.parents.get(n)) {
      if (CONTAINERS.has(n.type)) return n
    }
    return undefined
  }

  /**
   * An expression whose value is dropped (an expression statement, the non-last expression of a sequence, and what a
   * `&&`, `||`, `??`, `? :`, `void` or `!` around it throws away) drops the result of an operation whose effect on the
   * builder is real (the request is changed in place) but absent from the type it returns (`discardedWidening`). Every
   * call of a dropped chain is read, not only the last: the result of `q.match({ 'channels.id': 1 }).eq('id', 1)` is
   * dropped with its `match`. A chain ending in a result method (`then`) is consumed, not discarded.
   *
   * The scanner follows the builder through `const` variables and chains. A builder that leaves them (a parameter, a
   * `let`, an annotated `const`, a property, a callback) has no traced root: what is discarded on it is not seen, and
   * an `escaped-builder` warning reports where it left, when it is built where the scanner can see it. A request that
   * warned at or before a call is not traced there: the call is no finding (`checkDiscards`).
   */
  private checkDiscarded(expression: Node, scope: Scope): void {
    const e = unwrapReceiver(expression)
    switch (e.type) {
      case 'LogicalExpression':
        this.checkDiscarded(e.left, scope)
        return this.checkDiscarded(e.right, scope)
      case 'ConditionalExpression':
        this.checkDiscarded(e.test, scope)
        this.checkDiscarded(e.consequent, scope)
        return this.checkDiscarded(e.alternate, scope)
      case 'SequenceExpression':
        return (e.expressions as Node[]).forEach((x) => this.checkDiscarded(x, scope))
      case 'UnaryExpression':
        return this.checkDiscarded(e.argument, scope)
    }
    let call = e
    while (call.type === 'CallExpression') {
      const callee = unwrapReceiver(call.callee as Node)
      const name = memberName(callee)
      // a consumed builder is not discarded: `.then(f)` passes the filtered builder's typed response on
      if (!name || RESULT_METHODS.has(name)) return
      const receiver = unwrapReceiver(callee.object as Node)
      if (isForeignReceiver(receiver)) return
      this.discarded.add(call)
      const widening = this.discardedWidening(name, call.arguments as Node[], scope, receiver)
      if (widening) {
        const request = this.chainOf(receiver, scope).request
        if (widening.uncertain) this.uncertain.push({ call, request, widening })
        else this.discards.push({ call, request, widening })
      }
      call = receiver
    }
  }

  /**
   * Reports what `checkDiscarded` found, where the request has not warned at or before the call (`traced`). It is asked
   * once the whole file is walked: the walk reaches a statement before the expressions in it, which may warn
   * (`(register(q), q.limit(0), 0)`). A call is a finding only when the request has not warned at or before it, like a
   * use after a change (`useOfChanged`): a finding made before the request warned stands.
   */
  private checkDiscards(): void {
    for (const { call, request, widening } of this.discards) {
      if (!this.traced(call, request)) continue
      this.addCoverage(
        'discarded-widening',
        this.locateCall(call),
        `${widening.reason}: its result is discarded, so the builder keeps its old type`,
        { rpc: widening.rpc, partial: widening.partial, request, at: this.effectOf(call) }
      )
    }
  }

  /**
   * What a call does to its builder that the builder's type does not say. Always: a dotted filter key (`eq`, `match`)
   * on an embed, an embedded `limit` / `range` / `order` / `filter` / `or` with `referencedTable`. On a request a
   * variable holds (one created in the expression itself, `supabase.rpc('f').single()` or `users.select('a').single()`,
   * is never awaited later): a modifier that changes the response (`single`, `maybeSingle`, `csv`, ...), a `select`
   * after the select or the mutation (it replaces what the type read), and, on an rpc call, any filter, `limit`,
   * `range` or `order`: it may remove the one row of a call that answers with one (the response is then `null`), which
   * only the type the call returns says. That last one names the planned calls of the root (`rpc`) so the generator can
   * drop it for a call that always answers with a set. A root-column filter of a relation narrows rows, not the shape
   * the planner types: it is not reported.
   *
   * What a HEAD takes away (every change but a reselection and an `explain`) of an rpc call whose `get` is written `true`
   * where the proof is withheld (`Root.unseenGet`) and whose select has a literal `head`: the request is sent as HEAD
   * only where that `get` is the `true` it is written with, so the change is a finding only where it is not, which the
   * scanner does not see. A warning at the `get` then (`Widening.uncertain`), as for any verdict that rests on evidence
   * withheld: both methods stay planned, and nothing is graded by the one the proof would have chosen.
   */
  private discardedWidening(
    name: string,
    args: Node[],
    scope: Scope,
    receiver: Node
  ): Widening | undefined {
    const widening = this.changeOf(name, args, scope, receiver)
    if (!widening || widening.uncertain || name === 'select' || name === 'explain') return widening
    const { root } = this.chainOf(receiver, scope)
    const unseen = root?.type === 'function' && root.head ? root.unseenGet : undefined
    if (!unseen) return widening
    return {
      reason: widening.reason,
      uncertain: unseen === 'foreign' ? receiver : unseen,
      condition:
        'where the `get` of the options is not the `true` it is written with (the proof of it is withheld), which sends the request as HEAD, without a body',
    }
  }

  /** The change of a call that `discardedWidening` grades, with the methods the request is planned for as written. */
  private changeOf(name: string, args: Node[], scope: Scope, receiver: Node): Widening | undefined {
    // a read that sends HEAD has no body: its data is `null` whatever the change does to the rows, the embeds or the
    // format, and none of them touches the count the type reads. A reselection may (its `count` option) and so may
    // `explain`, which replaces `Accept`: the plan response has no `Content-Range`, so a count becomes `null`; both stay
    // a finding. Precision loss: a head option set after the change is not seen (the change reads the builder it names),
    // and an `explain` is a finding where no count is asked for
    const chain = this.chainOf(receiver, scope)
    const { root, request } = chain
    const metadata = name === 'select' || name === 'explain'
    if (root?.type === 'relation' && root.method === 'GET' && root.head && !metadata) {
      return undefined
    }
    // the calls of an rpc root as the request sends them: a proven HEAD sends every call as HEAD (a method the call is
    // planned for beyond the proven one is not sent), a select with a head turns a GET into one; the generator grades a
    // call sent with HEAD alone by what it does not have, a body. Precision loss: where the method is not proven, a
    // POST call stays POST, and a head that is not a literal keeps the grading of the other methods
    const calls = (): FunctionTarget[] => {
      if (root?.type !== 'function') return []
      const head = sendsHead(root)
      return this.targets(chain)
        .filter((t): t is FunctionTarget => t.kind === 'f')
        .map(
          (t): FunctionTarget =>
            head || (root.head && t.method === 'GET') ? { ...t, method: 'HEAD' } : t
        )
    }
    // a finding of an embed that a filter names has no body to contradict on a request that is proven HEAD either
    const bodyless = (): { rpc?: FunctionTarget[] } => {
      const rpc = root?.type === 'function' && sendsHead(root) ? calls() : []
      return rpc.length > 0 ? { rpc } : {}
    }
    // the argument of a `match` whose every key may be `undefined`, which then sends nothing
    let onlyMaybe: Node | undefined
    // evidence that may differ from what is written (an option, a column or a `match` object that is not stable) is a
    // warning (`checkEvidence`), never a finding
    if (REFERENCED_TABLE_METHOD_SET.has(name)) {
      const at = OPTIONS_ARG_INDEX[name as ReferencedTableMethod]
      const options = args[at]
      // the one discovery of the options, for their proof and their tables alike (conf69 F13)
      const found = options && discover(options, scope)
      if (spreadUpTo(args, at) || (options && !this.tableStable(options, scope, found))) {
        return undefined
      }
      const ref = refTableOf(options, scope, this.access, found)
      if ('tables' in ref) {
        return {
          reason: `\`${name}\` with referencedTable changes the request, not the builder's type`,
          ...bodyless(),
        }
      }
    }
    if (name !== 'order' && COLUMN_METHOD_SET.has(name) && args[0]) {
      const column = provenString(args[0], scope, this.access)
      if (column !== undefined && onEmbed(column)) {
        return {
          reason: `a filter on an embed (\`${column}\`) changes the request, not the builder's type`,
          ...bodyless(),
        }
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      // `match` drops a property whose value is `undefined`, so what it sends is the keys `argumentKeys` reads; one that
      // sends nothing is no change at all, but only where nothing may have changed the object before the call. A
      // change after it does not matter, which the count of reads does not tell: an object read again is unstable, and
      // so a warning, not a finding either way. A key whose value the scanner does not see may be `undefined` too: it is
      // sent for some key sets only, so a change that rests on it alone is a warning, not a finding (`maybe`). Whether
      // anything is sent does not depend on the name of a key: a computed key that is not a constant sends or not like
      // one that is, and only the embed it may name is not read (precision loss: it is not a finding of an embed)
      const sent = this.matchEvidence(args[0], scope)
      if (!sent.stable) return undefined
      if (sent.keys?.length === 0 || sent.sends === 'none') return undefined
      // a key that cannot be named still says whether anything is sent: some key sets send nothing when a value may be
      // `undefined`, the same partial finding as a maybe-key
      if (sent.keys === null && sent.sends === 'maybe') onlyMaybe = args[0]
      if (sent.keys) {
        const sure = sent.keys.filter((k) => !sent.maybe.includes(k))
        // a computed key that is not a constant may name an embed's column: a warning where a select of the request has
        // one (`decideWarnings`), which a finding at or after it gives way to; where none has, the call is an ordinary
        // filter of its root, which an rpc one reports below
        if (sent.constant) {
          const reason = (embedded: string): string =>
            `a filter on an embed (\`${embedded}\`) changes the request, not the builder's type`
          const sureEmbed = sure.find(onEmbed)
          if (sureEmbed !== undefined) return { reason: reason(sureEmbed), ...bodyless() }
          const maybeEmbed = sent.maybe.find(onEmbed)
          if (maybeEmbed !== undefined) {
            return { reason: reason(maybeEmbed), uncertain: args[0], ...bodyless() }
          }
        }
        // a key whose value may be `undefined` is not sent then: the change is a finding only when every key set gives it,
        // where a key is established or something is sent whatever the keys are named (a computed key that is no proven
        // string names each candidate as a maybe-key)
        if (sure.length === 0 && sent.sends !== 'sure') onlyMaybe = args[0]
      }
    }
    if (!root || !request || createdIn(receiver, request)) return undefined
    if (RESPONSE_MODIFIERS.has(name)) {
      // an rpc call that is proven to send HEAD reads no body: a modifier of the body changes nothing it reads
      if (root.type === 'function' && sendsHead(root) && !metadata) return undefined
      return { reason: `\`${name}\` changes the response, not the builder's type` }
    }
    if (name === 'select') {
      return { reason: "`select` replaces the select the builder's type reads" }
    }
    if (
      root.type === 'function' &&
      (COLUMN_METHOD_SET.has(name) ||
        MATCH_METHOD_SET.has(name) ||
        REFERENCED_TABLE_METHOD_SET.has(name))
    ) {
      const rpc = calls()
      const reason = `\`${name}\` on an rpc call may remove the one row of a call that answers with one, which the builder's type does not say`
      // a `match` that may send nothing removes no row then: the generator grades it by the functions, as it does a
      // finding that only some of their key sets give; with none to grade by, it is a warning here
      if (onlyMaybe && rpc.length === 0) return { reason, uncertain: onlyMaybe }
      return {
        reason,
        ...(rpc.length > 0 ? { rpc } : {}),
        ...(onlyMaybe ? { partial: true as const } : {}),
      }
    }
    return undefined
  }

  /**
   * What a `match` object sends, and whether it is certain: `stable` when nothing may have changed the object or a
   * value or key it reads (`argumentKeys`), `constant` when every computed key is an inline string literal (a key read
   * through a member or a constant may name another column by the time the call runs, or by a type the AST does not tell).
   * `keys` are the keys it may send, `null` when they are not known.
   */
  private matchEvidence(
    arg: Node,
    scope: Scope,
    found: Discovery = discover(arg, scope)
  ): {
    keys: string[] | null
    maybe: string[]
    sends?: Sent['sends']
    stable: boolean
    constant: boolean
  } {
    const sent = argumentKeys(arg, scope, this.access, found)
    if (sent.keys === null) {
      return {
        keys: null,
        maybe: [],
        ...(sent.sends ? { sends: sent.sends } : {}),
        stable: sent.unstable === undefined,
        constant: false,
      }
    }
    // only a key written as an inline string literal is a name (`writtenKey`: the object-key grammar), in every object the
    // argument may be; precision loss: a key that a constant names (`[k]` of `const k = 'a.b'`) is no constant here
    const constant = found.alternatives.every(
      ({ node }) =>
        node.type !== 'ObjectExpression' ||
        (node.properties as Node[]).every((p) => !p.computed || writtenKey(p) !== undefined)
    )
    return {
      keys: sent.keys,
      maybe: sent.maybe,
      ...(sent.sends ? { sends: sent.sends } : {}),
      stable: sent.unstable === undefined,
      constant,
    }
  }

  /**
   * Whether the table a `referencedTable` option names is what is written: the options are a stable object
   * (`argumentKeys`) and the table (`foreignTable` too) is a constant string (`provenString`) or `undefined`. A finding
   * needs this proof, and a request that lacks it warns (`refStable`). A caller that holds the discovery passes it.
   */
  private tableStable(options: Node, scope: Scope, found?: Discovery): boolean {
    if (provenUndefined(options, scope, this.access)) return true
    if (argumentKeys(options, scope, this.access, found).unstable !== undefined) return false
    return ['referencedTable', 'foreignTable'].every((name) => {
      const p = provenProperty(options, scope, name)
      if (p === 'absent') return true
      if (p === 'unknown') return false
      return (
        provenUndefined(p.value, p.scope, this.access) ||
        provenString(p.value, p.scope, this.access) !== undefined
      )
    })
  }

  /**
   * The options of a call with a `referencedTable` option, read once for its evidence (`checkEvidence`) and its operands
   * (`recordOperands`): a slot that is not written after a spread is no proof that there are no options.
   */
  private refOf(name: string, args: Node[], scope: Scope): RefRead | undefined {
    if (!REFERENCED_TABLE_METHOD_SET.has(name)) return undefined
    const position = OPTIONS_ARG_INDEX[name as ReferencedTableMethod]
    const spread = spreadUpTo(args, position)
    const options = args[position]
    if (spread) return { ref: { unknown: true }, spread, ...(options ? { options } : {}) }
    if (!options) return { ref: { none: true } }
    const found = discover(options, scope)
    return { ref: refTableOf(options, scope, this.access, found), options, found }
  }

  /**
   * Whether the table the options of a call name is what the request is sent with, read off their discovery (`refOf`):
   * every table it may name is found and nothing holds one, and the table is proven (`tableStable`, which reads the
   * same discovery).
   */
  private refStable({ ref, options, found }: RefRead, scope: Scope): boolean {
    if (!options || provenUndefined(options, scope, this.access)) return true
    if ('unknown' in ref || 'unresolved' in ref) return false
    // the root beside a table (an object that names none) warns as before: which one the request filters is not seen
    if ('tables' in ref && (ref.partial || ref.held || ref.root)) return false
    // a table the option names is planned off the discovery, but one that is not proven warns as it always did
    return this.tableStable(options, scope, found)
  }

  /**
   * The one discovery of the column of a filter call (`order`'s too) or of its `match` object, which its evidence
   * (`checkEvidence`) and its operands (`recordOperands`) are both read from (conf67 F9): the strings the column may be,
   * or the keys the object may send (`objectKeys`), and the gaps that locate why they may not be all.
   */
  private operandOf(name: string, args: Node[], scope: Scope): Operand | undefined {
    const arg = args[0]
    if (!arg || arg.type === 'SpreadElement') return undefined
    if (!COLUMN_METHOD_SET.has(name) && !MATCH_METHOD_SET.has(name)) return undefined
    const found = discover(arg, scope)
    if (COLUMN_METHOD_SET.has(name)) {
      const { values, complete, gaps } = stringsOf(found)
      return { found, values, complete, gaps }
    }
    const { keys, complete, gaps } = objectKeys(arg, scope, found.budget, 0, found)
    return { found, values: keys, complete, gaps }
  }

  /**
   * An `escaped-builder` warning at each piece of evidence of a filter call that may differ from what is written, on a
   * traced builder: the column of a filter that is not a constant string, the `referencedTable` option or the options
   * object that is not stable, a `match` object that is not (`matchEvidence`), a spread at or before the position of an
   * option (`spreadUpTo`: the option is not where it is written, or is not written). Each could name an embed the request
   * filters, which neither the builder's type nor the keys the scanner reads say; what the scanner finds out about the
   * request from there on is no finding (`warn`). The column of a root `order` is not a filter and is left alone;
   * through a `referencedTable` the consumer keeps the embedded rows on it, so a held one warns.
   * A spread in the place of the column of a filter warns whatever the select: it stands for any number of values. A
   * column that is not a constant, and a computed `match` key, warn only where a select of the request may name an
   * embed, which is known once the walk is over (`decideWarnings`): a column outside one cannot reach an embedded
   * relation, and a select that comes later in the chain, or in a later use of the request, replaces the one the call
   * is made on. Precision loss: where one may, a column that a parameter annotated with literals (`by: 'id' | 'slug'`) or
   * a member names warns though nothing changes it, and so does an options object that a parameter holds.
   */
  private checkEvidence(
    name: string,
    args: Node[],
    recv: Chain,
    scope: Scope,
    operand: Operand | undefined,
    read: RefRead | undefined
  ): void {
    if (!recv.root?.names) return
    // the column or object warns at each cause of what it holds or loses; beside a cause of its own, no warning of it
    // takes effect on the request, and its failure is reported (`recordOperands`, conf67 F9). Where nothing holds or
    // loses it, a warning of the request takes effect as it always did (an unresolved operand after it is a warning only)
    const what = MATCH_METHOD_SET.has(name) ? 'a key of `match`' : `the column of \`${name}\``
    const causes = operand ? this.gapCauses(operand.gaps, args[0]!, what) : undefined
    const located =
      causes !== undefined &&
      (causes.warnings.length > 0 ||
        classify(args[0]!, scope, this.access, operand?.found).kind === 'changed')
    const by = located && causes.independent ? undefined : recv.request
    for (const w of causes?.warnings ?? []) this.warn(w.at, by, w.reason, this.effectOf(args[0]!))
    const reason = (what: string): string => `${what}: an embed it names is not seen`
    const differs = (what: string): string => `${what} may differ from what is written`
    const warn = (node: Node, what: string): void => this.warn(node, recv.request, reason(what))
    const ifEmbedding = (node: Node, what: string): void => {
      if (recv.request) this.evidence.push({ node, request: recv.request, reason: reason(what) })
    }
    if (read) {
      const { spread, options, ref } = read
      if (spread) warn(spread, 'a spread may hold the referencedTable option or move it')
      else if (options && !this.refStable(read, scope)) {
        warn(options, differs('the referencedTable option'))
      }
      // the column of an order is a cause of its own beside its options: each warns where it is written (conf69 F12)
      if (
        name === 'order' &&
        args[0] &&
        args[0].type !== 'SpreadElement' &&
        classify(args[0], scope, this.access, operand?.found).kind === 'changed'
      ) {
        // the consumer keeps the embedded row only if the order entry for this column removes none (`OrderFacts`); a root
        // order is no filter, but the consumer looks up the entry of the column it sees (`channels(id)` is an embed's
        // column): the column it is planned for is the one written, which the object that something else holds may have
        // changed
        this.warn(
          args[0],
          by,
          `the column of \`order\` may differ from what is written: it is read out of an object that something else holds, and the consumer ${
            'tables' in ref && ref.tables.length > 0
              ? 'keeps the embedded rows on it'
              : 'looks up the order entry of the column it sees'
          }`
        )
      }
    }
    if (NARROWING_METHODS.has(name) && args[0]?.type !== 'SpreadElement') {
      // the operands the consumer's fact is made of (`NotNullFact`, `EqFact`, `ColFact`): the value of `eq`, `in` and
      // `is` (the elements of a list), the operator and the value of `not`; the other filters narrow nothing
      // (the operands the call reads are the first one or two after the column; after a spread no position is known, so
      // every written operand that follows is inspected)
      let spread = false
      for (const [i, operand] of args.slice(1).entries()) {
        if (i >= (name === 'not' ? 2 : 1) && !spread) break
        // a spread stands for operands the scanner does not read, and none after it is where it is written: what it
        // spreads is graded as a value is, so one read out of an object that something else holds warns at the
        // spread. The loop goes on past a quiet spread, since a later operand may be held, and ends at the first
        // warning (precision loss: a spread of a value nothing holds is quiet, though it may stand for any number of
        // operands, so an operand written after it is inspected wherever it falls and may not be the one the call reads)
        const spreads = operand.type === 'SpreadElement'
        if (spreads) spread = true
        const {
          kind,
          node,
          scope: s,
        } = classify(spreads ? operand.argument : operand, scope, this.access)
        const parts = node.type === 'ArrayExpression' ? (node.elements as (Node | null)[]) : []
        const held =
          kind === 'changed' ||
          parts.some(
            (e) =>
              e &&
              classify(e.type === 'SpreadElement' ? e.argument : e, s, this.access).kind ===
                'changed'
          )
        if (held) {
          this.warn(
            operand,
            recv.request,
            `the ${name === 'not' && i === 0 ? 'operator' : 'value'} of \`${name}\` may differ from what is written: it is read out of an object that something else holds, and the consumer narrows on it`
          )
        }
        if (held) break
      }
    }
    if (name !== 'order' && COLUMN_METHOD_SET.has(name) && args[0]) {
      // a spread in the place of the column stands for any number of values, the column among them or not: a warning
      // of its own, which an embedding select does not decide (precision loss: a tuple the scanner could read warns too)
      if (args[0].type === 'SpreadElement') warn(args[0], 'a spread may hold the column or move it')
      else if (classify(args[0], scope, this.access, operand?.found).kind === 'changed') {
        // the consumer looks up the column it sees, and narrows on it for some filters, wherever the select has an embed
        // or not: the column it is planned for is the one written, which the object that something else holds may have
        // changed
        this.warn(
          args[0],
          by,
          `the column of \`${name}\` may differ from what is written: it is read out of an object that something else holds, and the consumer looks up the column it sees`
        )
      } else if (provenString(args[0], scope, this.access, operand?.found) === undefined) {
        ifEmbedding(args[0], differs(`the column of \`${name}\``))
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      const sent = this.matchEvidence(args[0], scope, operand?.found)
      if (!sent.stable) this.warn(args[0], by, reason(differs('the object of `match`')))
      else if (!sent.constant) ifEmbedding(args[0], differs('a key of `match`'))
    }
  }

  /**
   * The warnings that depend on the whole file, decided before any finding is graded (the findings give way to the
   * warnings): the evidence that warns only where a select of the request may name an embed, now that every select of
   * the request has been seen (`apply`), and the defaults of a destructuring that read what its initializer touched.
   */
  private decideWarnings(): void {
    for (const { node, request, reason } of this.evidence) {
      if (this.embedding.has(request)) this.warn(node, request, reason)
    }
    for (const { call, request, widening } of this.uncertain) {
      if (!this.traced(call)) continue
      this.warn(
        widening.uncertain!,
        request,
        `${widening.reason}, but only ${widening.condition ?? 'where a value the scanner does not see is not `undefined`'}: whether the builder keeps its old type is not seen`,
        this.effectOf(call)
      )
    }
    for (const { pattern, init, scope } of this.destructurings) {
      const touched = new Set(this.readsIn(init, scope).map((r) => r.request))
      for (const read of this.defaultsOf(pattern).flatMap((d) => this.readsIn(d, scope))) {
        if (!touched.has(read.request)) continue
        // the initializer runs first: the default reads what it did, which is not the order the code is written in
        this.warn(
          read.node,
          read.request,
          `\`${read.node.name}\` is read by a default of a pattern whose initializer touches its request: the initializer runs before the default, so what it did to the request is not seen where the default reads it`,
          init.end
        )
      }
    }
  }

  /**
   * The default values of a destructuring pattern, at any depth. Precision loss: a default that does not run (the value
   * is there) counts, and so does a function parameter's default, which `destructurings` never holds.
   */
  private defaultsOf(pattern: Node): Node[] {
    switch (pattern.type) {
      case 'AssignmentPattern':
        return [pattern.right as Node, ...this.defaultsOf(pattern.left as Node)]
      case 'ArrayPattern':
        return (pattern.elements as (Node | null)[]).flatMap((e) => (e ? this.defaultsOf(e) : []))
      case 'ObjectPattern':
        return (pattern.properties as Node[]).flatMap((p) =>
          this.defaultsOf(p.type === 'Property' ? (p.value as Node) : p)
        )
      case 'RestElement':
        return this.defaultsOf(pattern.argument as Node)
      default:
        return []
    }
  }

  /**
   * The builder variables an expression reads that hold a traced request, with that request. A nested function does not
   * run where it is written and is not read.
   */
  private readsIn(node: Node, scope: Scope): { node: Node; request: Node }[] {
    if (CONTAINERS.has(node.type)) return []
    if (node.type === 'Identifier') {
      if (!isReference(node, this.parents.get(node))) return []
      const { request } = this.chainOf(node, scope)
      return request ? [{ node, request }] : []
    }
    return (visitorKeys[node.type] ?? []).flatMap((key) => {
      const child = node[key] as unknown
      return (Array.isArray(child) ? child : [child])
        .filter(isNode)
        .flatMap((c) => this.readsIn(c, scope))
    })
  }

  /**
   * A call on a request that a traced `const` holds, which changes it in place and whose result is not dropped here
   * (that is `checkDiscarded`'s): the result is used elsewhere, but every variable that holds the request keeps the
   * type it had, unless the call is in its own chain. The request is identified by the call that created it
   * (`Chain.request`), so a change made through an alias is a change of the variable it aliases, and the other way
   * round, whichever of them was declared first. A later use of such a variable is reported at `useOfChanged`; what
   * runs while an earlier use still holds the request, which source order does not show, at `checkPending`. A request
   * created in the receiver itself is held by no one yet. The transition from a bare `from()` builder to its first
   * select or mutation is such a creation, so a change made to that new request does not reach the bare builder.
   * Only a change the allowlist reads is noted (`traced`): one made where the builder has already escaped (an
   * alternative of a `?:` or `&&`, the value of a sequence) is a warning there, and no use is compared with it. A use of
   * a variable is collected here too, to be graded with the changes in hand and the warnings known (`checkUses`).
   */
  private noteChange(node: Node, scope: Scope): void {
    if (node.type === 'Identifier') {
      const binding =
        isReference(node, this.parents.get(node)) && scope.resolve(node.name as string)
      if (binding && binding.init && !binding.annotated) this.uses.push({ node, scope })
      return
    }
    if (node.type !== 'CallExpression' || this.discarded.has(node)) return
    const callee = unwrapReceiver(node.callee as Node)
    const name = memberName(callee)
    if (!name || RESULT_METHODS.has(name)) return
    const receiver = unwrapReceiver(callee.object as Node)
    const { request } = this.chainOf(receiver, scope)
    if (!request || createdIn(receiver, request)) return
    const widening = this.discardedWidening(name, node.arguments as Node[], scope, receiver)
    if (widening?.uncertain) this.uncertain.push({ call: node, request, widening })
    if (!widening || widening.uncertain || !this.traced(node)) return
    const list = this.changes.get(request) ?? []
    this.changes.set(request, list)
    list.push({ ...widening, call: node })
  }

  /**
   * The outermost expression of the builder chain `node` is in (`q.eq(...).limit(1)` for `q`), through the wrappers
   * that change nothing and the calls of builder methods: the value that goes where the code uses the builder. A call
   * of a result method (`then`) is not part of it, it is a promise of a result.
   */
  private chainTop(node: Node): Node {
    let top = node
    for (;;) {
      const parent = this.parents.get(top)
      if (parent && TRANSPARENT.has(parent.type)) {
        top = parent
        continue
      }
      const call =
        parent?.type === 'MemberExpression' && parent.object === top
          ? this.parents.get(parent)
          : undefined
      const name =
        call?.type === 'CallExpression' && call.callee === parent ? memberName(parent!) : undefined
      if (!call || !name || !BUILDER_METHODS.has(name) || RESULT_METHODS.has(name)) return top
      top = call
    }
  }

  /**
   * Whether the allowlist reads where the builder of `node` goes (`escapeContext`), not only where `node` is in it. With
   * the `request` it is a use of, also whether the request has not warned at or before the effect position of `node`
   * (`effectOf`), or `at`, for any cause (`warn`): a warned request is not traced further. Ask it only once the walk is
   * over, which is when every warning is known.
   */
  private traced(node: Node, request?: Node, at = this.effectOf(node)): boolean {
    return this.escapeContext(this.chainTop(node)) === undefined && this.unwarned(request, at)
  }

  /**
   * `Promise.all([q.throwOnError(), await q.limit(0)])`, `[q, void q.limit(0)]`, `q.throwOnError().retry((await
   * q.limit(0)).error !== null)`: a builder is held, unconsumed, while the code that follows it is evaluated, and what
   * is evaluated meanwhile can reach its request: the inputs of a combinator are built before any is sent (a thenable's
   * `then` is called from a queued job), and a receiver is evaluated before its arguments. A use of a traced request
   * holds it (`pendingWindow`) in a position the allowlist reads. A call evaluated meanwhile that changes the request
   * unconditionally, whatever it is wrapped in (`await`, `void`, another combinator), leaves the held builder with its
   * old type: a `discarded-widening`. Whatever else runs meanwhile is not followed, and is an `escaped-builder` warning at
   * the builder, even next to such a finding: an `await` or `yield` (other code runs), and a call of a method on the
   * request that is not such a change (a change under a condition, one that changes nothing). Precision losses: the
   * warning does not depend on the findings because the generator may drop them (`answerOf`), so a suspension
   * warns though only code that already warns could use the request (a captured or escaped use); a callback that runs
   * at once (`(() => …)()`) is not read, like any nested function. A default value and the arguments of an optional
   * call are conditional (`isBranch`): a change there is no finding, only the warning for a call on the request.
   */
  private checkPending(): void {
    for (const { use, scope, request } of this.holds) {
      const { top, window } = this.pendingWindow(use)
      // eligible where the allowlist reads the use and the request has not warned before it; each change is compared with
      // the warnings at its own effect position (`scanPending`): a call that warns later in the window, such as the
      // enclosing `setHeader`, does not end what an earlier one in it did
      if (
        window.length === 0 ||
        this.escapeContext(this.chainTop(top)) !== undefined ||
        !this.unwarned(request, this.effectOf(use))
      ) {
        continue
      }
      const seen = { suspends: false, touches: false }
      const changes: { call: Node; widening: Widening }[] = []
      for (const node of window) this.scanPending(node, scope, request, false, seen, changes)
      for (const { call, widening } of changes) {
        this.addCoverage(
          'discarded-widening',
          this.locateCall(call),
          `${widening.reason}: it is evaluated while an earlier use holds the request, so that builder keeps its old type`,
          { rpc: widening.rpc, partial: widening.partial, request, at: this.effectOf(call) }
        )
      }
      // a window that is past the warning of its request is not warned about again
      if ((!seen.suspends && !seen.touches) || !this.traced(top, request)) continue
      const names = this.chainOf(use, scope).root?.names?.join(' | ')
      this.addCoverage(
        'escaped-builder',
        this.locateNode(top),
        `a builder for ${names} is held while code runs that may suspend or reach its request: what runs meanwhile is not seen`
      )
    }
  }

  /**
   * The builder `use` is in, as the expression the code uses (`top`), and what is evaluated before that is consumed:
   * the arguments of the calls that follow `use` in its chain, and, for an input of a combinator, the inputs after it
   * and the arguments of the `.then(f)` / `.catch(f)` / `.finally(f)` calls of the combinator's promise, which run
   * before the combinator sends its inputs. A result method on the chain consumes it: its own arguments are the last.
   */
  private pendingWindow(use: Node): { top: Node; window: Node[] } {
    const window: Node[] = []
    let top = use
    for (;;) {
      const parent = this.parents.get(top)
      if (parent && TRANSPARENT.has(parent.type)) {
        top = parent
        continue
      }
      const call =
        parent?.type === 'MemberExpression' && parent.object === top
          ? this.parents.get(parent)
          : undefined
      const name =
        call?.type === 'CallExpression' && call.callee === parent ? memberName(parent!) : undefined
      if (!call || !name || !BUILDER_METHODS.has(name)) break
      window.push(...(call.arguments as Node[]))
      if (RESULT_METHODS.has(name)) return { top, window }
      top = call
    }
    const array = this.parents.get(top)
    const combinator = array?.type === 'ArrayExpression' ? this.combinatorOf(array) : undefined
    if (!array || !combinator) return { top, window }
    const inputs = array.elements as (Node | null)[]
    window.push(...inputs.slice(inputs.indexOf(top) + 1).filter((input): input is Node => !!input))
    for (let promise = combinator; ; ) {
      // the wrappers that change nothing (`!`, `as`, parentheses) between two hops of the promise's chain, as in `isSettled`
      let child = promise
      let parent = this.parents.get(child)
      while (parent && TRANSPARENT.has(parent.type)) {
        child = parent
        parent = this.parents.get(child)
      }
      const call =
        parent?.type === 'MemberExpression' && parent.object === child
          ? this.parents.get(parent)
          : undefined
      if (!call || call.type !== 'CallExpression' || call.callee !== parent) break
      if (!RESULT_METHODS.has(memberName(parent!) ?? '')) break
      window.push(...(call.arguments as Node[]))
      promise = call
    }
    return { top, window }
  }

  /**
   * Reads what runs in `node` (a nested function does not run here) for `checkPending`: whether it suspends, whether
   * it calls a method on the `request` that is not a reported change (a touch), and the calls that change it
   * unconditionally where the allowlist reads them, which are reported. A condition is a branch (`isBranch`).
   */
  private scanPending(
    node: Node,
    scope: Scope,
    request: Node,
    conditional: boolean,
    seen: { suspends: boolean; touches: boolean },
    changes: { call: Node; widening: Widening }[]
  ): void {
    if (CONTAINERS.has(node.type)) return
    if (node.type === 'AwaitExpression' || node.type === 'YieldExpression') seen.suspends = true
    if (node.type === 'CallExpression') {
      const callee = unwrapReceiver(node.callee as Node)
      const name = memberName(callee)
      const receiver =
        name && BUILDER_METHODS.has(name) ? unwrapReceiver(callee.object as Node) : undefined
      if (name && receiver && this.chainOf(receiver, scope).request === request) {
        const widening = RESULT_METHODS.has(name)
          ? undefined
          : this.discardedWidening(name, node.arguments as Node[], scope, receiver)
        if (widening && !widening.uncertain && !conditional && this.traced(node, request)) {
          changes.push({ call: node, widening })
        } else {
          seen.touches = true
        }
      }
    }
    for (const key of visitorKeys[node.type] ?? []) {
      const child = node[key] as unknown
      for (const c of Array.isArray(child) ? child : [child]) {
        if (isNode(c)) {
          this.scanPending(c, scope, request, conditional || isBranch(node, c), seen, changes)
        }
      }
    }
  }

  /**
   * A use of a builder variable after a call changed its request in place, wherever the result of that call went
   * (`const a = q.eq(...)`, `await q.eq(...)`, an input of a combinator) and through whichever variable: the use has the
   * type the variable had, which reads the calls of its own chain only (`reflects`). The change and the use are read
   * only where the allowlist reads them (`traced`): a conflict that only alternatives which already escaped bring
   * together (`cond ? q.limit(0) : q`, `cond && q`) is the warning at each of them, not a failure, and a request that
   * warned at or before the use is not compared with it (`traced`). A failure only when the change comes before the use
   * on every path, as far as the syntax shows (`dominates`); a change that may not have run (an `if`, a `?:`, the right
   * of a `&&`, an argument of an optional call, a default value, the block of a `try` (an earlier throw skips it), a
   * `catch`, a loop, a function) is an `escaped-builder` warning at the use. Precision losses: any later use counts,
   * harmless calls included (a second `q.eq(...)`), and so does one in a callback or a loop, which the scanner reads in
   * source order only; a change in a branch warns though the branch may return before the use, and so does a change
   * in a `try` block that cannot throw.
   */
  private checkUses(): void {
    if (this.changes.size === 0) return
    // collected in source order: a warning at one use is known to the uses after it
    for (const { node, scope } of this.uses) this.useOfChanged(node, scope)
  }

  private useOfChanged(node: Node, scope: Scope): void {
    const binding = scope.resolve(node.name as string)!
    const { request } = this.chainOf(node, scope)
    if (!request || !this.traced(node, request)) return
    const stale = this.changes
      .get(request)
      ?.filter(
        (c) =>
          this.effectOf(c.call) <= this.effectOf(node) &&
          !this.reflects(binding.init!, binding.scope, c.call)
      )
    if (!stale?.length) return
    const sure = stale.filter((c) => this.dominates(c.call, node))
    if (sure.length > 0) {
      // a call is known only when every change names its own: one that changes the shape fails whatever it returns
      const rpc = sure.every((c) => c.rpc)
        ? [...new Map(sure.flatMap((c) => c.rpc!).map((t) => [JSON.stringify(t), t])).values()]
        : undefined
      this.addCoverage(
        'discarded-widening',
        this.locateNode(node),
        `\`${node.name}\` is used after a call changed it in place (${sure[0]!.reason}): it keeps its old type`,
        {
          rpc,
          partial: sure.every((c) => c.partial) || undefined,
          request,
          at: this.effectOf(node),
        }
      )
    }
    const unsure = stale.find((c) => !sure.includes(c))
    if (unsure) {
      this.warn(
        node,
        request,
        `\`${node.name}\` is used after a call in a branch it is not in changed it in place (${unsure.reason}): whether it keeps its old type is not seen`
      )
    }
  }

  /**
   * Whether `call` runs before `use` on every path to it, as far as the syntax shows: it is in no branch (`isBranch`)
   * below the lowest common ancestor of the two, or of that ancestor itself that the use is not in.
   */
  private dominates(call: Node, use: Node): boolean {
    const above = new Set<Node>()
    for (let n = this.parents.get(use); n; n = this.parents.get(n)) above.add(n)
    for (
      let child = call, parent = this.parents.get(call);
      parent;
      child = parent, parent = this.parents.get(parent)
    ) {
      if (isBranch(parent, child)) return false
      if (above.has(parent)) return true
    }
    return true
  }

  /** Whether `call` is in the chain a variable was made by (through the variables it aliases): its type reads that call. */
  private reflects(expression: Node, scope: Scope, call: Node): boolean {
    const e = unwrapReceiver(expression)
    if (e.type === 'Identifier') {
      const b = scope.resolve(e.name)
      if (!b?.init || b.annotated || this.aliasing.has(b.init)) return false
      this.aliasing.add(b.init)
      try {
        return this.reflects(b.init, b.scope, call)
      } finally {
        this.aliasing.delete(b.init)
      }
    }
    if (e.type !== 'CallExpression') return false
    if (e === call) return true
    const callee = unwrapReceiver(e.callee as Node)
    return callee.type === 'MemberExpression' && this.reflects(callee.object as Node, scope, call)
  }

  // -------------------------------------------------------------- recording
  private handleCall(call: Node, scope: Scope): void {
    const callee = unwrapReceiver(call.callee as Node)
    const name = memberName(callee)
    if (!name) return
    const args = call.arguments as Node[]
    const recv = () => this.chainOf(callee.object as Node, scope)
    if (call.typeArguments != null) this.checkTypeArguments(call, name, args, scope)
    switch (name) {
      case 'schema': {
        // the schemas `apply` discovered for the call
        if (args[0] && this.chainOf(call, scope).schemas === 'unresolved') {
          this.unresolvedUse('schema', args[0], scope)
        }
        return
      }
      case 'from':
      case 'rpc': {
        const after = this.chainOf(call, scope)
        const root = after.root
        if (!root || (after === EMPTY && !args[0]) || !this.isBuilderUse(call)) return
        if (!root.names) {
          this.unresolvedUse(name === 'from' ? 'relation' : 'function', args[0], scope)
          return
        }
        for (const n of root.names) this.useName(root.type, n, after.schemas)
        if (root.type === 'function') {
          // the select the call has until `.select()` sets another: counted like one written out
          const at = this.locateCall(call)
          const targets = this.targets(after)
          const parts = [
            ['relations or functions', targets.length],
            ...this.schemaFactor(after),
          ] as const
          if (
            !this.withinBudget('unresolved-select', at, parts, after.request, this.effectOf(call))
          )
            return
          for (const target of targets) this.addSelect(target, '*', at)
        }
        return
      }
      case 'insert':
      case 'upsert':
      case 'update':
      case 'delete': {
        const root = recv().root
        if (root?.type === 'relation' && root.names) {
          for (const n of root.names) this.useName('relation', n, recv().schemas, 'w')
        }
        return
      }
      case 'select':
        return this.recordSelect(call, args, recv(), scope)
      default:
        if (
          COLUMN_METHOD_SET.has(name) ||
          MATCH_METHOD_SET.has(name) ||
          REFERENCED_TABLE_METHOD_SET.has(name)
        ) {
          const operand = this.operandOf(name, args, scope)
          const ref = this.refOf(name, args, scope)
          this.checkEvidence(name, args, recv(), scope, operand, ref)
          this.recordOperands(name, args, recv(), scope, operand, ref)
        } else if (name === 'explain') {
          this.checkExplain(args[0], recv(), scope)
        }
    }
  }

  /**
   * The options of `explain` that change the response, a `format` that may change between a JSON plan and text: the
   * consumer types the body from the `format` the options type names (none: text), where the SDK sends the one the object
   * holds, so a container whose type does not name it may carry another. The positive evidence that it cannot is a bag
   * the scanner reads whole: none (`provenUndefined`), or a plain object literal (`plainContainer`: a `const` of one, a
   * member's) whose `format` is written or absent and not held. Anything else may conceal one and warns (`warn`: the
   * verdict depends on the missing evidence): a bag the scanner does not see (a parameter, a call result), a spread or a
   * computed key that is not written (it may write `format`), a held bag, a format read out of a held object. The other flags change the
   * contents of the plan only. Precision loss: a bag whose declared type names the format warns as any other.
   */
  private checkExplain(options: Node | undefined, recv: Chain, scope: Scope): void {
    if (!options || !recv.request || scope.file !== this.fileName) return
    if (provenUndefined(options, scope, this.access)) return
    const bag = classify(options, scope, this.access, discover(options, scope))
    // the format is read from what the container writes, whether or not the container proves its properties (a bag that a
    // member reaches, a key an alias names): evidence that it is held does not depend on the proof
    const read = propertyRead(options, 'format')
    const format = discover(read, scope)
    // what a template substitution of it loses or reads through a key that may name more is lost too (`stringsOf`)
    const strings = stringsOf(format)
    // one evidence rule for a format that is absent and for one that is present: the container is plain data whose keys
    // are all written (`plainContainer`), since the consumer's type names a `format` only from a written key (a computed key
    // a constant or a member names is an index signature, which a spread beside an explicit property drops) and an accessor
    // or a prototype may write one its text does not show. Precision loss: a container with a method, or a key that a
    // constant names, warns though it resolves
    const held =
      bag.kind === 'changed' ||
      strings.lost ||
      strings.gaps.some(explainedGap) ||
      format.alternatives.some((a) => !a.absent && a.node === read) ||
      !plainContainer(options, scope) ||
      classify(read, scope, this.access, format).kind === 'changed'
    if (held) {
      this.warn(
        options,
        recv.request,
        optionsReason(
          '`explain`',
          'the format of the plan is not seen, and the consumer types the body from it'
        )
      )
    }
  }

  /** A `.from()` / `.rpc()` whose result is used as something other than a builder (`.from(x).pipe(...)`) is not one. */
  /**
   * Whether `node` is consumed as a request, through what is transparent: awaited (`await qs[key]`), or the receiver of
   * a builder or result method (`qs[key].select(...)`, `qs[key].then(...)`), conf69 F6
   */
  private consumesBuilder(node: Node): boolean {
    let child = node
    let parent = this.parents.get(child)
    while (parent && TRANSPARENT.has(parent.type)) {
      child = parent
      parent = this.parents.get(child)
    }
    if (parent?.type === 'AwaitExpression') return true
    // the initializer of an alias is consumed where the alias is (`chainOf`); precision loss: only the use being
    // followed is read, not every use of the alias
    if (parent?.type === 'VariableDeclarator' && parent.init === child) return this.consumedAlias
    if (parent?.type !== 'MemberExpression' || parent.object !== child) return false
    const used = memberName(parent)
    return used !== undefined && (BUILDER_METHODS.has(used) || RESULT_METHODS.has(used))
  }

  private isBuilderUse(call: Node): boolean {
    let child = call
    let parent = this.parents.get(child)
    while (parent && TRANSPARENT.has(parent.type)) {
      child = parent
      parent = this.parents.get(child)
    }
    if (parent?.type !== 'MemberExpression' || parent.object !== child) return true
    const used = memberName(parent)
    return used === undefined || BUILDER_METHODS.has(used)
  }

  private useName(
    type: 'relation' | 'function',
    name: string,
    schemas: Chain['schemas'],
    kind: 'r' | 'w' = 'r'
  ): void {
    const map = type === 'relation' ? this.relations : this.functions
    let use = map.get(name)
    if (!use) {
      use = { schemas: new Set(), kinds: new Set() }
      map.set(name, use)
    }
    if (type === 'relation') use.kinds.add(kind)
    const scope = this.scopeOf(schemas)
    if (scope === 'exposed') use.schemas = 'exposed'
    else if (use.schemas !== 'exposed') for (const s of scope) use.schemas.add(s)
  }

  private addSelect(target: PlanTarget, select: string, location: SourceLocation): void {
    const request: SelectRequest = { target, select, locations: [] }
    const key = selectRequestKey(request)
    const existing = this.acc.selects.get(key) ?? request
    this.acc.selects.set(key, existing)
    mergeLocations(existing.locations, location)
  }

  private addOperand(
    target: PlanTarget,
    select: string,
    operand: string,
    via: OperandRequest['via'],
    location: SourceLocation,
    table?: string
  ): void {
    const request: OperandRequest = {
      target,
      select,
      operand,
      via,
      ...(table === undefined ? {} : { table }),
      locations: [],
    }
    const key = operandRequestKey(request)
    const existing = this.acc.operands.get(key) ?? request
    this.acc.operands.set(key, existing)
    mergeLocations(existing.locations, location)
  }

  /** Each of a call's targets is planned in every schema the chain names: one more factor once there are several */
  private schemaFactor(chain: Chain): readonly (readonly [string, number])[] {
    const schemas = this.scopeOf(chain.schemas)
    return Array.isArray(schemas) && schemas.length > 1 ? [['schemas', schemas.length]] : []
  }

  /**
   * Whether a call that plans every combination of `parts` (alternatives of each kind) stays within
   * `MAX_CALL_REQUESTS`. When it does not, nothing is planned for it: it is reported at `at` instead, taking effect at
   * `effect` on `request` like any other unresolved coverage of it (`reportUnresolved`).
   */
  private withinBudget(
    kind: 'unresolved-select' | 'unresolved-operand',
    at: SourceLocation,
    parts: readonly (readonly [string, number])[],
    request: Node | undefined,
    effect: number
  ): boolean {
    const total = parts.reduce((n, [, count]) => n * count, 1)
    if (total <= MAX_CALL_REQUESTS) return true
    const product = parts.map(([what, count]) => `${count} ${what}`).join(' x ')
    this.unresolved.push({
      kind,
      request,
      location: at,
      at: effect,
      reason: `the alternatives multiply to ${total} requests (${product}), more than ${MAX_CALL_REQUESTS}`,
    })
    return false
  }

  /** The one discovery of a select argument (`selectValues`), made once whichever reader asks first. */
  private selection(arg: Node, scope: Scope): Selection {
    const cached = this.selections.get(arg)
    if (cached) return cached
    const selection = selectValues(arg, scope, this.access)
    this.selections.set(arg, selection)
    return selection
  }

  private recordSelect(call: Node, args: Node[], recv: Chain, scope: Scope): void {
    const arg = args[0]
    const walk = arg ? this.selection(arg, scope) : undefined
    const c = walk?.classified
    const bare = !c || (c.kind === 'literal' && isUndefinedLiteral(c.node, c.scope))
    const values = walk ? walk.values : ['*']
    const at = bare ? this.locateCall(call) : this.locateNode(arg!)
    const root = recv.root
    // a select that creates its request (a bare relation builder) is that request's call, as the chain takes it
    // (`apply`): what the request warned about before it (a held name) is graded against what this select records
    const request = recv.request ?? (root ? call : undefined)
    if (root?.names) {
      if (!values) return this.unresolvedSelect(request, arg!, scope)
      // the candidates are planned; a selection they may not be is unresolved unless the request warns (`apply`)
      if (walk && !walk.complete) this.unresolvedSelect(request, arg!, scope)
      const targets = this.targets(recv)
      const parts = [
        ['relations or functions', targets.length],
        ...this.schemaFactor(recv),
        ['selects', values.length],
      ] as const
      if (!this.withinBudget('unresolved-select', at, parts, request, at.start)) return
      for (const target of targets) {
        for (const select of values) this.addSelect(target, select, at)
      }
    } else if (!values) {
      if (root) this.unresolvedSelect(request, arg!, scope)
    } else {
      for (const select of values) {
        if (select === '*') continue
        this.unconnected.push({ select, location: at })
        // a builder whose relation does not resolve is reported where the relation is, not twice
        if (!root) {
          this.addCoverage(
            'unconnected-select',
            at,
            'the builder is not traced to a relation or function'
          )
        }
      }
    }
  }

  /**
   * A select or an operand that does not resolve, at `node` (an argument: known once it is evaluated): a failure, unless
   * its request warned at or before it (`reportUnresolved`). A request that warned there has the warning for it, the
   * one that came from the same evidence included; one that never did keeps the failure of its own.
   */
  private unresolvedOperand(request: Node | undefined, node: Node, reason: string): void {
    this.unresolved.push({
      kind: 'unresolved-operand',
      request,
      location: this.locateNode(node),
      at: this.effectOf(node),
      reason,
    })
  }

  private unresolvedSelect(request: Node | undefined, node: Node, scope: Scope): void {
    this.unresolved.push({
      kind: 'unresolved-select',
      request,
      location: this.locateNode(node),
      at: this.effectOf(node),
      reason: explainUnresolved(node, scope),
    })
  }

  /**
   * What did not resolve, and what the expansion budget refused, where its request has not warned at or before it. The
   * generator grades the entries by the same request and effect position (`CoverageEntry.request`).
   */
  private reportUnresolved(): void {
    for (const { kind, request, location, at, reason } of this.unresolved) {
      if (this.unwarned(request, at)) {
        this.addCoverage(kind, location, reason, { ...(request ? { request } : {}), at })
      }
    }
  }

  private recordOperands(
    name: string,
    args: Node[],
    recv: Chain,
    scope: Scope,
    operand: Operand | undefined,
    read: RefRead | undefined
  ): void {
    const targets = this.targets(recv)
    if (targets.length === 0 || !recv.select) return
    const candidates: {
      operand: string
      via: OperandRequest['via']
      at: SourceLocation
      table?: string
    }[] = []

    const ref: RefTable = read?.ref ?? { none: true }
    if (read) {
      const { spread, options } = read
      if ('tables' in ref) {
        const at = this.locateNode(options!)
        for (const t of ref.tables)
          candidates.push({ operand: `@${t}`, via: 'referencedTable', at })
        if (ref.partial) {
          this.unresolvedOperand(
            recv.request,
            options!,
            'the referencedTable option may name a table the scanner does not see'
          )
        }
      } else if ('unresolved' in ref || 'unknown' in ref) {
        this.unresolvedOperand(
          recv.request,
          (spread ?? options)!,
          'unresolved' in ref
            ? 'the referencedTable option does not resolve to a string'
            : spread
              ? 'a spread may hold the options, which may name a referencedTable'
              : 'the options are not an object literal: they may name a referencedTable'
        )
      }
    }
    // with a referencedTable the column belongs to the embed; unknown options might hold one, so the column stays
    const columnIsRoot = 'tables' in ref ? ref.root : !('unresolved' in ref)
    // the embeds an order's column may belong to, each planned: the consumer checks the one the table narrows to, and
    // leaves a table that stays a union unchecked
    const embeds = name === 'order' && 'tables' in ref ? ref.tables : []
    if (COLUMN_METHOD_SET.has(name) && (columnIsRoot || embeds.length > 0) && args[0]) {
      // every candidate is planned; one that may not be every column is unresolved (`complete`)
      const columns = operand ?? discoverStrings(args[0], scope)
      const at = this.locateNode(args[0])
      const via = name === 'order' ? 'order' : 'column'
      if (!columns.complete) {
        this.unresolvedOperand(recv.request, args[0], explainUnresolved(args[0], scope))
      }
      for (const c of columns.values) {
        if (columnIsRoot) candidates.push({ operand: c, via, at })
        for (const table of embeds) candidates.push({ operand: c, via: 'order', at, table })
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      const at = this.locateNode(args[0])
      const keys = operand ?? { values: [], complete: false }
      if (!keys.complete) {
        this.unresolvedOperand(
          recv.request,
          args[0],
          keys.values.length > 0
            ? 'the object may send a key the scanner does not see: a computed key, a spread or another object'
            : explainUnresolved(args[0], scope)
        )
      }
      for (const c of keys.values) candidates.push({ operand: c, via: 'column', at })
    } else if (name === 'or' && columnIsRoot && args[0]) {
      // the structured form: the column of every condition of the tree. A string records nothing. A column that may
      // name another, or that something else holds, warns where it is written (or at the tree, read out of another
      // module), taking effect where the tree is evaluated for the call; its candidates are planned. A tree whose
      // written value is lost before any column of it is located warns at the tree
      const at = this.locateNode(args[0])
      const effect = this.effectOf(args[0])
      const tree = treeColumns(args[0], scope, this.access)
      for (const column of tree.columns) {
        const changed =
          classify(column.node, column.scope, this.access, column.found).kind === 'changed'
        if (!column.complete || changed) {
          this.warn(
            column.scope.file === this.fileName ? column.node : args[0],
            recv.request,
            changed
              ? 'a column of the tree may differ from what is written: it is read out of an object that something else holds, and the consumer looks up the column it sees'
              : 'a column of the tree may be one the scanner does not see: the ones it finds are planned',
            effect
          )
        }
        for (const c of column.values) candidates.push({ operand: c, via: 'column', at })
      }
      if (tree.lost || tree.held) {
        this.warn(
          tree.cause?.scope.file === this.fileName ? tree.cause.node : args[0],
          recv.request,
          `the tree may hold a condition the scanner does not see: ${tree.lost ? 'a value written into it is lost' : 'it is read out of something else that holds it'}, and the columns it finds are planned`,
          effect
        )
      }
    }

    // `*` holds no embed: on an rpc or a mutation builder it is the select that `.select(q)` has yet to set, which
    // decides the embeds, so the consumer leaves a column of an embed there unchecked (the type reads no entry for it)
    const reads = recv.root?.type === 'relation' && recv.root.method === 'GET'
    const parts = [
      ['relations or functions', targets.length],
      ...this.schemaFactor(recv),
      ['selects', recv.select.length],
      ['columns', candidates.length],
    ] as const
    if (
      candidates[0] &&
      !this.withinBudget(
        'unresolved-operand',
        candidates[0].at,
        parts,
        recv.request,
        candidates[0].at.start
      )
    ) {
      return
    }
    for (const target of targets) {
      for (const select of recv.select) {
        for (const c of candidates) {
          if (c.table !== undefined && !reads && select === '*') continue
          this.addOperand(target, select, c.operand, c.via, c.at, c.table)
        }
      }
    }
  }

  // -------------------------------------------------------------- per-file fallback
  /** Pairs every unconnected select with every relation and function the file names, at most 64. */
  private finishFallbacks(): boolean {
    const selects = new Map<string, SourceLocation[]>()
    for (const u of this.unconnected) {
      const locs = selects.get(u.select) ?? []
      selects.set(u.select, locs)
      mergeLocations(locs, u.location)
    }
    const targets: FallbackPair['target'][] = [
      ...[...this.relations.keys()].sort().map((name) => ({
        kind: 'relation' as const,
        name,
        kinds: [...this.relations.get(name)!.kinds].sort(),
      })),
      ...[...this.functions.keys()].sort().map((name) => ({ kind: 'function' as const, name })),
    ]
    let count = 0
    let truncated = false
    for (const select of [...selects.keys()].sort()) {
      if (targets.length > 0) {
        for (const location of selects.get(select)!) {
          this.addCoverage(
            'speculative-select',
            location,
            `planned against the ${targets.length} relation(s) and function(s) the file names`
          )
        }
      }
      for (const target of targets) {
        if (count === FALLBACK_PAIR_LIMIT) {
          truncated = true
          continue
        }
        count++
        const use = (target.kind === 'relation' ? this.relations : this.functions).get(target.name)!
        const pair: FallbackPair = {
          select,
          target,
          schemas: use.schemas === 'exposed' ? 'exposed' : [...use.schemas].sort(),
          locations: [],
        }
        const key = JSON.stringify([
          select,
          target.kind,
          target.name,
          target.kind === 'relation' ? target.kinds : null,
          scopeKey(pair.schemas),
        ])
        const existing = this.acc.fallbacks.get(key) ?? pair
        this.acc.fallbacks.set(key, existing)
        for (const l of selects.get(select)!) mergeLocations(existing.locations, l)
      }
    }
    return truncated
  }
}

// ---------------------------------------------------------------- entry points
function byKey<T>(items: Iterable<T>, key: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
}

function finish(acc: Accumulator): ScanResult {
  const sortLocations = <T extends { locations: SourceLocation[] }>(items: T[]): T[] => {
    for (const item of items) item.locations.sort(compareLocations)
    return items
  }
  return {
    selects: sortLocations(byKey(acc.selects.values(), selectRequestKey)),
    operands: sortLocations(byKey(acc.operands.values(), operandRequestKey)),
    fallbacks: sortLocations(
      byKey(acc.fallbacks.values(), (f) => JSON.stringify([f.select, f.target, f.schemas]))
    ),
    coverage: [...acc.coverage.values()].sort(
      (a, b) =>
        compareLocations(a.location, b.location) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
    ),
    files: [...acc.files].sort((a, b) => (a.fileName < b.fileName ? -1 : 1)),
  }
}

function scanInto(
  acc: Accumulator,
  graph: ModuleGraph,
  fileName: string,
  options: ScanOptions,
  walked: ReadonlySet<string>
): void {
  new FileScanner(acc, graph, fileName, options, walked).scan()
}

/** Scans one file. Syntax only: nothing is read from disk and nothing is type-checked. */
export function scanSource(
  fileName: string,
  sourceText: string,
  options: ScanOptions = {}
): ScanResult {
  return scanFiles([{ fileName, sourceText }], options)
}

/**
 * Scans several files into one deduplicated result. The result is independent of the order of `files`; a request
 * found in several files lists every location. With `options.modules` the files may import each other and the modules
 * the graph holds: a name, select or builder defined elsewhere resolves through the import.
 */
export function scanFiles(files: Iterable<SourceFile>, options: ScanOptions = {}): ScanResult {
  const acc = new Accumulator()
  const graph = options.modules ?? new ModuleGraph()
  const names: string[] = []
  for (const file of files) {
    graph.add(file.fileName, file.sourceText)
    names.push(file.fileName)
  }
  const walked = new Set(names)
  for (const fileName of names) scanInto(acc, graph, fileName, options, walked)
  return finish(acc)
}
