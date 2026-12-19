import { visitorKeys } from 'oxc-parser'
import { COLUMN_LIST, enterScope, isNode, type Binding, type Scope, type Node } from './ast'
import {
  BUILDER_METHODS,
  COLUMN_METHOD_SET,
  FALLBACK_PAIR_LIMIT,
  MATCH_METHOD_SET,
  MAX_CALL_REQUESTS,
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
  explainUnresolved,
  followConst,
  isUndefinedLiteral,
  objectKeys,
  objectProperty,
  resolveStrings,
  treeColumns,
  unwrapReceiver,
  type Sent,
} from './resolve'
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
type Root =
  | { type: 'relation'; names: string[] | undefined; method: HttpMethod }
  | {
      type: 'function'
      names: string[] | undefined
      keys: string[] | null
      maybe: string[]
      methods: RpcMethod[]
    }

/**
 * What a builder chain looks like at one point, mirroring the builder's type state: the schema (`undefined`: no
 * `.schema()` call, so the default schema; `'unresolved'`: a `.schema()` whose argument does not resolve, so any exposed
 * schema), what `.from()` / `.rpc()` named, and the select the builder carries.
 */
interface Chain {
  schemas: string[] | 'unresolved' | undefined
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
}
/**
 * The select strings an argument stands for. A column list (`.select(['id', 'name'] as const)`, a parameter annotated
 * with a list of literals) selects plain columns of the relation, so it plans like the star: nothing in it names an
 * embed, a cast or a JSON path.
 */
function selectValues(arg: Node | undefined, scope: Scope): string[] | undefined {
  if (!arg || isUndefinedLiteral(arg)) return ['*']
  const { type } = followConst(arg, scope).node
  if (type === 'ArrayExpression' || type === COLUMN_LIST) return ['*']
  return resolveStrings(arg, scope)
}

const EMPTY: Chain = { schemas: undefined, root: undefined, select: ['*'], request: undefined }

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

/** Why a call changes the request of a builder without changing its type; `rpc` as in `CoverageEntry.rpc`. */
interface Widening {
  reason: string
  rpc?: FunctionTarget[]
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
 * changes the method, `count` the response). TypeScript widens a flag that a `const` object holds, or a member of one,
 * to `boolean`, so the strict consumer asks for both methods when the options are read through a `const` (or a member)
 * that is not `as const`, or when the flag is read through a member that is not.
 */
function optionsEvidence(
  options: Node | undefined,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): { methods: RpcMethod[]; unstable: boolean } {
  if (!options || isUndefinedLiteral(options)) return { methods: ['POST'], unstable: false }
  const object = classify(options, scope, readOnce)
  const widenedObject = object.via !== 'inline' && !object.asConst
  const flag = (name: string): boolean[] => {
    const p = objectProperty(options, scope, name)
    if (p === 'absent') return [false]
    if (p === 'unknown') return [true, false]
    const { node, via, asConst } = classify(p.value, p.scope, readOnce)
    if (isUndefinedLiteral(node)) return [false]
    const widened = widenedObject || (via === 'member' && !asConst)
    return node.type === 'Literal' && typeof node.value === 'boolean' && !widened
      ? [node.value]
      : [true, false]
  }
  const written = (name: string): boolean => {
    const p = objectProperty(options, scope, name)
    if (p === 'absent') return true
    if (p === 'unknown') return false
    const { kind, node } = classify(p.value, p.scope, readOnce)
    return kind === 'literal' && (node.type === 'Literal' || isUndefinedLiteral(node))
  }
  const methods = new Set<RpcMethod>()
  for (const head of flag('head')) {
    for (const get of flag('get')) methods.add(head ? 'HEAD' : get ? 'GET' : 'POST')
  }
  return {
    methods: [...methods].sort(),
    unstable:
      argumentKeys(options, scope, readOnce).unstable !== undefined ||
      !written('head') ||
      !written('count'),
  }
}

type RefTable =
  | { none: true }
  | { unknown: true }
  | { unresolved: true }
  | { tables: string[]; root: boolean }

/** The `referencedTable` (or deprecated `foreignTable`) option of a call. */
function refTableOf(options: Node | undefined, scope: Scope): RefTable {
  if (!options || isUndefinedLiteral(options)) return { none: true }
  for (const name of ['referencedTable', 'foreignTable']) {
    const p = objectProperty(options, scope, name, true)
    if (p === 'unknown') return { unknown: true }
    if (p === 'absent' || isUndefinedLiteral(followConst(p.value, p.scope).node)) continue
    const values = resolveStrings(p.value, p.scope)
    if (!values) return { unresolved: true }
    // the runtime prefixes only a truthy table: '' sends the filter unprefixed, to the root
    const tables = values.filter((t) => t !== '')
    if (tables.length === 0) return { none: true }
    return { tables, root: tables.length < values.length }
  }
  return { none: true }
}

/**
 * The string an expression stands for when nothing can change it: a string literal, a template without substitutions,
 * or a `const` bound to one through any chain of `const`s, or a member of an object that nothing else reads
 * (`readOnce`; without it no member is, as the object may have changed). A parameter, a `let`, an annotated `const` or
 * a computed string is not constant. Precision loss: a cast inside a `const`'s initializer (`'a' as string`) ends the
 * chain.
 */
function constantString(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean = () => false
): string | undefined {
  const { kind, node: n } = classify(unwrapReceiver(node), scope, readOnce)
  if (kind !== 'literal') return undefined
  if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : undefined
  const cooked = n.type === 'TemplateLiteral' ? n.quasis[0]?.value?.cooked : undefined
  return n.expressions?.length === 0 && typeof cooked === 'string' ? cooked : undefined
}

// ---------------------------------------------------------------- per-file scan
export class FileScanner {
  private readonly lines: LineIndex
  private readonly memo = new WeakMap<Node, Chain | 'pending'>()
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
   * the offset of that use: what it finds out about the request from there on is no finding (`traced`)
   */
  private readonly warned = new Map<Node, number>()
  /** The changes a dropped chain makes (`checkDiscarded`), graded once the walk has seen every warning (`checkDiscards`) */
  private readonly discards: { call: Node; request: Node | undefined; widening: Widening }[] = []

  constructor(
    private readonly acc: Accumulator,
    private readonly graph: ModuleGraph,
    private readonly fileName: string,
    private readonly options: ScanOptions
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
    this.checkDiscards()
    this.checkPending()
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
    const keys = visitorKeys[node.type]
    if (!keys) return
    for (const key of keys) {
      const child = node[key] as unknown
      if (Array.isArray(child)) {
        for (const c of child) {
          if (isNode(c)) {
            this.parents.set(c, node)
            this.walk(c, scope)
          }
        }
      } else if (isNode(child)) {
        this.parents.set(child, node)
        this.walk(child, scope)
      }
    }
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

  private addCoverage(
    kind: CoverageKind,
    location: SourceLocation,
    reason: string,
    rpc?: FunctionTarget[]
  ): void {
    this.acc.coverage.set(`${kind}|${location.fileName}|${location.start}`, {
      kind,
      location,
      reason,
      ...(rpc ? { rpc } : {}),
    })
  }

  /** A call on a builder whose `what` does not resolve: `node` is the expression that does not. */
  private unresolvedUse(
    what: 'select' | 'relation' | 'function' | 'operand' | 'schema',
    node: Node,
    scope: Scope
  ): void {
    this.addCoverage(`unresolved-${what}`, this.locateNode(node), explainUnresolved(node, scope))
  }

  private scopeOf(schemas: string[] | 'unresolved' | undefined): SchemaScope {
    if (Array.isArray(schemas)) return [...new Set(schemas)].sort()
    const { defaultSchema, exposedSchemas } = this.options
    if (schemas === undefined && defaultSchema !== undefined) return [defaultSchema]
    return exposedSchemas ? [...new Set(exposedSchemas)].sort() : 'exposed'
  }

  // -------------------------------------------------------------- chain evaluation
  private chainOf(expr: Node, scope: Scope): Chain {
    const e = unwrapReceiver(expr)
    if (e.type === 'Identifier') {
      const b = scope.resolve(e.name)
      if (!b?.init || b.annotated || this.aliasing.has(b.init)) return EMPTY
      this.aliasing.add(b.init)
      try {
        return this.chainOf(b.init, b.scope)
      } finally {
        this.aliasing.delete(b.init)
      }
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
        const schemas = args[0] ? (resolveStrings(args[0], scope) ?? 'unresolved') : undefined
        return { ...recv, schemas }
      }
      case 'from': {
        if (!args[0]) return recv
        const names = resolveStrings(args[0], scope)
        return {
          schemas: recv.schemas,
          root: { type: 'relation', names, method: 'GET' },
          select: ['*'],
          request: undefined,
        }
      }
      case 'rpc': {
        if (!args[0]) return recv
        const names = resolveStrings(args[0], scope)
        const a = args[1]
        const readOnce = (b: Binding): boolean => this.readOnce(b)
        const sent: Sent =
          !a || isUndefinedLiteral(a) ? { keys: [], maybe: [] } : argumentKeys(a, scope, readOnce)
        // a spread in the place of the arguments or the options means the options are not where they are written
        const optionsArg = args.slice(1, 3).find((x) => x.type === 'SpreadElement') ?? args[2]
        const options = optionsEvidence(optionsArg, scope, readOnce)
        // an imported builder is followed into another file: its own walk reports what is wrong with it, here
        if (names && scope.file === this.fileName) {
          if (a && (sent.keys === null || sent.unstable)) {
            this.warn(
              sent.unstable ?? a,
              call,
              `the argument object of ${names.join(' | ')} ${sent.keys ? 'may change before the request sends it: the keys it is planned for are the ones it is written with' : 'is not an object literal the scanner reads, or may change before the request sends it: it is planned for every key set the function takes'}`
            )
          }
          if (optionsArg && options.unstable) {
            this.warn(
              optionsArg,
              call,
              `the options of ${names.join(' | ')} may differ from what is written: the method the request is sent with is not seen`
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
            methods: options.methods,
          },
          select: ['*'],
          request: call,
        }
      }
      case 'insert':
      case 'upsert':
      case 'update':
      case 'delete':
        return recv.root?.type === 'relation'
          ? {
              ...recv,
              root: { ...recv.root, method: MUTATION_METHODS[name] },
              select: ['*'],
              request: recv.request ?? call,
            }
          : recv
      case 'select': {
        if (!recv.root) return recv
        const a = args[0]
        const request = recv.request ?? call
        // the head and count of a select change the method and the response of the request, not its builder's type
        const optionsArg = args.slice(0, 2).find((x) => x.type === 'SpreadElement') ?? args[1]
        if (
          optionsArg &&
          recv.root.names &&
          scope.file === this.fileName &&
          optionsEvidence(optionsArg, scope, (b) => this.readOnce(b)).unstable
        ) {
          this.warn(
            optionsArg,
            request,
            `the options of select may differ from what is written: the method and response of the request are not seen`
          )
        }
        return { ...recv, select: selectValues(a, scope), request }
      }
      default:
        return recv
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
    return root.names.flatMap((fn) =>
      root.methods.map(
        (method): FunctionTarget => ({
          kind: 'f',
          schemas,
          function: fn,
          keys: root.keys ? [...root.keys] : null,
          ...(root.maybe.length > 0 ? { maybe: [...root.maybe] } : {}),
          method,
        })
      )
    )
  }

  // -------------------------------------------------------------- reads of a variable
  /** How often the file reads each `const` initializer, through the binding each identifier resolves to (`readOnce`) */
  private reads: Map<Node, number> | undefined

  /**
   * Whether the program reads the variable `binding` once, which is the use being resolved: no other read can change
   * the object it holds before the request that keeps it runs. An exported variable, one another file holds or a
   * binding without an initializer (a default export) is read elsewhere for all this knows. Precision loss: a harmless
   * read (`args.p`, after the request was sent too) counts like any other.
   */
  private readOnce(binding: Binding): boolean {
    if (binding.scope.file !== this.fileName || !binding.init) return false
    if (!this.reads) {
      const reads = new Map<Node, number>()
      const add = (init: Node | undefined, n: number): void => {
        if (init) reads.set(init, (reads.get(init) ?? 0) + n)
      }
      const count = (node: Node, parent: Node, outer: Scope): void => {
        const scope = enterScope(node, outer)
        if (node.type === 'Identifier' && isReference(node, parent)) {
          add(scope.lookup(node.name as string)?.init, 1)
        } else if (
          node.type === 'ExportNamedDeclaration' &&
          node.declaration?.type === 'VariableDeclaration'
        ) {
          for (const d of node.declaration.declarations as Node[])
            add(d.init as Node | undefined, 2)
        }
        for (const key of visitorKeys[node.type] ?? []) {
          const child = node[key] as unknown
          for (const c of Array.isArray(child) ? child : [child])
            if (isNode(c)) count(c, node, scope)
        }
      }
      const { program } = this.graph.module(this.fileName)!
      for (const statement of program.body as Node[]) {
        count(statement, program, this.graph.moduleScope(this.fileName))
      }
      this.reads = reads
    }
    return this.reads.get(binding.init) === 1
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
    } else {
      return
    }
    const chain = this.chainOf(node, scope)
    if (!chain.root?.names) return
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
      `a builder for ${chain.root.names.join(' | ')} is ${how}: what the receiver adds to it is not seen`
    )
  }

  /**
   * An `escaped-builder` warning at `node`, a use of `request` that the scanner does not follow. A warned request is not
   * traced further: what the scanner finds out about it from `node` on is no finding (`traced`).
   */
  private warn(node: Node, request: Node | undefined, reason: string): void {
    this.addCoverage('escaped-builder', this.locateNode(node), reason)
    if (request)
      this.warned.set(request, Math.min(node.start, this.warned.get(request) ?? node.start))
  }

  /**
   * `setHeader` with a header the response depends on (`RESPONSE_HEADERS`), or with a name that is not a constant
   * string (`constantString`: it may be one of them). The builder's type keeps the one it had while the response changes
   * (`csv()` does it through `Accept`). Any other constant header (a tracing id, an authorization) does not change what
   * the response is. Precision loss: a name held in an object, a parameter, a `let` or an annotated `const` warns though
   * it may be a harmless header.
   */
  private responseHeader(call: Node, scope: Scope): string | undefined {
    if (memberName(unwrapReceiver(call.callee as Node)) !== 'setHeader') return undefined
    const name = call.arguments[0] as Node | undefined
    const constant = name && constantString(name, scope)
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
        this.discards.push({ call, request: this.chainOf(receiver, scope).request, widening })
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
        widening.rpc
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
   */
  private discardedWidening(
    name: string,
    args: Node[],
    scope: Scope,
    receiver: Node
  ): Widening | undefined {
    // evidence that may differ from what is written (an option, a column or a `match` object that is not stable) is a
    // warning (`checkEvidence`), never a finding
    if (REFERENCED_TABLE_METHOD_SET.has(name)) {
      const options = args[OPTIONS_ARG_INDEX[name as ReferencedTableMethod]]
      if (options && !this.tableStable(options, scope)) return undefined
      const ref = refTableOf(options, scope)
      if ('tables' in ref) {
        return {
          reason: `\`${name}\` with referencedTable changes the request, not the builder's type`,
        }
      }
    }
    if (name !== 'order' && COLUMN_METHOD_SET.has(name) && args[0]) {
      const column = constantString(args[0], scope)
      if (column !== undefined && onEmbed(column)) {
        return {
          reason: `a filter on an embed (\`${column}\`) changes the request, not the builder's type`,
        }
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      // `match` drops a property whose value is `undefined`, so what it sends is the keys `argumentKeys` reads; one that
      // sends nothing is no change at all, but only where nothing may have changed the object before the call. A
      // change after it does not matter, which the count of reads does not tell: an object read again is unstable, and
      // so a warning, not a finding either way. Precision loss: a value that is not literally `undefined` may still be.
      const sent = this.matchEvidence(args[0], scope)
      if (!sent.stable) return undefined
      if (!sent.constant) {
        // a computed key that is not a constant may name an embed's column: a warning where the select has one
        // (`checkEvidence`); where it has none the call is an ordinary filter of its root, which an rpc one reports below
        if (this.mayEmbed(this.chainOf(receiver, scope))) return undefined
      } else {
        if (sent.keys.length === 0) return undefined
        const embedded = sent.keys.find(onEmbed)
        if (embedded !== undefined) {
          return {
            reason: `a filter on an embed (\`${embedded}\`) changes the request, not the builder's type`,
          }
        }
      }
    }
    const chain = this.chainOf(receiver, scope)
    const { root, request } = chain
    if (!root || !request || createdIn(receiver, request)) return undefined
    if (RESPONSE_MODIFIERS.has(name)) {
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
      const rpc = this.targets(chain).filter((t): t is FunctionTarget => t.kind === 'f')
      return {
        reason: `\`${name}\` on an rpc call may remove the one row of a call that answers with one, which the builder's type does not say`,
        ...(rpc.length > 0 ? { rpc } : {}),
      }
    }
    return undefined
  }

  /**
   * What a `match` object sends, and whether it is certain: `stable` when nothing may have changed the object or a
   * value or key it reads (`argumentKeys`), `constant` when every computed key is a constant string (`constantString`:
   * a key read through a member of an object something else reads may name another column by the time the call runs).
   * `keys` are the keys it may send, none when they are not known.
   */
  private matchEvidence(
    arg: Node,
    scope: Scope
  ): { keys: string[]; stable: boolean; constant: boolean } {
    const readOnce = (b: Binding): boolean => this.readOnce(b)
    const sent = argumentKeys(arg, scope, readOnce)
    if (sent.keys === null)
      return { keys: [], stable: sent.unstable === undefined, constant: false }
    const { node, scope: s } = classify(arg, scope, readOnce)
    const constant = (node.properties as Node[]).every(
      (p) => !p.computed || constantString(p.key as Node, s, readOnce) !== undefined
    )
    return { keys: sent.keys, stable: sent.unstable === undefined, constant }
  }

  /**
   * Whether the select the request holds may name an embed: it has a `(` (an embed, but an aggregate or a cast too) or
   * it does not resolve. A column that is not a constant can reach an embedded relation only through such a select;
   * `*` holds none (on an rpc or a mutation builder it is the select that `.select(q)` has yet to set).
   */
  private mayEmbed(chain: Chain): boolean {
    return chain.select === undefined || chain.select.some((q) => q.includes('('))
  }

  /**
   * Whether the table a `referencedTable` option names is what is written: the options are a stable object
   * (`argumentKeys`) and the table (`foreignTable` too) is a constant string (`constantString`) or `undefined`.
   */
  private tableStable(options: Node, scope: Scope): boolean {
    if (isUndefinedLiteral(options)) return true
    const readOnce = (b: Binding): boolean => this.readOnce(b)
    if (argumentKeys(options, scope, readOnce).unstable !== undefined) return false
    return ['referencedTable', 'foreignTable'].every((name) => {
      const p = objectProperty(options, scope, name)
      if (p === 'absent') return true
      if (p === 'unknown') return false
      const { kind, node } = classify(p.value, p.scope, readOnce)
      return (
        (kind === 'literal' && isUndefinedLiteral(node)) ||
        constantString(p.value, p.scope, readOnce) !== undefined
      )
    })
  }

  /**
   * An `escaped-builder` warning at each piece of evidence of a filter call that may differ from what is written, on a
   * traced builder: the column of a filter that is not a constant string, the `referencedTable` option or the options
   * object that is not stable, a `match` object that is not (`matchEvidence`). Each could name an embed the request
   * filters, which neither the builder's type nor the keys the scanner reads say; what the scanner finds out about the
   * request from there on is no finding (`warn`). The column of an `order` is not a filter and is left alone.
   * A column that is not a constant, and a computed `match` key, warn only where the select may name an embed
   * (`mayEmbed`): a column outside one cannot reach an embedded relation. Precision loss: where it may, a column that a
   * parameter annotated with literals (`by: 'id' | 'slug'`) or a member names warns though nothing changes it, and so
   * does an options object that a parameter holds.
   */
  private checkEvidence(name: string, args: Node[], recv: Chain, scope: Scope): void {
    if (!recv.root?.names) return
    const warn = (node: Node, what: string): void =>
      this.warn(
        node,
        recv.request,
        `${what} may differ from what is written: an embed it names is not seen`
      )
    if (REFERENCED_TABLE_METHOD_SET.has(name)) {
      const options = args[OPTIONS_ARG_INDEX[name as ReferencedTableMethod]]
      if (options && !this.tableStable(options, scope)) warn(options, 'the referencedTable option')
    }
    if (name !== 'order' && COLUMN_METHOD_SET.has(name) && args[0]) {
      if (constantString(args[0], scope) === undefined && this.mayEmbed(recv)) {
        warn(args[0], `the column of \`${name}\``)
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      const sent = this.matchEvidence(args[0], scope)
      if (!sent.stable) warn(args[0], 'the object of `match`')
      else if (!sent.constant && this.mayEmbed(recv)) warn(args[0], 'a key of `match`')
    }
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
   * alternative of a `?:` or `&&`, the value of a sequence) is a warning there, and no use is compared with it. Whether
   * the request warned elsewhere is not known yet, the receivers of the call have not been walked: `useOfChanged` asks.
   */
  private noteChange(node: Node, scope: Scope): void {
    if (node.type === 'Identifier') return this.useOfChanged(node, scope)
    if (node.type !== 'CallExpression' || this.discarded.has(node)) return
    const callee = unwrapReceiver(node.callee as Node)
    const name = memberName(callee)
    if (!name || RESULT_METHODS.has(name)) return
    const receiver = unwrapReceiver(callee.object as Node)
    const { request } = this.chainOf(receiver, scope)
    if (!request || createdIn(receiver, request)) return
    const widening = this.discardedWidening(name, node.arguments as Node[], scope, receiver)
    if (!widening || !this.traced(node)) return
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
   * the `request` it is a use of, also whether the request has not warned at `node` or before it, for any cause (`warn`):
   * a warned request is not traced further. Ask it only once the walk is past the receivers of `node`, which can warn.
   */
  private traced(node: Node, request?: Node): boolean {
    return (
      this.escapeContext(this.chainTop(node)) === undefined &&
      !(request && (this.warned.get(request) ?? Infinity) <= node.start)
    )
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
   * warning does not depend on the findings because the generator may drop them (`answersWithRows`), so a suspension
   * warns though only code that already warns could use the request (a captured or escaped use); a default value and an
   * optional call count as unconditional, and a callback that runs at once (`(() => …)()`) is not read, like any nested
   * function.
   */
  private checkPending(): void {
    for (const { use, scope, request } of this.holds) {
      const { top, window } = this.pendingWindow(use)
      if (window.length === 0 || !this.traced(top, request)) continue
      const seen = { suspends: false, touches: false }
      const changes: { call: Node; widening: Widening }[] = []
      for (const node of window) this.scanPending(node, scope, request, false, seen, changes)
      for (const { call, widening } of changes) {
        this.addCoverage(
          'discarded-widening',
          this.locateCall(call),
          `${widening.reason}: it is evaluated while an earlier use holds the request, so that builder keeps its old type`,
          widening.rpc
        )
      }
      if (!seen.suspends && !seen.touches) continue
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
        if (widening && !conditional && this.traced(node, request)) {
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
  private useOfChanged(node: Node, scope: Scope): void {
    if (this.changes.size === 0 || !isReference(node, this.parents.get(node))) return
    const binding = scope.resolve(node.name as string)
    if (!binding?.init || binding.annotated) return
    const { request } = this.chainOf(node, scope)
    if (!request || !this.traced(node, request)) return
    const stale = this.changes
      .get(request)
      ?.filter(
        (c) => c.call.end <= node.start && !this.reflects(binding.init!, binding.scope, c.call)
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
        rpc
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
    switch (name) {
      case 'schema': {
        if (args[0] && !resolveStrings(args[0], scope)) this.unresolvedUse('schema', args[0], scope)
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
          if (!this.withinBudget('unresolved-select', at, parts)) return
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
          this.checkEvidence(name, args, recv(), scope)
          this.recordOperands(name, args, recv(), scope)
        }
    }
  }

  /** A `.from()` / `.rpc()` whose result is used as something other than a builder (`.from(x).pipe(...)`) is not one. */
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
    schemas: string[] | 'unresolved' | undefined,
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
   * `MAX_CALL_REQUESTS`. When it does not, nothing is planned for it: it is reported at `at` instead.
   */
  private withinBudget(
    kind: 'unresolved-select' | 'unresolved-operand',
    at: SourceLocation,
    parts: readonly (readonly [string, number])[]
  ): boolean {
    const total = parts.reduce((n, [, count]) => n * count, 1)
    if (total <= MAX_CALL_REQUESTS) return true
    const product = parts.map(([what, count]) => `${count} ${what}`).join(' x ')
    this.addCoverage(
      kind,
      at,
      `the alternatives multiply to ${total} requests (${product}), more than ${MAX_CALL_REQUESTS}`
    )
    return false
  }

  private recordSelect(call: Node, args: Node[], recv: Chain, scope: Scope): void {
    const arg = args[0]
    const bare = !arg || isUndefinedLiteral(arg)
    const values = selectValues(arg, scope)
    const at = bare ? this.locateCall(call) : this.locateNode(arg)
    const root = recv.root
    if (root?.names) {
      if (!values) return this.unresolvedUse('select', arg!, scope)
      const targets = this.targets(recv)
      const parts = [
        ['relations or functions', targets.length],
        ...this.schemaFactor(recv),
        ['selects', values.length],
      ] as const
      if (!this.withinBudget('unresolved-select', at, parts)) return
      for (const target of targets) {
        for (const select of values) this.addSelect(target, select, at)
      }
    } else if (!values) {
      if (root) this.unresolvedUse('select', arg!, scope)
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

  private recordOperands(name: string, args: Node[], recv: Chain, scope: Scope): void {
    const targets = this.targets(recv)
    if (targets.length === 0 || !recv.select) return
    const candidates: {
      operand: string
      via: OperandRequest['via']
      at: SourceLocation
      table?: string
    }[] = []

    let ref: RefTable = { none: true }
    if (REFERENCED_TABLE_METHOD_SET.has(name)) {
      const options = args[OPTIONS_ARG_INDEX[name as ReferencedTableMethod]]
      ref = refTableOf(options, scope)
      if ('tables' in ref) {
        const at = this.locateNode(options!)
        for (const t of ref.tables)
          candidates.push({ operand: `@${t}`, via: 'referencedTable', at })
      } else if ('unresolved' in ref || 'unknown' in ref) {
        this.addCoverage(
          'unresolved-operand',
          this.locateNode(options!),
          'unresolved' in ref
            ? 'the referencedTable option does not resolve to a string'
            : 'the options are not an object literal: they may name a referencedTable'
        )
      }
    }
    // with a referencedTable the column belongs to the embed; unknown options might hold one, so the column stays
    const columnIsRoot = 'tables' in ref ? ref.root : !('unresolved' in ref)
    if (COLUMN_METHOD_SET.has(name) && columnIsRoot && args[0]) {
      const columns = resolveStrings(args[0], scope)
      const at = this.locateNode(args[0])
      const via = name === 'order' ? 'order' : 'column'
      if (!columns) this.unresolvedUse('operand', args[0], scope)
      for (const c of columns ?? []) candidates.push({ operand: c, via, at })
    } else if (
      name === 'order' &&
      'tables' in ref &&
      !ref.root &&
      ref.tables.length === 1 &&
      args[0]
    ) {
      // the one embed the column can belong to: the consumer checks it there. Any other option leaves it unchecked
      const at = this.locateNode(args[0])
      const columns = resolveStrings(args[0], scope)
      if (!columns) this.unresolvedUse('operand', args[0], scope)
      for (const c of columns ?? []) {
        candidates.push({ operand: c, via: 'order', at, table: ref.tables[0]! })
      }
    } else if (MATCH_METHOD_SET.has(name) && args[0]) {
      const at = this.locateNode(args[0])
      const keys = objectKeys(args[0], scope)
      if (!keys) {
        this.addCoverage(
          'unresolved-operand',
          at,
          followConst(args[0], scope).node.type === 'ObjectExpression'
            ? 'the object has a spread or a computed key that does not resolve'
            : explainUnresolved(args[0], scope)
        )
      }
      for (const c of keys ?? []) {
        candidates.push({ operand: c, via: 'column', at })
      }
    } else if (name === 'or' && columnIsRoot && args[0]) {
      // the structured form: the column of every condition of the tree. A string records nothing
      const at = this.locateNode(args[0])
      for (const c of treeColumns(args[0], scope))
        candidates.push({ operand: c, via: 'column', at })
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
    if (candidates[0] && !this.withinBudget('unresolved-operand', candidates[0].at, parts)) return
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
  options: ScanOptions
): void {
  new FileScanner(acc, graph, fileName, options).scan()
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
  for (const fileName of names) scanInto(acc, graph, fileName, options)
  return finish(acc)
}
