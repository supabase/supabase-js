import { visitorKeys } from 'oxc-parser'
import { MAX_RESOLVED_VALUES } from './methods'
import { COLUMN_LIST, LITERAL_TYPES, isNode, type Binding, type Node, type Scope } from './ast'

/** `x as const`, `<const>x`: the assertion keeps the literal types of what it wraps. */
function isConstAssertion(node: Node): boolean {
  const t = node.typeAnnotation as Node
  return t.type === 'TSTypeReference' && t.typeName?.name === 'const'
}

/** TS wrappers that keep a value's literal type (or don't matter for a receiver). */
function unwrapOnce(node: Node, receiver: boolean): Node | undefined {
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'ChainExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
      return node.expression
    case 'TSAsExpression':
    case 'TSTypeAssertion':
      return receiver || isConstAssertion(node) ? node.expression : undefined
    default:
      return undefined
  }
}

/** Whether `as const` is among the wrappers of `node`: what it holds keeps its literal types. */
function isAsConst(node: Node): boolean {
  for (let n: Node | undefined = node; n; n = unwrapOnce(n, false)) {
    if (n.type === 'TSAsExpression' || n.type === 'TSTypeAssertion') return isConstAssertion(n)
  }
  return false
}

/** `(x as Foo)!`, `x?.y`, `(x)`: the expression a chain receiver really is. */
export function unwrapReceiver(node: Node): Node {
  for (let next = unwrapOnce(node, true); next; next = unwrapOnce(node, true)) node = next
  return node
}

/** Parentheses, `as const`, `satisfies`, `!`: wrappers that leave a value's literal type alone. */
export function unwrapValue(node: Node): Node {
  for (let next = unwrapOnce(node, false); next; next = unwrapOnce(node, false)) node = next
  return node
}

/**
 * A computed key a value was selected by (`a[k]`, a namespace key, `{ [k]: v }`): `node` read in `scope`, written in
 * `member` (the member expression or the property).
 */
export interface Key {
  node: Node
  scope: Scope
  member: Node
  /** The names a member's key was found to hold (`select`): what a reader counts the exports it names by */
  names?: string[]
  /** The key's own discovery, which its grade projects (`held`, `unprovenKey`) instead of discovering it again */
  found?: Discovery
}

/** One value a discovery finds an expression may have been written as (`discover`). */
export interface Alternative {
  node: Node
  scope: Scope
  /**
   * The bindings followed to reach it, its path: a caller that expands the value further puts them on its stack while it
   * does (`active`), so that a value that reads itself again ends there
   */
  followed: Binding[]
  /** Whether the value is `as const` (a member read out of an object that is keeps it) */
  asConst: boolean
  /** An element or a property of a literal was read to reach it */
  member: boolean
  /** The computed keys that selected it */
  keys: Key[]
  /**
   * The conditions that chose it (a conditional's test, a computed key found to name another property than the one read):
   * a held one is a held value
   */
  conditions: Key[]
  /** The bindings that hold an object or an array it was read out of */
  holders: Binding[]
  /** The bindings followed since the last member read: they hold the value itself */
  bound: Binding[]
  /**
   * The object literals it was read out of, outermost first, inline ones included (`({ ...x }).p`): no binding holds
   * those, and a path check reads each (`plainContainer`)
   */
  containers: { node: Node; scope: Scope }[]
  /** The member read finds the property established absent: `undefined` (`node` is the member) */
  absent?: true
  /**
   * With `absent`: the property is absent only where a spread found to write it in every alternative does not, a write
   * that is no proof (`construct`). A reader of presence keeps the absence (the key may be absent, an option it stands
   * for may apply); a reader of the strings does not, as no value the program shows is missing (conf69 F2).
   * Precision loss: the property stays a maybe-write, and what an absence of it would select is planned beside it.
   */
  unproven?: true
  /**
   * A value written before a spread found to write the property in every alternative, a write that is no proof
   * (`construct`): it is kept beside what the spread writes, no value the program is shown to select (`exported`,
   * conf69 F9). Precision loss: one written before a computed key that names the property is not marked.
   */
  kept?: true
}

/**
 * Why a discovery is incomplete, located: a value nothing in the program shows (`external`: a default's caller, a loop
 * over an iterable that is no tuple), a computed key that may name more than it finds (`key`), a value the program writes
 * that discovery drops (`unsupported`: the result is `lost`), or an alternative a projection does not resolve
 * (`unresolved`).
 */
export type GapKind = 'external' | 'key' | 'unsupported' | 'unresolved'

export interface Gap {
  kind: GapKind
  node: Node
  scope: Scope
  /** The computed key that may name more than it finds, or that lost a value (`key` and `unsupported`) */
  key?: Key
  /** The binding whose written value is dropped (`unsupported`) or not seen (`external`) */
  binding?: Binding
}

/**
 * The one discovery of an expression (`discover`), which every reader projects: its alternatives, whether they are all
 * its values (`complete`), whether one the program writes was dropped (`lost`), and where (`gaps`, kept when no
 * alternative survives).
 *
 * The one rule of discovery and evidence. Discovery uses every candidate it finds, complete or not: the key sets,
 * methods, operands and selections a request is planned for, the exports a namespace key chooses between. Evidence needs
 * a complete result: proving a key sent or absent, a selection or an operand resolved without a warning or a finding;
 * excluding a serialization hook (`callable`) needs that no value the program writes was lost, since what it does not
 * write is assumed to serialize ordinarily. A partial result never silences a warning and never removes a candidate.
 * Proof stays syntactic (`proof`, `eligible`): alternatives that agree prove nothing.
 */
export interface Discovery {
  alternatives: Alternative[]
  complete: boolean
  lost: boolean
  gaps: Gap[]
  /**
   * What the initializer of a declared finite set was written as (`const c: 'a' | 'b' = f()`): no value beside the set,
   * whose type bounds it, but evidence of what holds it (`held`): a typed constant does not conceal its held source. So
   * is the absence (or the `undefined`) a default replaces, which a held object chose, and what a spread's own discovery
   * keeps as provenance
   */
  provenance: Alternative[]
  /** The work left, which a projection of the alternatives charges (`alternativeStrings`, `discoverMember`) */
  budget: Budget
}

/** The `const` binding an identifier refers to, when its initializer still carries a literal type. */
function constBinding(node: Node, scope: Scope): Binding | undefined {
  if (node.type !== 'Identifier') return undefined
  const b = scope.resolve(node.name)
  return b?.init && !b.annotated ? b : undefined
}

/** A member's key when it is static: `a.b`, `a['b']`, `a['b' as const]`. */
export function staticKey(member: Node): string | undefined {
  const p = member.property as Node
  if (!member.computed) return p.type === 'Identifier' ? p.name : undefined
  return inlineString(p)
}

/**
 * The export `b` of a namespace import `a` that `a.b` names, when it is a `const` that carries a literal type: a key
 * written as such (`staticKey`), or one the proof's own path follows to an inline string (`followConst`: `const`
 * aliases and static members, never a conditional or a template), with the bindings it followed, which the proof reads
 * as it reads its own (`proof`). The proof's path resolves no other computed key: discovery reads each export a key may
 * name (`select`).
 */
function namespaceExport(
  member: Node,
  scope: Scope,
  active: Set<Binding>
): { binding?: Binding; followed: Binding[] } {
  const object = unwrapValue(member.object as Node)
  const namespace = object.type === 'Identifier' ? scope.resolve(object.name)?.namespace : undefined
  const key = member.computed ? followConst(member.property as Node, scope, active) : undefined
  const name = staticKey(member) ?? (key && inlineString(key.node))
  const b =
    namespace === undefined || name === undefined
      ? undefined
      : scope.host?.exportOf(namespace, name)
  return b?.init && !b.annotated ? { binding: b, followed: key?.followed ?? [] } : { followed: [] }
}

/**
 * What `a.b` stands for: the property of an object literal `a` follows to, or the export `b` of a namespace import
 * `a` (`target`; absent when it is neither), the bindings followed to find out, and, when a property of an object literal
 * was read (`member`), whether the object is `as const`. A namespace's export is a binding: nothing reads it out of an
 * object that holds it, and it is followed once up the stack, as a `const` is (`a.x = flag ? b.y : 'a'` of two modules
 * that read each other has no end).
 */
function followMember(
  member: Node,
  scope: Scope,
  active: Set<Binding>
): {
  target?: { node: Node; scope: Scope }
  followed: Binding[]
  member: boolean
  asConst: boolean
} {
  const object = unwrapValue(member.object as Node)
  if (object.type === 'Identifier' && scope.resolve(object.name)?.namespace !== undefined) {
    const { binding: found, followed } = namespaceExport(member, scope, active)
    const exported = found && !active.has(found) ? found : undefined
    if (exported) active.add(exported)
    return {
      ...(exported ? { target: { node: exported.init as Node, scope: exported.scope } } : {}),
      followed: exported ? [...followed, exported] : [],
      member: false,
      asConst: false,
    }
  }
  const key = staticKey(member)
  if (key === undefined) return { followed: [], member: false, asConst: false }
  const base = followConst(object, scope, active)
  const found =
    base.node.type === 'ObjectExpression' ? objectProperty(base.node, base.scope, key) : 'unknown'
  return {
    ...(found === 'absent' || found === 'unknown'
      ? {}
      : { target: { node: found.value, scope: found.scope } }),
    followed: base.followed,
    member: true,
    asConst: isAsConst(member.object as Node) || base.asConst,
  }
}

/** How `followConst` reached the node it ends at. */
export interface Followed {
  node: Node
  scope: Scope
  /** The bindings followed on the way */
  followed: Binding[]
  /** `inline` when nothing was followed, `member` when a property of an object literal was read */
  via: 'inline' | 'binding' | 'member'
  /** Whether the value is `as const`, which keeps the literal types that a `const` object otherwise widens */
  asConst: boolean
}

/**
 * The initializer behind a chain of unannotated `const` identifiers (imports followed to the module they come from)
 * and static members (`T.posts`, `ns.list`), with the scope it is evaluated in: the path of a proof (`proof`). A binding
 * in `active` is being resolved up the stack, so it stops the chain; the bindings followed are added to it and returned.
 * Discovery reads further (`discover`).
 */
export function followConst(node: Node, scope: Scope, active = new Set<Binding>()): Followed {
  const followed: Binding[] = []
  const members = new Set<Node>()
  let via: Followed['via'] = 'inline'
  let asConst = false
  const end = (): Followed => ({ node, scope, followed, via, asConst })
  for (;;) {
    if (isAsConst(node)) asConst = true
    node = unwrapValue(node)
    if (node.type === 'MemberExpression') {
      // `const a = { x: a.x }` has no end
      if (members.has(node)) return end()
      members.add(node)
      const m = followMember(node, scope, active)
      followed.push(...m.followed)
      if (!m.target) return end()
      if (m.member) {
        via = 'member'
        asConst = m.asConst
      } else {
        if (via === 'inline') via = 'binding'
        asConst = false
      }
      node = m.target.node
      scope = m.target.scope
      continue
    }
    const b = constBinding(node, scope)
    if (!b || active.has(b)) return end()
    active.add(b)
    followed.push(b)
    if (via === 'inline') via = 'binding'
    asConst = false
    node = b.init as Node
    scope = b.scope
  }
}

/**
 * How far a variable is read, which is how far something else may reach what it holds: by the one use being resolved
 * only (`once`), by the file elsewhere too (`shared`), or by the world (`public`: an export, or a binding of another file
 * or of no variable, which anything may read and change). A write is a read of the variable, whatever it writes through.
 */
export type Reach = 'once' | 'shared' | 'public'

/** How far the file reads the `const` a binding is, as the scanner counts the reads of a file */
export type Access = (binding: Binding) => Reach

/**
 * A primitive literal: a string (a template without substitutions too), number (`-1` too, which TypeScript reads as the
 * literal type it is), boolean, `null` or `undefined`.
 */
export function isPrimitive(node: Node, scope: Scope): boolean {
  const n = unwrapValue(node)
  switch (n.type) {
    case 'Literal':
      return n.regex === undefined
    case 'TemplateLiteral':
      return (n.expressions as Node[]).length === 0
    case 'UnaryExpression': {
      const argument = n.argument as Node
      return (
        (n.operator === '-' || n.operator === '+') &&
        argument.type === 'Literal' &&
        typeof argument.value === 'number'
      )
    }
    case 'Identifier':
      return n.name === 'undefined' && scope.lookup('undefined') === undefined
    default:
      return false
  }
}

export function isUndefinedLiteral(node: Node, scope: Scope): boolean {
  const n = unwrapValue(node)
  return n.type === 'Identifier' && isPrimitive(n, scope)
}

/**
 * What the scanner may take for proof of a value, its presence, absence, stability or harmlessness (`literal`). The
 * grammar is closed:
 * - (a) a primitive literal, written inline or through a chain of unannotated, unexported, same-file `const`s (read any
 *   number of times: a primitive does not change);
 * - (b) an object literal, written inline or through unannotated, unexported, same-file `const`s that the use being
 *   resolved is the only read of (`once`): nothing else can change it before the request runs;
 * - (c) one direct member of such an object literal (`opts.p`, `opts['p']`), written as a primitive literal, found among
 *   plain properties only (`provenProperty`).
 * The wrappers that keep a value and its type are transparent: parentheses, `!`, `satisfies` and `as const`; `as T`
 * replaces the type with `T`, so it ends the proof. Everything else is no proof, and says whether anything suggests that
 * it differs from what is written:
 * - `changed`: some object or array that the expression reads through is held (`held`), whatever the shape that
 *   hides it (a member, an alias, a spread, a computed key, a conditional, a template) and wherever the value ends (a
 *   primitive, an object, a parameter). It may have changed since it was written. The evidence that it was held dominates
 *   the grammar: it is not lost where the value ends at something the scanner does not see;
 * - `opaque`: nothing suggests a change, the scanner just does not see the value (a parameter, a call, a `let`, an
 *   annotated or imported `const`, an exported or imported primitive, a member path of two levels, an array, a template
 *   with substitutions).
 * The scanner plans the candidate where there is one and the key sets of an unseen value both ways, so it is quiet for
 * an `opaque` value and warns where a `changed` one can invalidate what it assumes (`argumentKeys`, an rpc name, the
 * column of a filter the consumer narrows on). Every reader goes through here: `provenString` and `provenUndefined` ask
 * the question most of them have.
 * Precision loss: an object read again is `changed` though the read may not change it, and an exported or imported
 * primitive, an array or a nested member is `opaque` though it cannot change.
 * Trust boundary: a value is as TypeScript types it, and a value the scanner does not see (`opaque`) is assumed to serialize
 * ordinarily (`callable`); a `literal` needs positive evidence (plain data, one read), never the absence of a visible write.
 */
export interface Classified {
  kind: 'literal' | 'changed' | 'opaque'
  /** What the value follows to (`followConst`): the candidate, whatever its kind */
  node: Node
  scope: Scope
  via: Followed['via']
  asConst: boolean
  /**
   * An alternative of the value is the one a computed key was initialized to name, not one the key is proven to select
   * (`unprovenKey`). A candidate of the contents, no evidence of them nor of its presence
   */
  recovered?: true
}

export function classify(
  node: Node,
  scope: Scope,
  access: Access,
  found: Discovery = discover(node, scope)
): Classified {
  // the grade is a projection of the one discovery (a caller that holds it passes it): held evidence of any alternative,
  // or of the initializer a declared set hides, dominates the grammar, which stays syntactic (`proof`); an alternative a
  // key that is not proven selected is recovered, never promoted to evidence. `followConst` is the proof's own path: its
  // end is the candidate the presence rule reads as written, which nothing discovers again
  const followed = followConst(node, scope)
  const { node: end, scope: endScope, via, asConst } = followed
  const seen = new Map<Node, boolean>()
  const kind = [...found.alternatives, ...found.provenance].some((a) => held(a, access, seen))
    ? 'changed'
    : proof(node, scope, access, followed)
  const recovered = found.alternatives.some((a) => unprovenKey(a, access) !== undefined)
  return {
    kind,
    node: end,
    scope: endScope,
    via,
    asConst,
    ...(recovered ? { recovered: true } : {}),
  }
}

/** What the grammar (a) to (c) proves of an expression that nothing holds. */
function proof(
  node: Node,
  scope: Scope,
  access: Access,
  { node: end, scope: endScope, followed, via }: Followed
): 'literal' | 'opaque' {
  if (via === 'member') return directMember(node, scope, access)
  // the grammar is required, not assumed: a primitive is a proof through any variable the file declares and reads (a
  // primitive does not change), an object through variables this use alone reads. A variable that records no declaration
  // (a default export, an import) is neither, whatever else the scanner knows of it
  if (isPrimitive(end, endScope)) {
    return followed.every((b) => ['once', 'shared'].includes(access(b))) ? 'literal' : 'opaque'
  }
  return end.type === 'ObjectExpression' &&
    isPlain(end) &&
    followed.every((b) => access(b) === 'once')
    ? 'literal'
    : 'opaque'
}

/**
 * Whether an object literal is made of plain data, which (b) and (c) require, positively: static own data properties and
 * spreads (a spread copies data). A getter, a setter, a method and a colon-form `__proto__` run code or replace the
 * prototype when the object is read, so one read of the name is no longer one read of the value: nothing is proven from
 * such an object (a property, its presence, its stability). The check closes the class by construction, whatever the
 * accessor does: the scanner does not read its body.
 * Precision loss: an object with a method (a data property whose value is a function) is no proof either, so no key of an
 * rpc argument object with one is proven present.
 */
function isPlain(object: Node): boolean {
  return (object.properties as Node[]).every(
    (p) =>
      p.type === 'SpreadElement' ||
      (p.type === 'Property' && p.kind === 'init' && !p.method && !isProtoSetter(p))
  )
}

/**
 * Whether a value may be an object or an array, over the alternatives of it a caller holds (`discover`): a literal of one,
 * or `as T` or a logical expression with one, or a member the discovery does not read (`list[i]`), which holds what its
 * object holds. Only those parts, which no discovery of the value read into, are discovered in turn.
 */
function mayHoldObject(alternatives: Alternative[], seen = new Set<Node>()): boolean {
  return alternatives.some(({ node: n, scope: s, absent }) => {
    if (absent || seen.has(n)) return false
    seen.add(n)
    const part = (e: unknown): boolean => mayHoldObject(discover(e as Node, s).alternatives, seen)
    switch (n.type) {
      case 'ObjectExpression':
      case 'ArrayExpression':
        return true
      case 'TSAsExpression':
      case 'TSTypeAssertion':
        return part(n.expression)
      case 'LogicalExpression':
        return part(n.left) || part(n.right)
      case 'MemberExpression':
        return part(n.object)
      default:
        return false
    }
  })
}

/**
 * The expressions an expression is made of that are evaluated when it is: its operands, with a function, a class or a
 * type left alone (the body runs later, and a type is no value) and a call or a `new` too (nothing the scanner reads
 * comes out of a result, so what its arguments hold does not reach it).
 */
function parts(node: Node): Node[] {
  switch (node.type) {
    case 'MemberExpression':
      return node.computed ? [node.object, node.property] : [node.object]
    case 'Property':
      return node.computed ? [node.value, node.key] : [node.value]
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
    case 'FunctionDeclaration':
    case 'ClassExpression':
    case 'ClassDeclaration':
    case 'CallExpression':
    case 'NewExpression':
      return []
    default:
      return (visitorKeys[node.type] ?? []).flatMap((key) => {
        const child: unknown = node[key]
        return (Array.isArray(child) ? child : [child]).filter(isNode)
      })
  }
}

/**
 * A property's key where it is written as such (`provenProperty`): an identifier, a literal or an inline string literal in
 * brackets. `undefined` for any other computed key, which may name anything.
 */
export function writtenKey(p: Node): string | undefined {
  return p.computed ? inlineString(p.key as Node) : propertyKey(p)
}

/**
 * Whether an alternative is read out of something that may have changed since it was written: an object or an array that
 * a binding holds (`Alternative.holders`, or `bound` where the value is one) and that something else reads, exports or
 * another file holds (`access` is not `once`: it may be changed before the request runs), a computed key that selected it
 * or a condition that chose it that is, or a part of the value that is (`parts`, each discovered in turn). A binding is
 * read at what initialized it (`Binding.source`), however little of it the proof follows: an annotated `const`, one with
 * literal types, a `let`, a destructured name. A parameter, a call result and an imported or exported primitive are no
 * source: the scanner does not see what they hold, or it cannot change.
 * Precision loss: a variable that is read again and may hold an object (an element of an array, whatever a `let` was
 * given) is held though what it holds may never change.
 *
 * Trust boundary: the consumer is as sound as TypeScript's view of the request. A write that contradicts the static type of
 * what it writes (`Object.assign(opts, { p: undefined })` over `p: number`) is not looked for, and a write TypeScript
 * allows is a read of the variable (`Access`). This keeps the evidence for the stronger claims (`proof`), which also need
 * plain data (`isPlain`).
 *
 * Two cuts keep what the scanner does not read out of it. An object literal an alternative is (`top`) has its values
 * read one by one by the caller: only its spreads and computed keys are parts, as the presence of a value is not the
 * contents of the object that holds it (`{ config: shared }` sends `config` whatever `shared` becomes). A member read out
 * of an object literal is the property it selects (`construct`), so a sibling value does not make it held (`cfg.b` of
 * `{ a: shared, b: 1 }`). `seen` memoizes a part by node (`false` while it is walked: a value that holds itself ends).
 */
function held(alt: Alternative, access: Access, seen: Map<Node, boolean>, top = true): boolean {
  const reached = (b: Binding): boolean => access(b) !== 'once'
  if (alt.holders.some(reached)) return true
  // the bindings it was followed through hold an object or an array: the value may be one
  if (alt.bound.some(reached) && mayHoldObject([alt])) return true
  const read = (n: Node, s: Scope, found?: Discovery): boolean =>
    heldExpression(n, s, access, seen, found)
  if ([...alt.keys, ...alt.conditions].some((k) => read(k.node, k.scope, k.found))) return true
  if (alt.absent) return false
  const n = alt.node
  if (top && n.type === 'ObjectExpression') {
    return (n.properties as Node[]).some((p) =>
      p.type === 'SpreadElement'
        ? read(p.argument as Node, alt.scope)
        : p.computed && read(p.key as Node, alt.scope)
    )
  }
  return parts(n).some((part) => read(part, alt.scope))
}

/**
 * Whether any alternative of a part is held (`held`), the part's own object literal included: a key's discovery where a
 * caller holds it (`Key.found`), the part's own otherwise.
 */
function heldExpression(
  node: Node,
  scope: Scope,
  access: Access,
  seen: Map<Node, boolean>,
  given?: Discovery
): boolean {
  const memo = seen.get(node)
  if (memo !== undefined) return memo
  seen.set(node, false)
  const found = given ?? discover(node, scope)
  const result = [...found.alternatives, ...found.provenance].some((a) =>
    held(a, access, seen, false)
  )
  seen.set(node, result)
  return result
}

/** The first computed key that selected an alternative without being proven (`provenString`), if any. */
function unprovenKey(alt: Alternative, access: Access): Key | undefined {
  return alt.keys.find((k) => provenString(k.node, k.scope, access, k.found) === undefined)
}

/**
 * (c): `node` reads a property that an object literal writes itself and whose value is written as a primitive literal,
 * out of an object literal that is (b), not out of a member read: `literal`; any other member is `opaque`
 * (`provenProperty`).
 */
function directMember(node: Node, scope: Scope, access: Access): 'literal' | 'opaque' {
  const member = unwrapValue(node)
  if (member.type !== 'MemberExpression') return 'opaque'
  const key = staticKey(member)
  if (key === undefined) return 'opaque'
  const object = followConst(member.object as Node, scope)
  if (
    object.node.type !== 'ObjectExpression' ||
    object.via === 'member' ||
    !object.followed.every((b) => access(b) === 'once')
  ) {
    return 'opaque'
  }
  const p = provenProperty(object.node, object.scope, key)
  return p !== 'absent' && p !== 'unknown' && isPrimitive(p.value, p.scope) ? 'literal' : 'opaque'
}

/**
 * The string an expression stands for when nothing can change it (`classify`, `literal`): a string literal, a template
 * without substitutions, a same-file `const` bound to one through a chain of `const`s, or a direct member of an object
 * literal that nothing else reads. A parameter, a `let`, an annotated, exported or imported `const` or a computed string
 * is not constant, and neither is a value behind `as T`: the expression is classified as it is written, and `as T` ends
 * the proof.
 */
export function provenString(
  node: Node,
  scope: Scope,
  access: Access,
  found?: Discovery
): string | undefined {
  return literalString(classify(node, scope, access, found))
}

/** The string a classified value is proven to be (`provenString`). */
function literalString({ kind, node: n }: Classified): string | undefined {
  if (kind !== 'literal') return undefined
  if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : undefined
  const cooked = n.type === 'TemplateLiteral' ? n.quasis[0]?.value?.cooked : undefined
  return n.expressions?.length === 0 && typeof cooked === 'string' ? cooked : undefined
}

/**
 * Whether `node` is `undefined` for sure (`classify`: a literal), so that the argument it is, or the property it is the
 * value of, is not given: the SDK's default applies (`select(undefined)` selects the star, `rpc(f, undefined)` has no
 * arguments).
 */
export function provenUndefined(node: Node, scope: Scope, access: Access): boolean {
  const { kind, node: n, scope: s } = classify(node, scope, access)
  return kind === 'literal' && isUndefinedLiteral(n, s)
}

/**
 * Whether what a value follows to (`classify`) may be `undefined` where it is written, by its form: an array, an object,
 * a `new`, a string, a number and the operators that make one never are, and anything else (a name, a member, a call, a
 * conditional, `??`, `await`, `as T`) may be. A function is no value the request sends (`callable`), so it is not asked
 * here. A value the scanner does not prove is sent when it is not (`argumentKeys`): its presence is what is written, as
 * it was before the proof grammar closed.
 */
function mayBeUndefined(n: Node): boolean {
  switch (n.type) {
    case 'ArrayExpression':
    case 'ObjectExpression':
    case 'NewExpression':
    case 'TemplateLiteral':
    case 'BinaryExpression':
    case 'UpdateExpression':
      return false
    case 'Literal':
      return false
    case 'UnaryExpression':
      return n.operator === 'void'
    default:
      return true
  }
}

export function union(parts: string[][]): string[] | undefined {
  const out = new Set<string>()
  for (const p of parts) for (const v of p) out.add(v)
  return out.size > MAX_RESOLVED_VALUES ? undefined : [...out]
}

/** The strings of a discovery (`discoverStrings`), with what it found them in. */
export interface Strings {
  values: string[]
  complete: boolean
  lost: boolean
  /**
   * The discovery's gaps, a template substitution's included, and an `unresolved` one at each alternative (of the value or
   * of a substitution) that is no string
   */
  gaps: Gap[]
  alternatives: Alternative[]
  /** The computed keys that selected an alternative, of the value or of a template substitution: what grades the strings */
  keys: Key[]
}

/**
 * The strings an expression may be (`discover`, every candidate), whether they are all its values (`complete`: an
 * alternative that is no string, `undefined` included, or a discovery that is not complete, is not), and whether a value
 * the program writes was dropped (`lost`, a substitution's included). More than `MAX_RESOLVED_VALUES` strings are none,
 * and incomplete.
 */
export function discoverStrings(
  node: Node,
  scope: Scope,
  active = new Set<Binding>(),
  budget?: Budget
): Strings {
  return stringsOf(discover(node, scope, active, budget), active)
}

/** The strings of a discovery a caller holds (`discoverStrings`), charged to its budget. */
export function stringsOf(found: Discovery, active = new Set<Binding>()): Strings {
  const state: StringsState = {
    complete: found.complete,
    lost: found.lost,
    gaps: [...found.gaps],
    keys: [],
  }
  const parts: string[][] = []
  for (const alt of found.alternatives) {
    state.keys!.push(...alt.keys)
    if (alt.unproven) continue
    const values = alt.absent ? undefined : alternativeStrings(alt, active, state, found.budget)
    if (values) parts.push(values)
    else {
      state.complete = false
      state.gaps!.push({ kind: 'unresolved', node: alt.node, scope: alt.scope })
    }
  }
  const values = union(parts)
  return {
    values: values ?? [],
    complete: state.complete && values !== undefined,
    lost: state.lost ?? false,
    gaps: state.gaps!,
    alternatives: found.alternatives,
    keys: [...new Set(state.keys)],
  }
}

/**
 * What the strings of a discovery are found with (`alternativeStrings`): whether they are all its values, whether one
 * was lost, and, where a caller asks, the causes a template substitution adds (its gaps, an `unresolved` gap at each
 * alternative of it that is no string, and the keys that selected one)
 */
export interface StringsState {
  complete: boolean
  lost?: boolean
  gaps?: Gap[]
  keys?: Key[]
}

/**
 * The strings one alternative of a discovery is (`discoverStrings`): a type of literals, a string, or a template whose
 * substitutions are discovered in turn (charged to the discovery's `budget`), a number or a boolean included (`${1}`).
 * A substitution is the union of the alternatives that resolve: one that does not makes the result incomplete
 * (`state.complete`), as a nested discovery that is not complete does, and a nested loss is a loss (`state.lost`).
 * `undefined` for anything else, and where no alternative of a substitution resolves.
 */
export function alternativeStrings(
  alt: { node: Node; scope: Scope; followed: Binding[] },
  active: Set<Binding>,
  state: StringsState,
  budget: Budget
): string[] | undefined {
  const { node: n, scope: s } = alt
  if (n.type === LITERAL_TYPES) {
    return n.values.length > MAX_RESOLVED_VALUES ? undefined : (n.values as string[])
  }
  if (n.type === 'Literal') return typeof n.value === 'string' ? [n.value] : undefined
  if (n.type !== 'TemplateLiteral') return undefined
  const path = new Set([...active, ...alt.followed])
  // `undefined` once no string can be made; every substitution is discovered all the same (charged to `budget`), so the
  // causes of one after it, an independently unresolved value or a loss, are kept (conf69 F8)
  let out: string[] | undefined = ['']
  const quasis = n.quasis as Node[]
  const expressions = n.expressions as Node[]
  for (let i = 0; i < quasis.length; i++) {
    const cooked = quasis[i]!.value?.cooked
    if (typeof cooked !== 'string') out = undefined
    else out = out?.map((prefix) => prefix + cooked)
    const expression = expressions[i]
    if (!expression) continue
    const values = substitutionStrings(expression, s, path, state, budget)
    if (
      !out ||
      !values ||
      values.length === 0 ||
      out.length * values.length > MAX_RESOLVED_VALUES
    ) {
      out = undefined
      continue
    }
    out = out.flatMap((prefix) => values.map((v) => prefix + v))
  }
  return out && [...new Set(out)]
}

/**
 * The strings a template substitution may be (`alternativeStrings`): the union of its alternatives that resolve, a number
 * or a boolean included (`${1}`), with what it is found with added to `state` (`StringsState`).
 */
function substitutionStrings(
  expression: Node,
  scope: Scope,
  path: Set<Binding>,
  state: StringsState,
  budget: Budget
): string[] | undefined {
  const found = discover(expression, scope, path, budget)
  if (!found.complete) state.complete = false
  if (found.lost) state.lost = true
  state.gaps?.push(...found.gaps)
  const parts: string[][] = []
  for (const a of found.alternatives) {
    state.keys?.push(...a.keys)
    if (a.unproven) continue
    const v = a.node
    const values = a.absent
      ? undefined
      : v.type === 'Literal' && (typeof v.value === 'number' || typeof v.value === 'boolean')
        ? [String(v.value)]
        : alternativeStrings(a, path, state, budget)
    if (values) parts.push(values)
    else {
      state.complete = false
      state.gaps?.push({ kind: 'unresolved', node: a.node, scope: a.scope })
    }
  }
  return union(parts)
}

/** `object.name` as a reader asks it of an object the program writes (an options bag): no node of the program. */
export function propertyRead(object: Node, name: string): Node {
  const { start, end } = object
  return {
    type: 'MemberExpression',
    start,
    end,
    object,
    property: { type: 'Identifier', start, end, name },
    computed: false,
    optional: false,
  }
}

/** How many states one discovery expands (`discover`), the discoveries it starts included: past it, it is `lost`. */
const MAX_DISCOVERY_STATES = 1 << 16

/** What is left of the states a discovery may expand, shared with the discoveries it starts. */
export interface Budget {
  left: number
}

/** A member read a discovery has yet to apply to the object it reads (`State.proj`). */
interface Select {
  names?: string[]
  /** The names are the candidates of a computed key that may name more (`select`) */
  partial?: true
  index?: number
  loop?: true
  member: Node
  scope: Scope
  /** The bindings followed to reach the member: they hold the value it reads */
  segment: Binding[]
}

/** A value a discovery has yet to follow, with what it read on the way (`Alternative`). */
interface State {
  node: Node
  scope: Scope
  /** The member reads to apply to the value, the next one last */
  proj: Select[]
  followed: Binding[]
  segment: Binding[]
  holders: Binding[]
  keys: Key[]
  conditions: Key[]
  containers: { node: Node; scope: Scope }[]
  asConst: boolean
  member: boolean
  /** The depths (`proj` lengths) where a default replaces `undefined` (`a ?? d`, a destructuring default) */
  defaults: number[]
  /** In the discovery of a spread (`construct`), the depth where the property the spread may write is read */
  optional?: number
  kept?: true
}

/** One run of the engine: a discovery, and, for a spread (`construct`), whether it may not write the property. */
interface Run extends Discovery {
  /** The spread is something the discovery does not read into: it may write the property or not */
  opaque: boolean
  /**
   * Where the spread may not write the property: the absence each alternative of it establishes, with the holders, keys
   * and conditions that reached it (evidence of what the property's survivors depend on)
   */
  missing: Alternative[]
}

const ids = new WeakMap<object, number>()
let lastId = 0
/** An identity for a node, a scope or a binding, for the signature of a state (`run`): never an order. */
function id(o: object): number {
  let i = ids.get(o)
  if (i === undefined) ids.set(o, (i = ++lastId))
  return i
}

/** What tells two states apart (`run`): equal states expand alike, so the second is not enqueued. */
function signature(s: State): string {
  const list = (items: object[]): string => items.map(id).join(',')
  const proj = s.proj.map(
    (p) =>
      `${p.names?.join('\0') ?? ''}/${p.index ?? ''}/${p.loop ? 1 : 0}/${id(p.member)}/${id(p.scope)}/${list(p.segment)}`
  )
  const keys = (k: Key[]): string => k.map((x) => `${id(x.node)}:${id(x.scope)}`).join(',')
  return [
    id(s.node),
    id(s.scope),
    proj.join(';'),
    list(s.followed),
    list(s.segment),
    list(s.holders),
    keys(s.keys),
    keys(s.conditions),
    s.containers.map((c) => id(c.node)).join(','),
    s.asConst,
    s.member,
    s.defaults.join(','),
    s.optional ?? '',
    s.kept ? 1 : 0,
  ].join('|')
}

/**
 * What a value was written as, every alternative of it the program shows (`Discovery`, the rule of discovery and
 * evidence), one demand-driven discovery that every reader projects. Three operations make it:
 * - choice: each alternative of a conditional, each initializer of a name (an annotated `const` too, a `let`, a
 *   destructured name, a default, a repeated `var`, a loop variable), each export a namespace key names, both sides of a
 *   default (`a ?? d` of a destructuring default, whose left is no `undefined` where `d` replaces it);
 * - projection: a member (a static key, each string a computed key may be, an index, each element a loop takes) is read
 *   out of every alternative of its object, and a property established absent is `undefined` (`Alternative.absent`);
 * - object construction (`construct`): a property is read out of an object literal in source order, a definite later write
 *   replacing what came before and an uncertain one (a spread that may not write it, a computed key that may name another)
 *   keeping it, and a sibling contributes nothing.
 * A value nothing in the program shows (a parameter, a call, a member of one) is an alternative as it is, which loses
 * nothing; a value the program writes that the discovery drops is a `lost` gap (an assignment after the declaration, a
 * member it cannot project, an element a spread shifts, a key that names no export, a name already on the path, a value
 * past the bound). `active` is the caller's stack of what is being resolved: a value that reads itself again ends there.
 *
 * A worklist, not a recursion: a loop over a long literal has as many alternatives as elements. Equal states are
 * expanded once (`signature`), and every state, those of the discoveries a key or a spread starts included, is charged
 * to one budget (`MAX_DISCOVERY_STATES`) before it expands. Never a proof: `proof` and `eligible` say what the syntax
 * proves, whatever the alternatives agree on.
 * Precision loss: a name is written for any variable of the file that bears it, and a property a spread copies keeps the
 * values before it when the spread is not read to the end.
 */
export function discover(
  node: Node,
  scope: Scope,
  active = new Set<Binding>(),
  budget: Budget = { left: MAX_DISCOVERY_STATES }
): Discovery {
  return run([start(node, scope)], active, budget, 0)
}

/**
 * A property read out of an alternative a discovery found (`obj.name` of each object a tree may be, `arr[i]` of each
 * array), as the member would read it there: the alternative's path, holders, keys, conditions and containers kept, its
 * uncertainty that of the parent's (a reader adds the parent's `complete` and `lost`). `member` is where the read is
 * written.
 */
export function discoverMember(
  alt: Alternative,
  name: string | number,
  member: Node,
  budget: Budget = { left: MAX_DISCOVERY_STATES }
): Discovery {
  const read = typeof name === 'number' ? { index: name } : { names: [name] }
  const s: State = {
    ...start(alt.node, alt.scope),
    proj: [{ ...read, member, scope: alt.scope, segment: [] }],
    followed: alt.followed,
    segment: alt.bound,
    holders: alt.holders,
    keys: alt.keys,
    conditions: alt.conditions,
    containers: alt.containers,
    asConst: alt.asConst,
    member: alt.member,
  }
  return run([s], new Set(), budget, 0)
}

/**
 * An element written in an array literal a discovery found (`[...base, { column: 'a' }]`), read as `discoverMember` reads
 * a member, whatever index it lands at: a spread before it shifts the index, not what the element is (conf67 F13).
 */
export function discoverElement(
  alt: Alternative,
  element: Node,
  budget: Budget = { left: MAX_DISCOVERY_STATES }
): Discovery {
  const s: State = {
    ...start(element, alt.scope),
    followed: alt.followed,
    holders: [...alt.holders, ...alt.bound],
    keys: alt.keys,
    conditions: alt.conditions,
    containers: alt.containers,
    asConst: alt.asConst,
    member: true,
  }
  return run([s], new Set(), budget, 0)
}

function start(node: Node, scope: Scope): State {
  return {
    node,
    scope,
    proj: [],
    followed: [],
    segment: [],
    holders: [],
    keys: [],
    conditions: [],
    containers: [],
    asConst: false,
    member: false,
    defaults: [],
  }
}

function run(initial: State[], active: Set<Binding>, budget: Budget, depth: number): Run {
  const out: Run = {
    alternatives: [],
    complete: true,
    lost: false,
    gaps: [],
    provenance: [],
    budget,
    opaque: false,
    missing: [],
  }
  const seen = new Set<string>()
  const pending: State[] = []
  let spent = false
  const push = (states: State[]): void => {
    // in the order they are written; a state is charged before it is kept, so that past the bound nothing more is
    // materialized (the states left are dropped: `lost`)
    for (const s of [...states].reverse()) {
      const key = signature(s)
      if (spent || seen.has(key)) continue
      seen.add(key)
      if (--budget.left < 0) {
        gap(out, 'unsupported', s.node, s.scope)
        spent = true
        continue
      }
      pending.push(s)
    }
  }
  push(initial)
  for (let s = pending.pop(); s && !spent; s = pending.pop())
    push(step(s, active, budget, depth, out))
  return out
}

function gap(
  out: Discovery,
  kind: GapKind,
  node: Node,
  scope: Scope,
  cause: Pick<Gap, 'key' | 'binding'> = {}
): void {
  out.gaps.push({ kind, node, scope, ...cause })
  out.complete = false
  if (kind === 'unsupported') out.lost = true
}

function alternative(s: State, absent?: true): Alternative {
  return {
    node: s.node,
    scope: s.scope,
    followed: s.followed,
    asConst: s.asConst,
    member: s.member,
    keys: s.keys,
    conditions: s.conditions,
    holders: s.holders,
    bound: s.segment,
    containers: s.containers,
    ...(absent ? { absent } : {}),
    ...(s.kept ? { kept: s.kept } : {}),
  }
}

/** Where a state goes: the states it expands to, or none when it is an alternative (put in `out`) or dropped. */
function step(s: State, active: Set<Binding>, budget: Budget, depth: number, out: Run): State[] {
  const at: State = { ...s, node: unwrapValue(s.node), asConst: s.asConst || isAsConst(s.node) }
  const node = at.node
  switch (node.type) {
    case 'Identifier':
      return follow(at, active, budget, depth, out)
    case 'ConditionalExpression': {
      const conditions = [
        ...s.conditions,
        { node: node.test as Node, scope: s.scope, member: node },
      ]
      return [node.consequent as Node, node.alternate as Node].map((n) => ({
        ...at,
        node: n,
        conditions,
      }))
    }
    case 'LogicalExpression':
      // a default a pattern writes (`ast.ts`), not one the program does: its left is replaced where it is `undefined`
      if (node.default) {
        return [
          { ...at, node: node.left as Node, defaults: [...s.defaults, s.proj.length] },
          { ...at, node: node.right as Node },
        ]
      }
      break
    case 'MemberExpression':
      return select(at, active, budget, depth, out)
  }
  return settle(at, active, budget, depth, out)
}

/** A value discovery follows no further: an alternative, or the object of the member reads left to apply. */
function settle(s: State, active: Set<Binding>, budget: Budget, depth: number, out: Run): State[] {
  // `undefined` where a default replaces it is no value, but what chose it is evidence of what the default stands for
  if (s.defaults.includes(s.proj.length) && isUndefinedLiteral(s.node, s.scope)) {
    out.provenance.push(alternative(s))
    return []
  }
  if (s.proj.length > 0) return project(s, active, budget, depth, out)
  out.alternatives.push(alternative(s))
  return []
}

/** A name: the binding it reads (`expand`), or the name as it is where it reads none. */
function follow(s: State, active: Set<Binding>, budget: Budget, depth: number, out: Run): State[] {
  const b = s.scope.resolve(s.node.name as string)
  if (!b || b.namespace !== undefined) return settle(s, active, budget, depth, out)
  if (active.has(b) || s.followed.includes(b)) {
    // a value that reads itself has no end: an alternative as it is, unless a member is read out of it
    if (s.proj.length > 0) gap(out, 'unsupported', s.node, s.scope, { binding: b })
    else out.alternatives.push(alternative(s))
    return []
  }
  return expand(s, b, active, budget, depth, out) ?? settle(s, active, budget, depth, out)
}

/**
 * The one expansion of a binding, a name's (`follow`) and a namespace export's (`exported`) alike: what initialized it
 * (`Binding.init`, `Binding.source`, each repeated `var`), and a declared finite set with the initializer it hides kept
 * as provenance (`Discovery.provenance`: the type bounds the value, the initializer says what holds it). What its module
 * assigns it after the declaration (`isWritten`) is dropped (`lost`), and so is a value of no initializer; a default is
 * the caller's value otherwise, which nothing here writes (`external`). `undefined` where nothing gives it a value.
 */
function expand(
  s: State,
  b: Binding,
  active: Set<Binding>,
  budget: Budget,
  depth: number,
  out: Run
): State[] | undefined {
  const followed = [...s.followed, b]
  const segment = [...s.segment, b]
  const at = (source: Node, scope: Scope): State => ({
    ...s,
    node: source,
    scope,
    followed,
    segment,
    asConst: false,
  })
  const values: { source: Node; scope: Scope }[] = []
  if (b.init) {
    values.push({ source: b.init, scope: b.scope })
    // precision loss: a set of more than `MAX_RESOLVED_VALUES` literals is unresolved as a whole, and its initializer is
    // not read
    const wide = b.init.type === LITERAL_TYPES && b.init.values.length > MAX_RESOLVED_VALUES
    if ((b.init.type === LITERAL_TYPES || b.init.type === COLUMN_LIST) && b.source && !wide) {
      // the initializer is read in a run of its own on the same budget, whose gaps say nothing of the set's values
      const sub = run([at(b.source, b.scope)], active, budget, depth)
      out.provenance.push(...sub.alternatives, ...sub.provenance)
    }
  } else {
    if (b.scope.host?.isWritten(b)) gap(out, 'unsupported', s.node, s.scope, { binding: b })
    else if (b.partial) gap(out, 'external', s.node, s.scope, { binding: b })
    if (b.source) values.push({ source: b.source, scope: b.scope })
  }
  values.push(...(b.redeclared ?? []))
  return values.length === 0 ? undefined : values.map((v) => at(v.source, v.scope))
}

/** The member reads that discovery does not read into: the alternative is the outermost member as it is. */
function opaque(s: State, out: Run): State[] {
  const outer = s.proj[0]
  // a spread whose base is not read may write the property or not (`construct`)
  if (s.optional !== undefined) out.opaque = true
  out.alternatives.push(
    alternative(
      outer ? { ...s, node: outer.member, scope: outer.scope, segment: outer.segment } : s
    )
  )
  return []
}

/**
 * A member: the exports a namespace key names, or the object it reads, with the read to apply to each of its alternatives
 * (a static key, each string a computed key may be, an index, each element of a loop). A computed key selects the value
 * (`Alternative.keys`): a key whose discovery is not complete may name more (`key`, and `Select.partial`: what it may name
 * besides is read where the object is, `project`), and one that lost a value may name anything (`unsupported`).
 */
function select(s: State, active: Set<Binding>, budget: Budget, depth: number, out: Run): State[] {
  const member = s.node
  const object = unwrapValue(member.object as Node)
  const namespace =
    object.type === 'Identifier' ? s.scope.resolve(object.name as string)?.namespace : undefined
  const property = member.property as Node
  const key = staticKey(member)
  let keys = s.keys
  let kept: Kept | undefined
  let read: Pick<Select, 'names' | 'index' | 'loop'>
  if (member.loop && namespace === undefined) read = { loop: true }
  else if (key !== undefined) read = { names: [key] }
  else if (!member.computed) return opaque(s, out)
  else if (
    namespace === undefined &&
    property.type === 'Literal' &&
    Number.isInteger(property.value) &&
    (property.value as number) >= 0
  ) {
    read = { index: property.value as number }
  } else {
    const path = new Set([...active, ...s.followed])
    const keyFound = discover(property, s.scope, path, budget)
    const found = stringsOf(keyFound, path)
    const k: Key = { node: property, scope: s.scope, member, names: found.values, found: keyFound }
    keys = [...keys, k]
    if (found.lost) gap(out, 'unsupported', property, s.scope, { key: k })
    // precision loss: what else an incomplete key names out of a namespace is an export discovery does not read, which
    // is dropped (`lost`), as it is out of a literal (`project`)
    else if (!found.complete)
      gap(out, namespace === undefined ? 'key' : 'unsupported', member, s.scope, { key: k })
    if (namespace !== undefined && found.values.length === 0) return opaque(s, out)
    read = { names: found.values, ...(found.complete ? {} : { partial: true as const }) }
    if (namespace !== undefined && keyFound.alternatives.some((a) => a.kept)) {
      const shown = { ...keyFound, alternatives: keyFound.alternatives.filter((a) => !a.kept) }
      const selected = stringsOf(shown, path).values
      kept = { key: k, names: found.values.filter((v) => !selected.includes(v)) }
    }
  }
  if (namespace !== undefined)
    return exported({ ...s, keys }, namespace, read.names ?? [], active, budget, depth, out, kept)
  const sel: Select = { ...read, member, scope: s.scope, segment: s.segment }
  return [
    {
      ...s,
      node: member.object as Node,
      proj: [...s.proj, sel],
      segment: [],
      keys,
      asConst: false,
    },
  ]
}

/** The names a namespace key holds only as values kept before a spread (`Alternative.kept`), and the key. */
interface Kept {
  key: Key
  names: string[]
}

/**
 * The exports `ns.name` may read, each a binding expanded as a name's is (`expand`). A name no export is selects what does
 * not resolve, unless the key holds it only as a kept value (`kept`): that is a loss at the key (conf69 F9).
 */
function exported(
  s: State,
  namespace: string,
  names: string[],
  active: Set<Binding>,
  budget: Budget,
  depth: number,
  out: Run,
  kept?: Kept
): State[] {
  const next: State[] = []
  for (const name of names) {
    const b = s.scope.host?.exportOf(namespace, name)
    if (!b || active.has(b) || s.followed.includes(b)) {
      const lost = !b && kept?.names.includes(name) ? { key: kept.key } : {}
      gap(out, 'unsupported', s.node, s.scope, b ? { binding: b } : lost)
      // the key the name is read with is evidence of it: a held one may hold another name (conf71 F9)
      out.provenance.push(alternative(s))
      continue
    }
    const values = expand(s, b, active, budget, depth, out)
    // an export nothing in the program gives a value (`export declare const`) is one discovery does not see
    if (values) next.push(...values)
    else opaque(s, out)
  }
  return next
}

/**
 * The next member read applied to a value discovery follows no further: a property of an object literal (`construct`),
 * an element of an array literal where nothing before it shifts the index, each element a loop takes of one (all of them,
 * where nothing else may be iterated: a tuple `as const` or one written in the loop head, with no spread or hole). A value
 * discovery does not read into (a parameter, a call) leaves the member as it is (`opaque`); one it does not read the
 * member out of (an index of an object, a logical expression), or a key that may name more than it finds into a literal,
 * is `lost`.
 */
function project(s: State, active: Set<Binding>, budget: Budget, depth: number, out: Run): State[] {
  const sel = s.proj[s.proj.length - 1]!
  const rest = s.proj.slice(0, -1)
  const node = s.node
  const value = (n: Node): State => projected(s, sel, rest, n)
  if (sel.partial && (node.type === 'ObjectExpression' || node.type === 'ArrayExpression')) {
    // precision loss: what else an incomplete key names out of a literal is dropped, a hook it may select there or not
    // (the known names are read all the same, a property or an element: conf69 F4)
    gap(out, 'unsupported', sel.member, sel.scope, {
      key: { node: sel.member.property as Node, scope: sel.scope, member: sel.member },
    })
    // a key that names nothing found reads no value, but what it is read out of is evidence of it (a held one may change)
    if (sel.names!.length === 0) {
      out.provenance.push(alternative(s))
      return []
    }
  }
  if (node.type === 'ObjectExpression' && sel.names)
    return construct(s, sel, rest, active, budget, depth, out)
  const element = (index: number): State[] => {
    const elements = node.elements as (Node | null)[]
    if (elements.slice(0, index + 1).some((e) => e?.type === 'SpreadElement')) {
      gap(out, 'unsupported', sel.member, sel.scope)
      return []
    }
    const e = elements[index]
    if (e) return [value(e)]
    absence(s, sel, rest, out)
    return []
  }
  if (node.type === 'ArrayExpression' && sel.index !== undefined) return element(sel.index)
  if (node.type === 'ArrayExpression' && sel.names) {
    // a name that is an index (`a['0']`, a key that may be `'0'`) reads the element; any other (`length`, a method) is a
    // member discovery does not read into
    const indices = sel.names.filter((n) => String(Number(n)) === n && Number.isInteger(Number(n)))
    const next = indices.flatMap((n) => (Number(n) >= 0 ? element(Number(n)) : []))
    if (indices.length < sel.names.length) opaque(s, out)
    return next
  }
  // `undefined` and `null` have no member: an optional member of one is `undefined`, the chain ending there, and a spread
  // of one writes nothing
  if (
    (sel.member.optional || s.optional === rest.length) &&
    (isUndefinedLiteral(node, s.scope) || (node.type === 'Literal' && node.raw === 'null'))
  ) {
    absence(s, sel, rest, out, true)
    return []
  }
  if (node.type === 'ArrayExpression' && sel.loop) {
    const elements = node.elements as (Node | null)[]
    const values = elements.filter((e): e is Node => e !== null && e.type !== 'SpreadElement')
    // charged before the states are made: past the budget, none is
    if (values.length > budget.left) {
      gap(out, 'unsupported', sel.member, sel.scope)
      return []
    }
    if (values.length < elements.length) gap(out, 'unsupported', sel.member, sel.scope)
    else if (!(s.asConst || s.segment.length === 0)) gap(out, 'external', sel.member, sel.scope)
    return values.map(value)
  }
  if (node.type === 'ObjectExpression' || node.type === 'LogicalExpression') {
    gap(out, 'unsupported', sel.member, sel.scope)
    return []
  }
  return opaque(s, out)
}

/** The value a member read finds: what it holds is read with what remains of the member reads. */
function projected(s: State, sel: Select, rest: Select[], node: Node): State {
  const next: State = {
    ...s,
    node,
    proj: rest,
    segment: sel.segment,
    holders: [...s.holders, ...s.segment],
    containers: container(s),
    member: true,
    // a default applies to the value its left is read to, wherever that is read from
    defaults: s.defaults.filter((d) => d <= rest.length),
  }
  // the property a spread may write is read: what it holds is a value, not the spread's absence
  if (s.optional === undefined || rest.length <= s.optional) delete next.optional
  return next
}

/** The containers of what a member read finds in `s`: its object literal, inline or bound, is one. */
function container(s: State): State['containers'] {
  return s.node.type === 'ObjectExpression'
    ? [...s.containers, { node: s.node, scope: s.scope }]
    : s.containers
}

/**
 * A member read that finds nothing: `undefined`, an alternative (`Alternative.absent`) where it is the value or where an
 * optional member reads it (`a.b?.c` short-circuits to `undefined`), nothing where a default replaces it or a member is
 * read out of it (that throws), and the spread's absence, with what reached it, where a spread is read for the property it
 * may write (`construct`). `chained` where an optional member reads a nullish base: the chain ends there.
 */
function absence(
  s: State,
  sel: Select,
  rest: Select[],
  out: Run,
  chained = false,
  unproven = false
): void {
  const holders = [...s.holders, ...s.segment]
  const absent = (state: State): Alternative => ({
    ...alternative(state, true),
    ...(unproven ? { unproven: true as const } : {}),
  })
  if (s.optional === rest.length) {
    out.missing.push(absent({ ...s, holders }))
    return
  }
  // a default replaces it, at whatever depth the members read out of the default are (`{ p: e = { v } } = t; e.v`): no
  // value, but the evidence of the absence it stands for (a held object may come to hold one, conf69 F1)
  if (rest.length > 0 && s.defaults.includes(rest.length)) {
    out.provenance.push(
      absent({
        ...s,
        node: sel.member,
        scope: sel.scope,
        segment: sel.segment,
        holders,
        member: true,
      })
    )
    return
  }
  // the member that reads the missing value: an optional one ends the chain there, whatever follows it
  if (!chained && rest.length > 0 && !rest[rest.length - 1]!.member.optional) return
  const outer = rest[0] ?? sel
  const value = absent({
    ...s,
    node: outer.member,
    scope: outer.scope,
    segment: outer.segment,
    holders,
    member: true,
  })
  // a default replaces it: no value, but the evidence of the absence it stands for (a held object may come to hold one)
  if (s.defaults.includes(0)) out.provenance.push(value)
  else out.alternatives.push(value)
}

/**
 * What a write of a property leaves (`construct`): values to follow, those a spread was read to with the provenance its
 * discovery kept, and its gaps.
 */
interface Write {
  states: State[]
  alternatives: Alternative[]
  provenance: Alternative[]
  gaps: Gap[]
}

/**
 * Object construction: the properties `sel` reads out of an object literal, each in source order. A property written as
 * such (a name, a literal, an inline string: `writtenKey`) is a definite write, which replaces the values before it; a
 * spread is read for the property in a discovery of its own (bounded by `SPREAD_DEPTH`), and a computed key that may name
 * it is discovered. A write is definite only where the syntax proves it (`provenProperty` of an inline object literal
 * spread), never because a discovery agrees: an uncertain write keeps the values before it. What may write any property
 * (a prototype setter, a spread past the bound) is `lost` unless a definite write follows it. With no definite write, the
 * property may be absent (`absence`).
 * Precision loss: a spread of a binding, and a computed key that is not an inline string, keep the values before them,
 * whatever they are found to write.
 */
function construct(
  s: State,
  sel: Select,
  rest: Select[],
  active: Set<Binding>,
  budget: Budget,
  depth: number,
  out: Run
): State[] {
  const next: State[] = []
  const path = new Set([...active, ...s.followed])
  for (const name of sel.names as string[]) {
    let writes: Write[] = []
    let written = false
    // a spread found to write the property wherever it is read, which is no proof (`provenProperty`): the absence it leaves
    // is `unproven` (conf69 F2)
    let unproven = false
    let unknown: Node | undefined
    // since the last definite write, the computed keys found to name another property and the spreads found not to
    // write it: what survives them depends on what they hold, conditions and holders of it (`held` reads a held one)
    let passed: Key[] = []
    let passedHolders: Binding[] = []
    // the writes `keep` already marked, which it does not mark again (conf71 F13)
    let marked = 0
    const keep = (): void => {
      writes = [
        ...writes.slice(0, marked),
        ...writes.slice(marked).map((w) => ({
          ...w,
          states: w.states.map((x) => ({ ...x, kept: true as const })),
          alternatives: w.alternatives.map((a) => ({ ...a, kept: true as const })),
        })),
      ]
      marked = writes.length
    }
    const write = (w: Write, definite: boolean): void => {
      if (definite) {
        writes = [w]
        marked = 0
        written = true
        unknown = undefined
        passed = []
        passedHolders = []
      } else {
        writes.push(w)
      }
    }
    for (const p of s.node.properties as Node[]) {
      if (p.type === 'SpreadElement') {
        if (depth >= SPREAD_DEPTH) {
          unknown = p
          continue
        }
        const spread: State = {
          ...s,
          node: p.argument as Node,
          proj: [...rest, { ...sel, names: [name] }],
          segment: [],
          holders: [...s.holders, ...s.segment],
          containers: container(s),
          asConst: false,
          defaults: s.defaults.filter((d) => d <= rest.length),
          optional: rest.length,
        }
        const sub = run([spread], active, budget, depth + 1)
        if (sub.opaque && s.optional !== undefined) out.opaque = true
        const missing = sub.missing.length > 0
        // a spread found to write nothing contributes no value, only the evidence its absence rests on
        if (!(missing && !sub.opaque && sub.complete && sub.alternatives.length === 0)) {
          const argument = unwrapValue(p.argument as Node)
          const proven =
            argument.type === 'ObjectExpression' &&
            typeof provenProperty(argument, s.scope, name) === 'object'
          // an absence the spread's own source leaves unproven (a computed key or a spread that writes it) is no absence
          // that reads past the write: the spread still writes the property wherever it is read (r73)
          const absent = sub.missing.some((a) => !a.unproven)
          const everywhere = !absent && !sub.opaque && sub.complete
          // what is written before a spread found to write the property wherever it is read is kept (no proof). Precision
          // loss: the absence the source leaves unproven is kept, as an unproven one, beside the values it keeps (r73)
          if (everywhere && !proven) keep()
          write(
            {
              states: [],
              alternatives: sub.alternatives,
              provenance: sub.provenance,
              gaps: sub.gaps,
            },
            proven && everywhere && !missing
          )
          if (!sub.opaque && sub.missing.every((a) => a.unproven)) unproven = true
        } else {
          out.provenance.push(...sub.provenance)
        }
        for (const a of sub.missing) {
          passed.push(...[...a.keys, ...a.conditions].filter((k) => !s.keys.includes(k)))
          passedHolders.push(...a.holders.filter((b) => !s.holders.includes(b)))
        }
        continue
      }
      if (p.type !== 'Property' || isProtoSetter(p)) {
        unknown = p
        continue
      }
      const value = (keys: Key[]): State => ({ ...projected(s, sel, rest, p.value as Node), keys })
      const k = writtenKey(p)
      if (k !== undefined) {
        if (k === name) {
          write({ states: [value(s.keys)], alternatives: [], provenance: [], gaps: [] }, true)
        }
        continue
      }
      const keyFound = discover(p.key as Node, s.scope, path, budget)
      const found = stringsOf(keyFound, path)
      const key: Key = { node: p.key as Node, scope: s.scope, member: p, found: keyFound }
      if (found.complete && !found.values.includes(name)) {
        passed.push(key)
        continue
      }
      // precision loss (conf71 F2, F9): a complete key that names only this property writes it, which is no proof (it is
      // no inline string): what is written before it is kept, and the absence where nothing else writes it is unproven
      if (found.complete && found.values.every((v) => v === name)) {
        keep()
        unproven = true
      }
      const lost: Gap[] = found.lost
        ? [{ kind: 'unsupported', node: p.key as Node, scope: s.scope, key }]
        : []
      // never definite: a computed key that is not an inline string may name another (`provenProperty`)
      write(
        { states: [value([...s.keys, key])], alternatives: [], provenance: [], gaps: lost },
        false
      )
    }
    if (unknown) gap(out, 'unsupported', unknown, s.scope)
    const survive = <T extends { conditions: Key[]; holders: Binding[] }>(x: T): T => ({
      ...x,
      conditions: [...x.conditions, ...passed],
      holders: [...x.holders, ...passedHolders],
    })
    for (const w of writes) {
      for (const g of w.gaps) gap(out, g.kind, g.node, g.scope, g)
      out.alternatives.push(...w.alternatives.map(survive))
      out.provenance.push(...w.provenance.map(survive))
      next.push(...w.states.map(survive))
    }
    if (!written) absence(survive(s), sel, rest, out, false, unproven)
  }
  return next
}

/**
 * Why discovery leaves an expression's strings incomplete (`discoverStrings`), for a message. Best effort: it names the
 * first thing that stops the resolution.
 */
export function explainUnresolved(node: Node, scope: Scope, depth = 0): string {
  const { node: n, scope: s } = followConst(node, scope)
  if (depth > 4) return 'too deeply nested'
  switch (n.type) {
    case 'Identifier': {
      const b = s.lookup(n.name)
      if (!b) return `'${n.name}' is not declared in the file`
      if (b.imported) {
        return s.host?.resolveImport(b)
          ? `'${n.name}' is imported but is not a const with a literal value`
          : `the import of '${n.name}' from '${b.imported.specifier}' could not be resolved`
      }
      if (b.annotated) return `'${n.name}' is declared with a wide type`
      return `'${n.name}' is not a const with a literal value (a parameter, let, declared or destructured binding)`
    }
    case 'TemplateLiteral': {
      for (const e of n.expressions as Node[]) {
        const state: StringsState = { complete: true }
        const budget = { left: MAX_DISCOVERY_STATES }
        if (!substitutionStrings(e, s, new Set(), state, budget) || !state.complete) {
          return `a template substitution: ${explainUnresolved(e, s, depth + 1)}`
        }
      }
      return `a template with more than ${MAX_RESOLVED_VALUES} combinations`
    }
    case 'BinaryExpression':
      return 'concatenation is not resolved'
    case 'CallExpression': {
      const callee = n.callee as Node
      const method = callee.type === 'MemberExpression' ? staticKey(callee) : undefined
      return method === 'join' ? '.join() is not resolved' : 'the value is a call'
    }
    case 'MemberExpression':
      return 'a property that is not a const with a literal value'
    case 'ConditionalExpression':
      return discoverStrings(n.consequent, s).complete
        ? explainUnresolved(n.alternate, s, depth + 1)
        : explainUnresolved(n.consequent, s, depth + 1)
    case 'ObjectExpression':
      return 'an object, not a string'
    case 'ArrayExpression':
      return 'an array, not a string'
    case COLUMN_LIST:
      return 'a list of columns, not a string'
    case LITERAL_TYPES:
      return `a type of more than ${MAX_RESOLVED_VALUES} literals`
    default:
      return `a ${n.type} is not a literal`
  }
}

/** A property's key as written, `undefined` for a computed key (`writtenKey` reads an inline string one). */
function propertyKey(prop: Node): string | undefined {
  const key = prop.key as Node
  if (prop.computed) return undefined
  // `__proto__: v` sets the prototype of the object: no own property, and anything it holds is inherited, so no key of
  // the object is proven absent (precision loss: neither is one of an object that only sets it to `null`)
  if (isProtoSetter(prop)) return undefined
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal') return String(key.value)
  return undefined
}

/** `{ __proto__: v }` and `{ '__proto__': v }`: the one form of the key that is no data property (not a method, a shorthand or a computed key). */
function isProtoSetter(p: Node): boolean {
  const key = p.key as Node
  return (
    p.kind === 'init' &&
    !p.computed &&
    !p.method &&
    !p.shorthand &&
    (key.type === 'Identifier' ? key.name : key.value) === '__proto__'
  )
}

/** What an rpc `args` object (or a `match` object, or an options object) is read to send. */
export interface Sent {
  /** The keys the request may send, sorted; `null` when they are not known */
  keys: string[] | null
  /** The keys of `keys` that may be absent, sorted: a subset */
  maybe: string[]
  /** Where the object may differ from what is written when the request is sent, if anywhere */
  unstable?: Node
  /**
   * Whether anything is sent, whatever the keys are named (`{ [f()]: v }`, or a computed key that is no proven string and
   * so names each candidate as a maybe-key): what every property of an alternative is written to send (`presence`) says
   * it for that alternative, and it is sure or none only where every alternative is (an empty object sends nothing).
   * Absent where the keys are not known otherwise.
   */
  sends?: 'none' | 'maybe' | 'sure'
  /**
   * The object is recovered through a held key (`Classified.recovered`): the key may select another, so every key set
   * the function takes is planned too (`keys: null`), beside `keys`
   */
  open?: true
  /**
   * The first computed key that may name more than the candidates it is found to name (`open`): the keys planned are a
   * guess of what it sends, where the use warns (a `match` reports the key unresolved instead)
   */
  guessed?: Node
}

type Presence = 'sure' | 'maybe' | 'absent'

const FUNCTIONS = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
  'ClassExpression',
  'ClassDeclaration',
])

/**
 * How a value is reached, which decides what in it counts (`callable`): `own` the value itself, `copy` the own properties
 * a spread copies (`{ ...v }`: not `v` itself, not its prototype), `inherit` a prototype, which a lookup follows to the
 * end of its chain (`__proto__: v`: the properties of `v` and of the prototypes of `v`, not `v` itself).
 */
type Way = 'own' | 'copy' | 'inherit'

/**
 * Whether a value is no data the request sends, whatever the proof reads of it (`Binding.source`): a function or a class,
 * which the serialization drops, and an object with a `toJSON`, which replaces it, written in the object, copied by a
 * spread of one, or inherited through its prototypes (`__proto__: v`, followed down the chain: a lookup reads the
 * prototype of a prototype, a spread copies the own properties of what it spreads and no prototype). A value is read at
 * each alternative it was written as (`discover`: a name, a tuple element, a member of each, each element of a loop,
 * each alternative of a conditional, each export a namespace key names). Excluding a hook is evidence: where the
 * discovery lost a value the program writes (`Discovery.lost`: a member it cannot project, an element a spread shifts, a
 * variable written again) the value may be one, whatever the alternatives it found hold. What the program does not write (the
 * value a caller passes for a default, an element pushed into an array nothing else reads) is assumed ordinary. Not the function body: it is a maybe-key and a warning, as for a function written in place.
 * A logical expression may hold a function in either alternative.
 * Each value is visited once per way it is reached (`Way`): `flag ? { ...f } : f` reads the function that is spread, which
 * has no `toJSON` of its own, and the function that is not. Precision loss: a function behind `as T` is not seen, and
 * neither is a `toJSON` that a computed key, a call or a property of a parameter writes; an alternative that a condition
 * never selects warns all the same, and so does a value whose walk lost one though nothing in it is a hook.
 *
 * Serialization boundary: a value the scanner does not see (a parameter, a call result, an `opaque` import) is assumed to
 * serialize ordinarily, with no `toJSON` and no function in it; only the evidence visible here keeps a warning.
 */
function callable(
  node: Node,
  scope: Scope,
  way: Way = 'own',
  seen = new Map<Node, Set<Way>>(),
  found: Discovery = discover(node, scope)
): boolean {
  return (
    found.lost ||
    found.alternatives.some(({ node: n, scope: s, absent }) => {
      if (absent) return false
      const reached = seen.get(n) ?? new Set<Way>()
      seen.set(n, reached)
      if (reached.has(way)) return false
      reached.add(way)
      if (FUNCTIONS.has(n.type)) return way === 'own'
      if (n.type === 'LogicalExpression') {
        return callable(n.left as Node, s, way, seen) || callable(n.right as Node, s, way, seen)
      }
      return (
        n.type === 'ObjectExpression' &&
        (n.properties as Node[]).some((p) =>
          p.type === 'SpreadElement'
            ? callable(p.argument as Node, s, 'copy', seen)
            : p.type === 'Property' &&
              (isProtoSetter(p)
                ? way !== 'copy' && callable(p.value as Node, s, 'inherit', seen)
                : mayBeHook(p, s))
        )
      )
    })
  )
}

/**
 * Whether a property may be named `toJSON`: it is written so, or a computed key may name it (`discoverStrings`: any of
 * the finite alternatives of the key). Hook
 * detection only: the visible evidence of a hook is a warning, whichever alternative the key holds. An annotated key
 * (`const key: string = 'toJSON'`) is read at its initializer: the annotation hides no hook the code shows. Excluding
 * the hook is evidence: a key whose discovery is incomplete (a parameter of type `string`, a call, a variable
 * written again, a loop over an array that is no tuple, a default) may name it as well, whatever it was found to name:
 * silence on a key the scanner does not see is a defect. Precision loss: such a computed key in an argument object warns,
 * whatever it names.
 */
function mayBeHook(p: Node, scope: Scope): boolean {
  if (!p.computed) return propertyKey(p) === 'toJSON'
  const key = discoverStrings(p.key as Node, scope)
  return !key.complete || key.values.includes('toJSON')
}

/**
 * Whether a property is sent, read from the way it is written and nothing else (evidence that its source is held adds a
 * warning, never a different answer). A value is sent for sure when it is a primitive literal that is not `undefined`
 * (`literal`, or an alias of one), an object or an array, a template, or another form that is never `undefined`
 * (`mayBeUndefined`: a binary or unary operator, a `new`). It is absent when it is written `undefined` (the SDK drops
 * it). Anything else may be either: a conditional or a logical expression, a name, a parameter, a member, a call, a value
 * the scanner does not see, a getter, and a function (a method too), which the serialization drops.
 * Precision loss: a member read out of an object the scanner does not read (`opts.p` of an opaque `opts`) and a function
 * may be either, though the member may be sent as written. A member of a held object the scanner reads is answered from
 * what is written there; the held source only warns.
 */
function presence(value: Classified | undefined, unsent: boolean): Presence {
  if (!value || unsent || value.recovered) return 'maybe'
  const read = value.kind !== 'opaque'
  if (read && isUndefinedLiteral(value.node, value.scope)) return 'absent'
  if (value.kind === 'literal') return 'sure'
  // what is written is sent unless it may be `undefined`. A member read out of an object the scanner does not prove is not
  // what is written there: the property it reads may be undefined
  return (!read && value.via === 'member') || mayBeUndefined(value.node) ? 'maybe' : 'sure'
}

/** `{ 0: v }`: a key written as a number, which the consumer's types read as a number, not a string */
function isNumericKey(p: Node): boolean {
  const key = p.key as Node
  return key.type === 'Literal' && typeof key.value === 'number'
}

/**
 * The keys an rpc `args` object (or a `match` object) serializes. The SDK drops a key whose value is `undefined` from
 * the request, so a key written `undefined` is absent, and the other keys are sent for sure or may be (`presence`: what
 * is written says, and the scanner has no types, so a parameter, a call, an import or a `let` may hold `undefined`, an
 * array or an object may not). The keys are unknown (`keys` is `null`) when no alternative of the argument is an object
 * literal (`discover`: a parameter, a call), or a computed key names no string; with a key that cannot be named only,
 * `sends` says whether anything is sent all the same.
 *
 * The keys are a candidate where `unstable` is set, the object literal as it is written: a POST request keeps the
 * object it is given and serializes it when it runs, and `match` reads it when it is called, so a change of the object
 * before that moves the keys. `unstable` is the node where that may happen, the first of: the object itself when its
 * source is held (`changed`: an object that something else reads, an export, another file's, reached through whatever
 * shape: `held`), an annotated one, one with a spread, or one an alternative of which is unknown; a computed key that is; a value that is, where it is not sent for sure (what is written there may
 * be gone, or may have appeared: `{ p: opts.p }`, `{ p: on ? opts.p : 1 }`), or that is a held object or array (a
 * serialization hook it came to hold may drop it); a function or a serialization hook it may hold (`callable`: a method
 * too, a function in either alternative of a conditional, a `toJSON` in a prototype: it is dropped, and what the object
 * holds is not what is written); a `__proto__` key (the types name it, the request does not send it); a numeric key (the
 * request sends it, the types name it as a number, which the consumer does not read); an accessor (it runs when the
 * request reads the object, and may add a key through a write TypeScript checks: the keys written are no proof that the
 * set is complete); the object when its keys are not known. An `opaque` value does not make it unstable: it is a
 * maybe-key where it may be `undefined`, planned for both, and so is every key of an `opaque` object (the object a member
 * path reaches, or one with an accessor, a method or a prototype setter: the scanner does not prove its contents). A
 * caller that grades a request by the keys (a `match` that sends nothing, the call an rpc answers with a row) must not
 * take them for what is sent there, and warns.
 *
 * `keys` and `maybe` are the call's one key interval, which grades and plans alike: every key set the request may send
 * holds the keys of `keys` not in `maybe` (established present) and lies within `keys` (every candidate the resolvers
 * recover, less the keys established absent). Withholding evidence only moves a key into `maybe`, so it widens the
 * interval and never drops a key set it held: the generator plans the interval, exactly within the enumeration bound and
 * as a range past it (`variantsOf`, `rangesOf`), so no planned key set depends on how much a resolver finds out.
 *
 * The interval is that of every object literal the argument may be (`discover`): a key is established present where every
 * one of them establishes it, and a candidate where any may send it. Discovery never moves a key that was uncertain into
 * the keys sent for sure without positive evidence: a key is established only in an alternative the proof grammar reads
 * (`eligible`), never one a key that is not proven selected (`unprovenKey`), and a property written as a member of a held
 * object stays a maybe-key whatever the key names. Where an alternative may be any object (one that is no object
 * literal, an annotated binding, a discovery that is not complete, a spread, a computed key that may name more, a key that
 * is not proven) the argument is `open`, so the coverage of an argument the scanner does not read is kept beside them.
 *
 * Precision loss: an object read again is unstable though the read may not change it.
 */
export function argumentKeys(
  node: Node,
  scope: Scope,
  access: Access,
  found: Discovery = discover(node, scope)
): Sent {
  const unknown: Sent = { keys: null, maybe: [], unstable: node }
  const objects = found.alternatives.filter((a) => !a.absent && a.node.type === 'ObjectExpression')
  if (objects.length === 0) return unknown
  const seen = new Map<Node, boolean>()
  const partial = !found.complete || objects.length < found.alternatives.length
  const annotated = found.alternatives.some((a) => a.followed.some((b) => b.annotated))
  let unstable =
    partial ||
    annotated ||
    [...found.alternatives, ...found.provenance].some((a) => held(a, access, seen))
      ? node
      : undefined
  let open =
    partial || annotated || found.alternatives.some((a) => unprovenKey(a, access) !== undefined)
  let spread = false
  let unnamed = false
  let guessed: Node | undefined
  // an alternative that is no object literal (a parameter, `undefined`) establishes no key: what it sends is not known
  const sets: Map<string, Presence>[] = found.alternatives
    .filter((a) => a.absent || a.node.type !== 'ObjectExpression')
    .map(() => new Map())
  // whether each alternative sends anything, established for each before they are combined (conf69 F3: an empty object
  // sends nothing); one that is no object literal may send anything or nothing
  const sending: NonNullable<Sent['sends']>[] = sets.map(() => 'maybe')
  for (const object of objects) {
    const every: Presence[] = []
    // what the grammar does not read (`eligible`: an accessor, a method, a prototype setter, a binding that is annotated or
    // read again, a key that is not proven selected) grades every key as a maybe-key: held evidence is a warning, never
    // a stronger lower bound
    const unproven = !eligible(object, access) || unprovenKey(object, access) !== undefined
    const sent = new Map<string, Presence>()
    sets.push(sent)
    for (const p of object.node.properties as Node[]) {
      if (p.type !== 'Property') {
        // a spread may write any key or none, over the keys before it: what it is found to write is a candidate
        // (`objectKeys`). Precision loss: no key it writes is established
        for (const [k, v] of sent) if (v === 'sure') sent.set(k, 'maybe')
        for (const k of objectKeys(p.argument as Node, object.scope, found.budget).keys) {
          sent.set(k, 'maybe')
        }
        every.push('maybe')
        spread = true
        open = true
        continue
      }
      // a computed key is discovered once, for its grade and its names alike
      const keyFound = p.computed ? discover(p.key as Node, object.scope) : undefined
      const keyGrade = keyFound && classify(p.key as Node, object.scope, access, keyFound)
      if (keyGrade?.kind === 'changed') unstable ??= p.key as Node
      // `__proto__: v` is no own property, so the request never sends it, yet the consumer reads it as a key of the type: a
      // key that may be absent, which plans both key sets, and one the request may differ from what the types say of: the
      // key sets select different overloads of a function that has them (a warning). What a prototype that is no primitive
      // holds is inherited (a `toJSON` replaces the body). Precision loss: it warns where every overload agrees, and a
      // `match` of nothing else reads as maybe sending
      if (isProtoSetter(p)) {
        sent.set('__proto__', 'maybe')
        unstable ??= p.value as Node
        continue
      }
      // a getter or a method is not a value the scanner reads; a value is discovered once, for its grade and its hooks
      const valueFound =
        p.kind === 'init' && !p.method ? discover(p.value as Node, object.scope) : undefined
      const value = valueFound && classify(p.value as Node, object.scope, access, valueFound)
      const unsent =
        p.method === true ||
        (valueFound !== undefined &&
          callable(p.value as Node, object.scope, 'own', new Map(), valueFound))
      const state = unproven ? 'maybe' : presence(value, unsent)
      // a held source is a warning where the value is read out of it: a member is what the holder may have replaced, even
      // where it is written as a literal, and a value that may be `undefined` is not what the key says. It is one where the
      // value is the held object or array itself too (`{ config: shared }`): the key is there whatever `shared` holds, unless
      // what it came to hold drops it from the body (a `toJSON` that returns `undefined`), which no key set says. Precision
      // loss: the value of a held object that is no hook is no change of the request
      if (
        unsent ||
        p.kind !== 'init' ||
        (value?.kind === 'changed' &&
          (state !== 'sure' || value.via === 'member' || mayHoldObject(valueFound!.alternatives)))
      ) {
        unstable ??= p.value as Node
      }
      every.push(state)
      const key = keyFound ? undefined : writtenKey(p)
      if (key !== undefined) {
        // a numeric key is an own key of the request, and a key the consumer's types do not name as a string (`keyof A &
        // string` leaves the number out): it is planned with and without it unless it is written `undefined`, and the use
        // warns. Precision loss: it warns where every overload agrees, and the consumer's types (the key set without it)
        // may differ from the request (the one with it)
        const numeric = isNumericKey(p)
        if (numeric) unstable ??= p.value as Node
        // the last write of a key wins
        sent.set(key, numeric ? 'maybe' : state)
        continue
      }
      if (!keyFound) continue
      // a computed key discovery names may write each of its strings, over what was written before; one the grammar
      // proves a string (`provenString`: a literal or a private alias of one) is the last write of it
      const one = literalString(keyGrade!)
      if (one !== undefined) {
        sent.set(one, state)
        continue
      }
      const names = stringsOf(keyFound)
      if (!names.complete) {
        // a key that may name more may write any key, over each written before (precision loss: each is a maybe-key),
        // and the candidates it is found to name, if any, are a guess of what it sends: the key is where it may differ
        open = true
        for (const [k, v] of sent) if (v !== state) sent.set(k, 'maybe')
        guessed ??= p.key as Node
        if (names.values.length === 0) unnamed = true
      }
      for (const k of names.values) {
        const before = sent.get(k) ?? 'absent'
        sent.set(k, before === state ? state : 'maybe')
      }
    }
    sending.push(
      every.every((v) => v === 'absent')
        ? 'none'
        : every.every((v) => v === 'sure')
          ? 'sure'
          : 'maybe'
    )
  }
  // the object with a spread is unstable as a whole, as one with keys that cannot be named is
  if (spread) unstable = node
  // the interval of the alternatives: established where every one establishes a key, a candidate where any sends it
  const keys = [
    ...new Set(sets.flatMap((sent) => [...sent].filter(([, v]) => v !== 'absent').map(([k]) => k))),
  ]
  const sends = sending.every((v) => v === 'none')
    ? 'none'
    : sending.every((v) => v === 'sure')
      ? 'sure'
      : 'maybe'
  if (unnamed && keys.length === 0) {
    return { keys: null, maybe: [], sends, ...(unstable ? { unstable } : {}) }
  }
  // an open argument with no candidate key is the unknown key set alone, which covers the empty one
  if (open && keys.length === 0) return { ...unknown, ...(unstable ? { unstable } : {}) }
  const sure = keys.filter((k) => sets.every((sent) => sent.get(k) === 'sure'))
  return {
    keys: keys.sort(),
    maybe: keys.filter((k) => !sure.includes(k)).sort(),
    sends,
    ...(unstable ? { unstable } : {}),
    ...(guessed ? { guessed } : {}),
    ...(open ? { open: true } : {}),
  }
}

/**
 * The keys an object may write, over every object literal it may be (`discover`), and those its spreads are found to
 * write in turn (bounded by `SPREAD_DEPTH`): a key written as such, and every string a computed key may name
 * (`discoverStrings`). `complete` says whether they are all its keys: an alternative that is no object literal (in a
 * spread, `undefined` writes nothing), a spread past the bound and a key that may name more are not, and `gaps` locate
 * why: the gaps of the discoveries it reads, and each part it does not read. `__proto__: v` is no own key. A caller
 * that holds the discovery of `node` passes it (`found`).
 */
export function objectKeys(
  node: Node,
  scope: Scope,
  budget: Budget = { left: MAX_DISCOVERY_STATES },
  depth = 0,
  found: Discovery = discover(node, scope, new Set(), budget)
): { keys: string[]; complete: boolean; lost: boolean; gaps: Gap[] } {
  const keys = new Set<string>()
  const out = { complete: found.complete, lost: found.lost, gaps: [...found.gaps] }
  const add = (r: { keys: string[]; complete: boolean; lost: boolean; gaps: Gap[] }): void => {
    for (const k of r.keys) keys.add(k)
    out.complete &&= r.complete
    out.lost ||= r.lost
    out.gaps.push(...r.gaps)
  }
  // what is not read is a cause of its own, located where it is (`Gap`: an alternative that does not resolve)
  const unread = (n: Node, s: Scope): void => {
    out.complete = false
    out.gaps.push({ kind: 'unresolved', node: n, scope: s })
  }
  for (const { node: n, scope: s, absent } of found.alternatives) {
    if (absent && depth > 0) continue
    if (n.type !== 'ObjectExpression') {
      unread(n, s)
      continue
    }
    for (const p of n.properties as Node[]) {
      if (p.type === 'SpreadElement') {
        if (depth < SPREAD_DEPTH) add(objectKeys(p.argument as Node, s, budget, depth + 1))
        else unread(p, s)
      } else if (p.type !== 'Property') {
        unread(p, s)
      } else if (p.computed && inlineString(p.key as Node) === undefined) {
        const names = discoverStrings(p.key as Node, s, new Set(), budget)
        add({ keys: names.values, complete: names.complete, lost: names.lost, gaps: names.gaps })
      } else {
        const k = writtenKey(p)
        if (k !== undefined) keys.add(k)
      }
    }
  }
  return { keys: [...keys].sort(), ...out }
}

/**
 * Whether the proof grammar reads an alternative (`proof`, (b)): an object literal of plain data written inline or
 * through unannotated `const`s that this use alone reads, with no member or key on the way. A condition only chooses
 * among such objects (`held` reads its test), and the interval intersects what each establishes. Syntax only:
 * alternatives that agree prove nothing.
 */
function eligible(alt: Alternative, access: Access): boolean {
  return (
    !alt.member &&
    alt.keys.length === 0 &&
    alt.followed.every((b) => b.init !== undefined && !b.annotated && access(b) === 'once') &&
    isPlain(alt.node)
  )
}

/** How many spreads deep `objectProperty` follows an object before it gives up (`const a = { ...a }` has no end). */
const SPREAD_DEPTH = 8

/** The string a string literal written in place is (`'get'`, `'get' as const`). */
function inlineString(node: Node): string | undefined {
  const n = unwrapValue(node)
  return n.type === 'Literal' && typeof n.value === 'string' ? n.value : undefined
}

/**
 * The property of an object literal that (c) may read (`classify`) and that an option is read from: the last write wins,
 * and only a key that is written as such is a key. A key written as an identifier or a literal is one, and so is a
 * computed key that is an inline string literal (`{ ['get']: true }`). Any other computed key, a constant read through a
 * member or an alias included, is not: TypeScript types it as `string` or as the literal it is by rules the AST does not
 * tell, so it may name anything. A spread, or a computed key that is not an inline string, may write `name` (or may have
 * replaced it), so the property is `unknown` until a plain write of `name` follows it: that write is definite. `absent`
 * only when nothing may have written `name`. `objectProperty` reads the candidate instead.
 * Precision loss: a computed key that is a constant (`[k]` of `const k = 'get'`) is not proven, and neither is a property of
 * an object literal that a member holds (`cfg.options`: `unknown`).
 */
export function provenProperty(
  node: Node,
  scope: Scope,
  name: string
): { value: Node; scope: Scope } | 'absent' | 'unknown' {
  const { node: n, scope: s, via } = followConst(node, scope)
  // the container an object literal holds in a property is not proven (`classify`: `opaque`): its properties establish
  // neither a value nor an absence
  if (n.type !== 'ObjectExpression' || via === 'member' || !isPlain(n)) return 'unknown'
  let found: { value: Node; scope: Scope } | undefined
  let unsure = false
  for (const p of n.properties as Node[]) {
    const key = p.type === 'Property' ? writtenKey(p) : undefined
    if (key === undefined) {
      found = undefined
      unsure = true
    } else if (key === name) {
      found = { value: p.value as Node, scope: s }
    }
  }
  return found ?? (unsure ? 'unknown' : 'absent')
}

/**
 * Whether an object literal, and every object literal it spreads (followed as `objectProperty` follows them), is plain
 * data (`isPlain`) whose keys are all written (`writtenKey`: a name or an inline string): the positive evidence that no
 * accessor or prototype writes a property its text does not show, and no key means another than what it names, which the
 * presence or the absence of a property read through `objectProperty` needs. `false` for anything the scanner does not read as one.
 * A computed key that a constant or a widened member names (`{ [field.name]: 'json' }`) is a string index signature of
 * the consumer's type, not a property: the frozen grammar has inline keys only. The path that selects the container is
 * evidence too: each object a member reads it out of is such a container (a spread of `{ [field.name]: v }` may replace
 * the property the text shows), a `const` alias of a member included, and so is each container the property the member
 * selects is read through in turn (`box.opts` of `{ opts: config.options }`). Precision loss: a key a constant names
 * warns though it resolves.
 */
export function plainContainer(node: Node, scope: Scope, depth = 0): boolean {
  if (depth > SPREAD_DEPTH) return false
  const value = unwrapValue(node)
  const alias = constBinding(value, scope)
  if (alias) return plainContainer(alias.init as Node, alias.scope, depth + 1)
  if (value.type === 'MemberExpression') {
    const object = unwrapValue(value.object as Node)
    // the export a namespace member names is a binding, which no spread replaces
    const exported =
      object.type === 'Identifier' && scope.resolve(object.name)?.namespace !== undefined
    if (!exported && !plainContainer(object, scope, depth + 1)) return false
    // the property the member selects is a path of its own (`box.opts` of `{ opts: config.options }`): each value
    // discovery finds it written as (a spread's too), reached through unannotated `const`s, is such a container, and so
    // is every object it was read out of on the way
    const found = discover(value, scope)
    return (
      found.complete &&
      found.alternatives.length > 0 &&
      found.alternatives.every(
        (a) =>
          !a.absent &&
          a.node !== value &&
          a.followed.every((b) => b.init !== undefined && !b.annotated) &&
          a.holders.every(
            (b) => b.init !== undefined && plainContainer(b.init, b.scope, depth + 1)
          ) &&
          a.containers.every((c) => plainContainer(c.node, c.scope, depth + 1)) &&
          plainContainer(a.node, a.scope, depth + 1)
      )
    )
  }
  if (value.type !== 'ObjectExpression' || !isPlain(value)) return false
  return (value.properties as Node[]).every((p) =>
    p.type === 'SpreadElement'
      ? depth < SPREAD_DEPTH && plainContainer(p.argument as Node, scope, depth + 1)
      : writtenKey(p) !== undefined
  )
}

/**
 * An object literal's property by key, as at run time: the last write wins. A property written after the last spread
 * (or computed key that is not an inline string, `writtenKey`) is definite; a later one may overwrite it, so it is
 * `'unknown'`, as it is when it comes first and nothing is written after. `'unknown'` too when the object isn't an object
 * literal. Discovery reads what a spread or a computed key writes (`construct`). Precision loss: the proof's path reads
 * no computed key that a constant names.
 */
export function objectProperty(
  node: Node,
  scope: Scope,
  name: string
): { value: Node; scope: Scope } | 'absent' | 'unknown' {
  const { node: n, scope: s } = followConst(node, scope)
  if (n.type !== 'ObjectExpression') return 'unknown'
  let found: { value: Node; scope: Scope } | undefined
  let unsure = false
  for (const p of n.properties as Node[]) {
    const k = p.type === 'Property' ? writtenKey(p) : undefined
    if (k === undefined) {
      found = undefined
      unsure = true
    } else if (k === name) {
      found = { value: p.value as Node, scope: s }
    }
  }
  return found ?? (unsure ? 'unknown' : 'absent')
}
