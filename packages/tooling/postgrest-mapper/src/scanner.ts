import { visitorKeys } from 'oxc-parser'
import { COLUMN_LIST, enterScope, isNode, type Scope, type Node } from './ast'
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
  explainUnresolved,
  followConst,
  isUndefinedLiteral,
  isUndefinedValue,
  objectKeys,
  objectProperty,
  resolveBoolean,
  resolveStrings,
  treeColumns,
  unwrapReceiver,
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

/** Methods whose call ends the builder: the value is a result, not something a receiver can still filter. */
const RESULT_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally'])
const PROMISE_COMBINATORS: ReadonlySet<string> = new Set(['all', 'allSettled', 'race', 'any'])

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

/** A filter column that belongs to an embed: `channels.id`, `channels.metadata->>tier`; the dots of a JSON path do not count */
const onEmbed = (column: string): boolean => column.split('->', 1)[0]!.includes('.')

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
 * Whether an object is reached through an unannotated `const` whose initializer is not `as const`: TypeScript widens
 * its boolean properties to `boolean`, while an inline literal (contextually typed) or an `as const` object keeps them.
 */
function isWidenedConst(node: Node, scope: Scope): boolean {
  const seen = new Set<Node>()
  let followed = false
  for (;;) {
    if (seen.has(node)) return followed
    seen.add(node)
    if (
      (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') &&
      node.typeAnnotation?.typeName?.name === 'const'
    ) {
      return false
    }
    if (
      node.type === 'ParenthesizedExpression' ||
      node.type === 'TSNonNullExpression' ||
      node.type === 'TSSatisfiesExpression'
    ) {
      node = node.expression
    } else if (node.type === 'Identifier') {
      const b = scope.resolve(node.name)
      if (!b?.init || b.annotated) return followed
      followed = true
      node = b.init
      scope = b.scope
    } else {
      return followed
    }
  }
}

/** The methods an rpc call can send, over every value its `get` / `head` options can take (head wins over get). */
function rpcMethods(options: Node | undefined, scope: Scope): RpcMethod[] {
  if (!options || isUndefinedLiteral(options)) return ['POST']
  const widened = isWidenedConst(options, scope)
  const flag = (name: string): boolean[] => {
    const p = objectProperty(options, scope, name)
    if (p === 'absent') return [false]
    if (p === 'unknown') return [true, false]
    if (isUndefinedLiteral(p.value)) return [false]
    const b = widened ? undefined : resolveBoolean(p.value, p.scope)
    return b === undefined ? [true, false] : [b]
  }
  const methods = new Set<RpcMethod>()
  for (const head of flag('head')) {
    for (const get of flag('get')) methods.add(head ? 'HEAD' : get ? 'GET' : 'POST')
  }
  return [...methods].sort()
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
    if (p === 'absent' || isUndefinedValue(p.value, p.scope)) continue
    const values = resolveStrings(p.value, p.scope)
    if (!values) return { unresolved: true }
    // the runtime prefixes only a truthy table: '' sends the filter unprefixed, to the root
    const tables = values.filter((t) => t !== '')
    if (tables.length === 0) return { none: true }
    return { tables, root: tables.length < values.length }
  }
  return { none: true }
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
    for (const statement of module.program.body as Node[]) this.walk(statement, scope)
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
        const sent = !a || isUndefinedLiteral(a) ? { keys: [], maybe: [] } : argumentKeys(a, scope)
        return {
          schemas: recv.schemas,
          root: {
            type: 'function',
            names,
            keys: sent?.keys ?? null,
            maybe: sent?.maybe ?? [],
            methods: rpcMethods(args[2], scope),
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
        return { ...recv, select: selectValues(a, scope), request: recv.request ?? call }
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

  // -------------------------------------------------------------- uses of builders
  private checkUse(node: Node, scope: Scope): void {
    if (node.type === 'ExpressionStatement')
      return this.checkDiscarded(node.expression as Node, scope)
    // the value of a sequence is its last expression: the others are dropped wherever the sequence is used
    if (node.type === 'SequenceExpression') {
      for (const e of (node.expressions as Node[]).slice(0, -1)) this.checkDiscarded(e, scope)
      return
    }
    if (node.type !== 'CallExpression' && node.type !== 'Identifier') return
    const how = this.escapeContext(node, scope)
    if (how === undefined) return
    if (node.type === 'CallExpression') {
      const name = memberName(unwrapReceiver(node.callee as Node))
      if (!name || !BUILDER_METHODS.has(name) || RESULT_METHODS.has(name)) {
        if (name !== 'from' && name !== 'rpc') return
      }
    } else if (!scope.resolve(node.name as string)?.init) {
      return
    }
    const root = this.chainOf(node, scope).root
    if (!root?.names) return
    this.addCoverage(
      'escaped-builder',
      this.locateNode(node),
      `a builder for ${root.names.join(' | ')} is ${how}: what the receiver adds to it is not seen`
    )
  }

  /** How the value of `node` leaves the code that built it, if it does. */
  private escapeContext(node: Node, scope: Scope): string | undefined {
    let child = node
    let parent = this.parents.get(child)
    while (
      parent &&
      (parent.type === 'ChainExpression' ||
        parent.type === 'TSNonNullExpression' ||
        parent.type === 'TSAsExpression' ||
        parent.type === 'TSSatisfiesExpression' ||
        parent.type === 'LogicalExpression' ||
        (parent.type === 'ConditionalExpression' && parent.test !== child) ||
        // the value of a sequence is its last expression
        (parent.type === 'SequenceExpression' && parent.expressions.at(-1) === child))
    ) {
      child = parent
      parent = this.parents.get(child)
    }
    if (!parent) return undefined
    switch (parent.type) {
      case 'ReturnStatement':
        return this.isSettled(child) ? undefined : 'returned'
      case 'ArrowFunctionExpression':
        return parent.body === child && !this.isSettled(parent) ? 'returned' : undefined
      case 'ExportDefaultDeclaration':
        return 'exported'
      // `export { q }`: the local binding of a specifier that does not re-export another module's
      case 'ExportSpecifier':
        return parent.local === child && this.parents.get(this.parents.get(parent)!)?.source == null
          ? 'exported'
          : undefined
      case 'CallExpression':
      case 'NewExpression':
        return parent.callee === child || this.isSettled(child)
          ? undefined
          : 'passed as an argument'
      case 'Property':
        return parent.value === child ? 'stored in an object' : undefined
      // a binding the scanner has no initializer for (`let`, annotated, destructured), a field, an assignment target
      case 'VariableDeclarator':
        if (parent.init !== child) return undefined
        // `export const q = ...`
        if (this.parents.get(this.parents.get(parent)!)?.type === 'ExportNamedDeclaration') {
          return 'exported'
        }
        return this.isFollowed(parent, scope)
          ? undefined
          : 'held in a variable the scanner does not follow'
      case 'AssignmentExpression':
        return parent.right === child ? 'assigned, where the scanner does not follow it' : undefined
      case 'PropertyDefinition':
        return parent.value === child ? 'stored in a class field' : undefined
      case 'ArrayExpression':
        return this.isSettled(parent) ? undefined : 'stored in an array'
      default:
        return undefined
    }
  }

  /**
   * Whether the scanner follows the builder a declarator holds: an unannotated `const` (`ast.ts` keeps its initializer)
   * whose initializer `chainOf` resolves. A conditional, logical or sequence initializer does not (`signal ? a.abortSignal(s) : a`):
   * the variable has no chain, so the uses of it are not read. Precision loss: such a builder is reported where it
   * leaves the code that built it, whatever the other branches do.
   */
  private isFollowed(declarator: Node, scope: Scope): boolean {
    const id = declarator.id as Node
    return (
      this.parents.get(declarator)?.kind === 'const' &&
      id.type === 'Identifier' &&
      id.typeAnnotation == null &&
      this.chainOf(declarator.init as Node, scope).root !== undefined
    )
  }

  /** Whether `node` is awaited together with its siblings: `Promise.all(node)`, `Promise.all(xs.map(node))`. */
  private isSettled(node: Node): boolean {
    let child = node
    let parent = this.parents.get(child)
    while (parent?.type === 'ArrayExpression' || parent?.type === 'TSAsExpression') {
      child = parent
      parent = this.parents.get(child)
    }
    if (parent?.type !== 'CallExpression') return false
    const callee = unwrapReceiver(parent.callee as Node)
    if (parent.arguments[0] !== child) return false
    if (callee.type === 'MemberExpression' && callee.object?.name === 'Promise') {
      return PROMISE_COMBINATORS.has(memberName(callee) ?? '')
    }
    // the callback of `xs.map(...)` whose result is awaited together
    return memberName(callee) === 'map' && this.isSettled(parent)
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
   * an `escaped-builder` warning reports where it left, when it is built where the scanner can see it.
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
        this.addCoverage(
          'discarded-widening',
          this.locateCall(call),
          `${widening.reason}: its result is discarded, so the builder keeps its old type`,
          widening.rpc
        )
      }
      call = receiver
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
    if (REFERENCED_TABLE_METHOD_SET.has(name)) {
      const ref = refTableOf(args[OPTIONS_ARG_INDEX[name as ReferencedTableMethod]], scope)
      if ('tables' in ref) {
        return {
          reason: `\`${name}\` with referencedTable changes the request, not the builder's type`,
        }
      }
    }
    const columnMethod = name !== 'order' && COLUMN_METHOD_SET.has(name)
    if ((columnMethod || MATCH_METHOD_SET.has(name)) && args[0]) {
      const columns = columnMethod ? resolveStrings(args[0], scope) : objectKeys(args[0], scope)
      const embedded = columns?.find(onEmbed)
      if (embedded !== undefined) {
        return {
          reason: `a filter on an embed (\`${embedded}\`) changes the request, not the builder's type`,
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
   * A call on a request that a traced `const` holds, which changes it in place and whose result is not dropped here
   * (that is `checkDiscarded`'s): the result is used elsewhere, but every variable that holds the request keeps the
   * type it had, unless the call is in its own chain. The request is identified by the call that created it
   * (`Chain.request`), so a change made through an alias is a change of the variable it aliases, and the other way
   * round, whichever of them was declared first. A later use of such a variable is reported at `useOfChanged`; a
   * sibling input of a promise combinator, which source order does not show, at `checkSiblings`. A request created in
   * the receiver itself is held by no one yet. The transition from a bare `from()` builder to its first select or
   * mutation is such a creation, so a change made to that new request does not reach the bare builder.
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
    if (!widening) return
    const list = this.changes.get(request) ?? []
    this.changes.set(request, list)
    list.push({ ...widening, call: node })
    this.checkSiblings(node, request, widening, scope)
  }

  /**
   * `Promise.all([q.throwOnError(), q.limit(0)])`: the inputs of a combinator are built before any is sent, so a change
   * made by one is made to the request of the inputs before it too, which source order does not show (the inputs after
   * it are read at `useOfChanged`). Precision losses: only an array literal is read (not `xs.map(...)`), and any
   * earlier input that holds the request counts, whatever it does to it.
   */
  private checkSiblings(call: Node, request: Node, widening: Widening, scope: Scope): void {
    let input = call
    for (;;) {
      const parent = this.parents.get(input)
      if (!parent) return
      if (
        parent.type === 'ChainExpression' ||
        parent.type === 'TSNonNullExpression' ||
        parent.type === 'TSAsExpression' ||
        parent.type === 'TSSatisfiesExpression'
      ) {
        input = parent
      } else if (parent.type === 'MemberExpression' && parent.object === input) {
        const outer = this.parents.get(parent)
        if (outer?.type !== 'CallExpression' || outer.callee !== parent) return
        input = outer
      } else {
        break
      }
    }
    const array = this.parents.get(input)
    if (array?.type !== 'ArrayExpression' || !this.isSettled(input)) return
    const inputs = array.elements as (Node | null)[]
    const holds = inputs
      .slice(0, inputs.indexOf(input))
      .some((earlier) => earlier && this.chainOf(earlier, scope).request === request)
    if (!holds) return
    this.addCoverage(
      'discarded-widening',
      this.locateCall(call),
      `${widening.reason}: an earlier input of the same combinator holds the request, so it keeps its old type`,
      widening.rpc
    )
  }

  /**
   * A use of a builder variable after a call changed its request in place, wherever the result of that call went
   * (`const a = q.eq(...)`, `await q.eq(...)`, `cond ? q.eq(...) : q`) and through whichever variable: the use has the
   * type the variable had, which reads the calls of its own chain only (`reflects`). Precision losses: any later use
   * counts, harmless calls included (a second `q.eq(...)`, a use in another branch than the call), and so does one in a
   * callback or a loop, which the scanner reads in source order only.
   */
  private useOfChanged(node: Node, scope: Scope): void {
    if (this.changes.size === 0) return
    const parent = this.parents.get(node)
    if (
      (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
      (parent?.type === 'Property' &&
        parent.key === node &&
        !parent.computed &&
        !parent.shorthand) ||
      ((parent?.type === 'PropertyDefinition' || parent?.type === 'MethodDefinition') &&
        parent.key === node &&
        !parent.computed) ||
      (parent?.type === 'VariableDeclarator' && parent.id === node) ||
      (parent?.type === 'ExportSpecifier' && parent.exported === node && parent.local !== node) ||
      parent?.type === 'TSTypeQuery'
    ) {
      return
    }
    const binding = scope.resolve(node.name as string)
    if (!binding?.init || binding.annotated) return
    const { request } = this.chainOf(node, scope)
    const stale = request
      ? this.changes
          .get(request)
          ?.filter(
            (c) => c.call.end <= node.start && !this.reflects(binding.init!, binding.scope, c.call)
          )
      : undefined
    if (!stale?.length) return
    // a call is known only when every change names its own: one that changes the shape fails whatever it returns
    const rpc = stale.every((c) => c.rpc)
      ? [...new Map(stale.flatMap((c) => c.rpc!).map((t) => [JSON.stringify(t), t])).values()]
      : undefined
    this.addCoverage(
      'discarded-widening',
      this.locateNode(node),
      `\`${node.name}\` is used after a call changed it in place (${stale[0]!.reason}): it keeps its old type`,
      rpc
    )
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
          this.recordOperands(name, args, recv(), scope)
        }
    }
  }

  /** A `.from()` / `.rpc()` whose result is used as something other than a builder (`.from(x).pipe(...)`) is not one. */
  private isBuilderUse(call: Node): boolean {
    let child = call
    let parent = this.parents.get(child)
    while (
      parent &&
      (parent.type === 'ChainExpression' ||
        parent.type === 'TSNonNullExpression' ||
        parent.type === 'TSAsExpression' ||
        parent.type === 'TSSatisfiesExpression')
    ) {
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
