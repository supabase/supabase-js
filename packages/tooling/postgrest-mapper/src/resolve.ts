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
 * A discovery walk, and what it learns of its result: `complete` holds until the walk meets a value it cannot enumerate.
 *
 * The one rule of discovery and evidence. Discovery uses every candidate a walk finds, complete or not: the key sets,
 * methods, operands and selections a request is planned for, the exports a namespace key chooses between. Evidence
 * needs a complete result: proving a key sent or absent, a selection or an operand resolved without a warning or a
 * finding; excluding a serialization hook (`callable`) needs that no value the program writes was lost (`lost`), since
 * what it does not write is assumed to serialize ordinarily. A partial result never silences a warning and never removes
 * a candidate. A walk is incomplete where it meets a loop variable whose iterable is no tuple it enumerates (`as
 * const` or written in the loop head, with no spread or hole), a parameter whose default is one value of several
 * (`Binding.partial`), a variable written after its declaration (`isWritten`: its initializer stays a candidate), a `var`
 * whose initializer's scope is not established (`Binding.hoisted`), a value it does not resolve (a spread or a computed
 * key along a member path, an alternative or an export it cannot read, a name already on its path, a result past the
 * resolution budget), a member it cannot project over an alternative of its base (`writtenValues`), and uncertainty
 * anywhere along a member path it follows (the key of a namespace member, the base of a property).
 */
export interface Walk {
  complete: boolean
  /**
   * Among what makes it incomplete, a value the program writes that the walk dropped (a member it cannot project, a key
   * that names no export, a name already on its path, an assignment after the declaration, the initializer of a `var`
   * whose scope is not placed), as opposed to one that nothing in the program shows (a parameter, a call, a default's
   * caller): visible evidence that a reader which finds nothing warns at (`namespaceMember`), and that may be a
   * serialization hook (`callable`)
   */
  lost?: true
}

/**
 * The `const` binding an identifier refers to, when its initializer still carries a literal type (`annotated`: whether
 * or not it does, the candidate it initializes the variable with).
 */
function constBinding(node: Node, scope: Scope, annotated: boolean): Binding | undefined {
  if (node.type !== 'Identifier') return undefined
  const b = scope.resolve(node.name)
  return b?.init && (annotated || !b.annotated) ? b : undefined
}

/** A member's key when it is static: `a.b`, `a['b']`, `a['b' as const]`. */
export function staticKey(member: Node): string | undefined {
  const p = member.property as Node
  if (!member.computed) return p.type === 'Identifier' ? p.name : undefined
  return inlineString(p)
}

/**
 * The names a member reads, written or resolved: `a.b`, `a['b']` (`staticKey`), or the strings a computed key resolves to,
 * proven or not (`resolveStrings`: a `const`, a typed parameter, a key of another module). Withholding the proof of a key
 * never loses a name it may hold: the readers of a namespace member (a builder and a value) share this one resolution.
 * `walk` is the discovery of `resolveStrings` (a key of a wide type, a `let`, a destructured name: the candidate it was
 * initialized with), which a reader that grades the key as unproven asks for (`namespaceMember`, `writtenMember`).
 */
export function memberKeys(
  member: Node,
  scope: Scope,
  active?: Set<Binding>,
  walk?: Walk
): string[] {
  const written = staticKey(member)
  if (written !== undefined) return [written]
  return member.computed ? (resolveStrings(member.property as Node, scope, active, walk) ?? []) : []
}

/**
 * The export of a namespace import `a` that each name `a.b` may read stands for (`memberKeys`), `undefined` where the module
 * exports none. The one resolution of a computed namespace member that every reader shares (`exportedBinding`,
 * `exportsNamed`: `resolveFollowed`, `heldSource`, `writtenMember`), so what a reader learns of the exports a key names it
 * learns of every one of them.
 */
function namedExports(
  member: Node,
  scope: Scope,
  active?: Set<Binding>,
  walk?: Walk
): (Binding | undefined)[] {
  if (member.type !== 'MemberExpression') return []
  const object = unwrapValue(member.object as Node)
  const namespace = object.type === 'Identifier' ? scope.resolve(object.name)?.namespace : undefined
  if (namespace === undefined) return []
  return memberKeys(member, scope, active, walk).map((key) => scope.host?.exportOf(namespace, key))
}

/**
 * The exports `a.b` may name, each that exists: a key that may name several is each of them, which no reader skips. A reader
 * that discovers (`walk`) reads the key at the candidate it was initialized with, the one the exports it plans were
 * found by (`unprovenSelect` asks what `selectValues` used).
 */
export function exportsNamed(
  member: Node,
  scope: Scope,
  active?: Set<Binding>,
  walk?: Walk
): Binding[] {
  return namedExports(member, scope, active, walk).filter((b): b is Binding => b !== undefined)
}

/**
 * The export `b` of a namespace import `a` that `a.b` names, whatever it is, when the member names one name (`memberKeys`: a
 * key that may name several is no one export, whichever of them exist: `exportsNamed` reads each).
 */
function exportedBinding(
  member: Node,
  scope: Scope,
  active?: Set<Binding>,
  walk?: Walk
): Binding | undefined {
  const named = namedExports(member, scope, active, walk)
  return named.length === 1 ? named[0] : undefined
}

/**
 * Whether a computed key is held (`heldSource`: something may have changed what it names since it was written), which
 * `classify` asks of the keys the chain it follows chooses a namespace export by.
 */
type HeldKey = (key: Node, scope: Scope) => boolean

/**
 * The export `b` of a namespace import `a` that `a.b` names, when it is a `const` that carries a literal type. A key that
 * is held chooses none: it may select another export than the one it resolves to, so the member ends the chain as it did
 * where a computed key was not resolved at all, and what is read of it is as uncertain as before (`classify`).
 */
function namespaceExport(
  member: Node,
  scope: Scope,
  active: Set<Binding>,
  walk: Walk | undefined,
  held?: HeldKey
): Binding | undefined {
  if (
    member.computed &&
    staticKey(member) === undefined &&
    held?.(member.property as Node, scope)
  ) {
    return undefined
  }
  const b = exportedBinding(member, scope, active, walk)
  return b?.init && (walk || !b.annotated) ? b : undefined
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
  active: Set<Binding>,
  walk: Walk | undefined,
  held?: HeldKey
): {
  target?: { node: Node; scope: Scope }
  followed: Binding[]
  member: boolean
  asConst: boolean
} {
  const object = unwrapValue(member.object as Node)
  if (object.type === 'Identifier' && scope.resolve(object.name)?.namespace !== undefined) {
    const found = namespaceExport(member, scope, active, walk, held)
    const exported = found && !active.has(found) ? found : undefined
    if (exported) active.add(exported)
    return {
      ...(exported ? { target: { node: exported.init as Node, scope: exported.scope } } : {}),
      followed: exported ? [exported] : [],
      member: false,
      asConst: false,
    }
  }
  const key = staticKey(member)
  if (key === undefined) return { followed: [], member: false, asConst: false }
  // the base is a path of its own: a held key along it ends it there too (`values[choice.key].args`)
  const base = followConst(object, scope, active, walk, held)
  const found =
    base.node.type === 'ObjectExpression'
      ? objectProperty(base.node, base.scope, key, true)
      : 'unknown'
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
 * and static members (`T.posts`, `ns.list`), with the scope it is evaluated in. A binding in `active` is being
 * resolved up the stack, so it stops the chain; the bindings followed are added to it and returned. A `walk` follows an
 * annotated `const` too (`const read: true = true`), which keeps no literal type: the candidate it was initialized with,
 * for a caller that only discovers (`writtenValues`), never one that proves. `held` is the caller's
 * test of a computed key that something holds, which chooses no export (`namespaceExport`).
 */
export function followConst(
  node: Node,
  scope: Scope,
  active = new Set<Binding>(),
  walk?: Walk,
  held?: HeldKey
): Followed {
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
      const m = followMember(node, scope, active, walk, held)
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
    const b = constBinding(node, scope, walk !== undefined)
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
 * - `changed`: some object or array that the expression reads through is held (`heldSource`), whatever the shape that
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
   * The value is the one a key was initialized to name, not one the key is proven to select: an object a held key names
   * (`recover`), or anything a computed namespace key that is not proven (`provenString`: a parameter of a literal type, a
   * typed or imported constant) is followed to. A candidate of the contents, no evidence of them nor of its presence
   */
  recovered?: true
}

export function classify(node: Node, scope: Scope, access: Access, recover = false): Classified {
  // a value reached through a computed key that is held ends at the member: the key may select another export, so it is
  // read as it was where the key was not resolved, with the key's own state (`heldSource`). Resolving more never drops what
  // the path that resolves less carried
  // a key that is not proven may still be followed to the export it resolves to: discovery reads it, and the value is
  // recovered (`Classified.recovered`), so resolving a key more precisely never promotes what it names to evidence
  let unproven = false
  const followed = followConst(node, scope, undefined, undefined, (key, s) => {
    if (heldSource(key, s, access, undefined)) return true
    if (provenString(key, s, access) === undefined) unproven = true
    return false
  })
  const { node: end, scope: endScope, via, asConst } = followed
  // the object an expression ends at has its own values read one by one (`argumentKeys`): its presence is not theirs
  const own = end.type === 'ObjectExpression' ? end : undefined
  const kind = heldSource(node, scope, access, own)
    ? 'changed'
    : proof(node, scope, access, followed)
  // The cut withholds a proof, never a recoverable candidate: where it ended the chain at a member whose key is held, the
  // object the key resolves to is still the one planning reads (`argumentKeys`: `values[choice.key]` plans the keys of the
  // export it names, and warns, as the member does). The grade is the member's (`changed`, above). `recover` is the
  // caller's: the contents of the object an argument is (`argumentKeys`, the argument itself). The value of a property is
  // never recovered through a held key: the member it is written as is not established present (`presence`: it may be
  // `undefined`), and the object it names is the contents of that value, not evidence of the property. One invariant:
  // discovery never moves a property that was uncertain into the keys sent for sure without positive evidence, so what a
  // key that is not proven names is recovered whatever it is (`unproven`)
  if (recover && kind === 'changed' && end.type === 'MemberExpression') {
    const open = followConst(node, scope)
    if (open.node.type === 'ObjectExpression') {
      return {
        kind,
        node: open.node,
        scope: open.scope,
        via: open.via,
        asConst: open.asConst,
        recovered: true,
      }
    }
  }
  return {
    kind,
    node: end,
    scope: endScope,
    via,
    asConst,
    ...(unproven ? { recovered: true } : {}),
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
 * Whether an expression may be an object or an array: a literal of one, or a conditional or `||` / `??` with one, whatever
 * hides it from the proof (`as T`, a member or an element read out of a literal, a variable declared with a type, a `let`
 * or a destructured name: what initialized it, `Binding.source`).
 */
function mayBeObject(node: Node, scope: Scope, seen = new Set<Node>()): boolean {
  const { node: n, scope: s } = followConst(node, scope)
  if (seen.has(n)) return false
  seen.add(n)
  switch (n.type) {
    case 'ObjectExpression':
    case 'ArrayExpression':
      return true
    case 'ConditionalExpression':
      return mayBeObject(n.consequent, s, seen) || mayBeObject(n.alternate, s, seen)
    case 'LogicalExpression':
      return mayBeObject(n.left, s, seen) || mayBeObject(n.right, s, seen)
    case 'TSAsExpression':
    case 'TSTypeAssertion':
      return mayBeObject(n.expression, s, seen)
    // what `followConst` cannot follow (`list[0]`, a computed key) holds whatever its object holds
    case 'MemberExpression':
      return mayBeObject(n.object, s, seen)
    case 'Identifier': {
      const b = s.resolve(n.name)
      return b?.source !== undefined && mayBeObject(b.source, b.scope, seen)
    }
    default:
      return false
  }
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
export function writtenKey(p: Node, scope: Scope): string | undefined {
  return p.computed ? inlineString(p.key as Node) : propertyKey(p, scope)
}

/**
 * Whether the value of an expression is read out of something that may have changed since it was written: an object or
 * an array (a literal, or reached through a spread or a member of one) that a `const` binding holds and that something
 * else reads, exports or another file holds (`access` is not `once`: it may be changed before the request runs). Every
 * part of the expression is walked (`parts`), and a binding it reads is followed to its initializer, so the shape that
 * hides the source does not matter: a conditional, a spread, an alias, a computed key or member, a template. A binding
 * is read at what initialized it (`Binding.source`), however little of it the proof follows: an annotated `const`, one
 * with literal types, `as T`, a `let`, a destructured name. A parameter, a call result and an imported or exported
 * primitive are no source: the scanner does not see what they hold, or it cannot change.
 * Precision loss: a variable that is read again and may hold an object (an element of an array, whatever a `let` was
 * given) is held though what it holds may never change.
 *
 * Trust boundary: the consumer is as sound as TypeScript's view of the request. A write that contradicts the static type of
 * what it writes (`Object.assign(opts, { p: undefined })` over `p: number`) is not looked for: it is no part of this walk,
 * and a write TypeScript allows is a read of the variable (`Access`). This walk keeps the evidence for the stronger claims
 * (`proof`), which also need plain data (`isPlain`).
 *
 * Two cuts keep what the scanner does not read out of the walk. `own` is the object literal the expression ends at,
 * whose values are read one by one by the caller: only its spreads and computed keys are walked, as the presence of a
 * value is not the contents of the object that holds it (`{ config: shared }` sends `config` whatever `shared` becomes).
 * `demand` is the property a member reads out of an object literal: only the properties that may write it are walked,
 * back to the last plain write of it, so a sibling value does not make the member held (`cfg.b` of `{ a: shared, b: 1 }`),
 * and a write that follows a held computed key wins over it.
 */
function heldSource(
  node: Node,
  scope: Scope,
  access: Access,
  own: Node | undefined,
  seen = new Map<Binding, Set<string | undefined>>(),
  demand?: string
): boolean {
  const next = (n: Node, d?: string): boolean => heldSource(n, scope, access, own, seen, d)
  // the variable's initializer at run time (`Binding.source`), not the one the proof follows: an annotated `const`, one
  // with literal types, a `let`, a destructured name and `as T` are no proof, and are as held as any other. A namespace
  // member is each export its key names (`exportsNamed`)
  const named = node.type === 'Identifier' ? [scope.resolve(node.name)] : exportsNamed(node, scope)
  const sourced = named.filter((b): b is Binding => b?.source !== undefined)
  if (sourced.length > 0) {
    // A value reached through a computed key carries the key as well as the value: a key that is held may select another
    // export than the one it resolves to, whatever the exports hold. Every reader of a computed member walks its key
    // (here) and reads each export it names (`exportsNamed`), so the key's state is never lost where the member resolves
    if (node.type === 'MemberExpression' && node.computed && staticKey(node) === undefined) {
      if (next(node.property as Node)) return true
    }
    return sourced.some((b) => {
      const demands = seen.get(b) ?? new Set<string | undefined>()
      seen.set(b, demands)
      if (demands.has(demand)) return false
      demands.add(demand)
      const init = b.source as Node
      return (
        (access(b) !== 'once' && mayBeObject(init, b.scope)) ||
        heldSource(init, b.scope, access, own, seen, demand)
      )
    })
  }
  // a wrapper reads its expression, a type is no value
  if (
    node.type.startsWith('TS') ||
    node.type === 'ParenthesizedExpression' ||
    node.type === 'ChainExpression'
  ) {
    return isNode(node.expression) && next(node.expression, demand)
  }
  if (node.type === 'MemberExpression') {
    const key = staticKey(node)
    return next(node.object, key) || (key === undefined && node.computed && next(node.property))
  }
  const properties = node.type === 'ObjectExpression' ? (node.properties as Node[]) : []
  if (node === own) {
    return properties.some((p) =>
      p.type === 'SpreadElement' ? next(p.argument) : p.computed && next(p.key)
    )
  }
  if (demand !== undefined && node.type === 'ObjectExpression') {
    for (const p of [...properties].reverse()) {
      const key = p.type === 'Property' ? writtenKey(p, scope) : undefined
      if (key !== undefined && key !== demand) continue
      if (p.type === 'SpreadElement') {
        if (next(p.argument, demand)) return true
      } else if ((p.computed && next(p.key)) || next(p.value)) {
        return true
      }
      if (key === demand) return false
    }
    return false
  }
  return parts(node).some((operand) => next(operand))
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
export function provenString(node: Node, scope: Scope, access: Access): string | undefined {
  const { kind, node: n } = classify(node, scope, access)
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

/**
 * The finite set of strings an expression can evaluate to (v5 §4.2), or `undefined` when unresolved:
 * string literals and template literals, `const` identifiers (imported ones too) and static members of `const`
 * objects and namespaces (`T.posts`) that carry a literal type, parameters annotated with string literal types,
 * conditionals whose branches both resolve, and
 * `as const` / `satisfies` / parenthesised forms of those. A template whose substitutions resolve is the cross
 * product of their values; more than `MAX_RESOLVED_VALUES` strings count as unresolved, a type of literals (a
 * `const` or a parameter annotated with them) included. Concatenation (`a + b`,
 * `.join()`) is not resolved: TypeScript has no literal type for it.
 * A `walk` reads each alternative an expression was written as (`writtenValues`: an annotated `const`, a `let`, a
 * destructured name, a default, an element of a tuple, each element of a loop, each alternative of a conditional, each
 * export a namespace key names), which keeps no literal type and may have been written since: for a caller that only
 * discovers (`discoverStrings`, `namespaceMember`, `selectValues`), never one that proves. It keeps the alternatives it
 * resolves where others do not, and records that the result is incomplete.
 */
export function resolveStrings(
  node: Node,
  scope: Scope,
  active = new Set<Binding>(),
  walk?: Walk
): string[] | undefined {
  if (!walk) {
    const { node: n, scope: s, followed } = followConst(node, scope, active)
    try {
      return resolveFollowed(n, s, active, walk)
    } finally {
      // a stack, not a visited set: `flag ? q : q` resolves `q` twice
      for (const b of followed) active.delete(b)
    }
  }
  const parts: string[][] = []
  for (const { node: n, scope: s, followed } of writtenValues(node, scope, active, walk)) {
    for (const b of followed) active.add(b)
    try {
      const values = resolveFollowed(n, s, active, walk)
      if (values) parts.push(values)
      else walk.complete = false
    } finally {
      for (const b of followed) active.delete(b)
    }
  }
  const values = parts.length > 0 ? union(parts) : undefined
  if (!values) walk.complete = false
  return values
}

/**
 * The strings a discovery walk finds an expression may be (`Walk`: every candidate, and whether they are all its values).
 * Unresolved is no candidate and incomplete.
 */
export function discoverStrings(
  node: Node,
  scope: Scope,
  active?: Set<Binding>
): { values: string[]; complete: boolean } {
  const walk: Walk = { complete: true }
  const values = resolveStrings(node, scope, active, walk) ?? []
  return { values, complete: walk.complete }
}

/**
 * A template substitution's values: a resolvable string, or a number or boolean literal (`${1}`). The probe for a literal
 * reads the path of the resolution it is part of (`active`, as a copy, so that what it follows is not left on the stack):
 * a substitution that names the key being resolved (`const key = flag ? 'a' : `${ns[key]}``) ends there, and does not start
 * the key again.
 */
function substitution(
  node: Node,
  scope: Scope,
  active: Set<Binding>,
  walk: Walk | undefined
): string[] | undefined {
  const { node: n } = followConst(node, scope, new Set(active), walk)
  if (n.type === 'Literal' && (typeof n.value === 'number' || typeof n.value === 'boolean')) {
    return [String(n.value)]
  }
  return resolveStrings(node, scope, active, walk)
}

/**
 * The strings a namespace member whose key names several exports stands for (`followConst` follows one): those of each
 * of them, as those of the alternatives of a conditional, where each is an unannotated `const` that resolves. A proof
 * only: a discovery walk reads each export as an alternative of its own (`writtenValues`).
 */
function exportAlternatives(
  member: Node,
  scope: Scope,
  active: Set<Binding>
): string[] | undefined {
  const named = namedExports(member, scope, active)
  if (named.length < 2) return undefined
  const values: string[][] = []
  for (const b of named) {
    if (!b?.init || b.annotated || active.has(b)) return undefined
    active.add(b)
    try {
      const strings = resolveStrings(b.init, b.scope, active)
      if (!strings) return undefined
      values.push(strings)
    } finally {
      active.delete(b)
    }
  }
  return union(values)
}

/** One value a discovery walk finds an expression may have been written as (`writtenValues`). */
export interface Written {
  node: Node
  scope: Scope
  /**
   * The bindings followed to reach it, its path: a caller that expands the value further puts them on its stack while it
   * does (`active`), so that a value that reads itself again ends there
   */
  followed: Binding[]
  asConst: boolean
}

/** A value the walk has yet to follow, with the path that reached it. */
interface Pending {
  node: Node
  scope: Scope
  followed: Binding[]
}

/**
 * What a value was written as, for discovery (`resolveStrings` with a `walk`, `selectValues`, `optionsEvidence`,
 * `callable`): each of its finite alternatives. Where `followConst` follows (an annotated `const` too), then, one step
 * at a time, from a name it does not follow (a `let`, a destructured name, a default, a loop variable) what it was
 * initialized with (`Binding.source`), each alternative of a conditional, each export a namespace key names, the element a
 * numeric index reads of an array written as one (a tuple: `const [read] = [true]`), each element a loop variable takes,
 * and the property a static key reads of an object written as one. A member is projected over every alternative of its
 * base (`item.payload` of a loop over objects is the `payload` of each), so a tuple element followed by a property
 * (`const [{ read }] = [{ read: true }]`) is one walk. A candidate, never a proof, whether or not anything proves it still
 * holds.
 *
 * A worklist, not a recursion: a loop over a long literal has as many alternatives as elements. Each alternative has a
 * path of its own (`Written.followed`), guarded by `active` (the caller's stack of what is being resolved, which the walk
 * reads and leaves as it was): a variable that is written as itself, or through a member of one, has no end. `walk`
 * records where the candidates are not all the values (`Walk`): a variable its module assigns after its declaration
 * (`isWritten`), a defaulted parameter (`Binding.partial`) and a `var` whose initializer's scope is not established
 * (`Binding.hoisted`) are read at their initializer all the same; a written value the walk drops (a member it cannot
 * project, a key that names no export, a name already on the path, the assignment, the `var` read in another scope) is
 * lost too (`Walk.lost`, `unwritten`). A value nothing in the program shows (a parameter, a call, a member of one) is an
 * alternative as it is, which loses nothing.
 * Precision loss: a name is written for any variable of the file that bears it, and a member of a member of a loop element
 * is no `as const` (the loop over it is incomplete).
 */
export function writtenValues(
  node: Node,
  scope: Scope,
  active: Set<Binding> = new Set(),
  walk: Walk = { complete: true }
): Written[] {
  const out: Written[] = []
  const pending: Pending[] = [{ node, scope, followed: [] }]
  for (let item = pending.pop(); item; item = pending.pop()) {
    const path = new Set(active)
    for (const b of item.followed) path.add(b)
    // the step reads from the path the item was reached by: a base `followConst` followed without reaching the member's
    // value (`opts.p` of `const opts = await getOpts()`) is read again, not taken for a cycle
    const end = followConst(item.node, item.scope, new Set(path), walk)
    const followed = [...item.followed, ...end.followed]
    const step = writtenStep(end.node, end.scope, path, walk)
    // in the order they are written
    for (const next of step.next.reverse()) {
      pending.push({ ...next, followed: [...followed, ...next.followed] })
    }
    if (step.end) out.push({ node: end.node, scope: end.scope, followed, asConst: end.asConst })
  }
  return out
}

/** Where a value goes from what `followConst` ends at (`writtenValues`), and whether that is an alternative itself. */
function writtenStep(
  node: Node,
  scope: Scope,
  path: Set<Binding>,
  walk: Walk
): { next: Pending[]; end: boolean } {
  if (node.type === 'Identifier') {
    const b = scope.resolve(node.name)
    if (!b?.source || path.has(b)) return { next: [], end: true }
    unwritten(b, walk)
    return { next: [{ node: b.source, scope: b.scope, followed: [b] }], end: false }
  }
  if (node.type === 'ConditionalExpression') {
    return {
      next: [
        { node: node.consequent as Node, scope, followed: [] },
        { node: node.alternate as Node, scope, followed: [] },
      ],
      end: false,
    }
  }
  if (node.type !== 'MemberExpression') return { next: [], end: true }
  const { next, opaque } = writtenMember(node, scope, path, walk)
  return { next, end: opaque || next.length === 0 }
}

/** The walk drops a value the program writes (`Walk.lost`). */
function lose(walk: Walk): void {
  walk.complete = false
  walk.lost = true
}

/**
 * What a name read at its initializer leaves out (`writtenValues`): an assignment the module makes after the declaration
 * (`isWritten`), and the scope of a `var` whose initializer is not placed (`Binding.hoisted`), write values the walk does
 * not read (`Walk.lost`); a default (`Binding.partial`) is the caller's value otherwise, which nothing here writes.
 */
function unwritten(b: Binding, walk: Walk): void {
  if (b.hoisted || b.scope.host?.isWritten(b)) lose(walk)
  else if (b.partial) walk.complete = false
}

/**
 * What a member reads of each alternative of its base (`writtenValues`): the exports a namespace key names (each, as
 * `exportsNamed` reads them), the property a static key reads of an object literal, the element a numeric index reads of
 * an array literal where nothing before it shifts the index, or each element a loop variable takes of one (all of them,
 * where nothing else may be iterated: a tuple `as const` or one written in the loop head, with no spread or hole).
 * `opaque` where a base is a value the walk does not read into (a parameter, a call): the member is an alternative as it
 * is. A base that is written but read no further (a property after a spread, an array past a spread, a logical
 * expression, a name already on the path) is lost.
 */
function writtenMember(
  member: Node,
  scope: Scope,
  path: Set<Binding>,
  walk: Walk
): { next: Pending[]; opaque: boolean } {
  const next: Pending[] = []
  const object = unwrapValue(member.object as Node)
  if (object.type === 'Identifier' && scope.resolve(object.name)?.namespace !== undefined) {
    let opaque = false
    for (const b of namedExports(member, scope, path, walk)) {
      if (!b || path.has(b)) {
        lose(walk)
        continue
      }
      const value = b.init ?? b.source
      // an export nothing in the program gives a value (`export declare const`) is one the scanner does not see
      if (!value) {
        opaque = true
        continue
      }
      if (!b.init) unwritten(b, walk)
      next.push({ node: value, scope: b.scope, followed: [b] })
    }
    return { next, opaque }
  }
  const key = staticKey(member)
  const index = member.computed ? (member.property as Node).value : undefined
  const numeric = typeof index === 'number' && Number.isInteger(index) && index >= 0
  if (key === undefined && !numeric) return { next, opaque: true }
  let opaque = false
  for (const base of writtenValues(member.object as Node, scope, path, walk)) {
    const { node: n, scope: s, followed } = base
    if (key !== undefined && n.type === 'ObjectExpression') {
      const found = objectProperty(n, s, key, true)
      if (found === 'unknown') lose(walk)
      else if (found !== 'absent') next.push({ node: found.value, scope: found.scope, followed })
    } else if (key === undefined && n.type === 'ArrayExpression') {
      const elements = n.elements as (Node | null)[]
      if (member.loop) {
        const values = elements.filter((e): e is Node => e !== null && e.type !== 'SpreadElement')
        if (values.length < elements.length) lose(walk)
        else if (!(base.asConst || followed.length === 0)) walk.complete = false
        for (const e of values) next.push({ node: e, scope: s, followed })
      } else {
        const element = elements[index as number]
        const shifted = elements
          .slice(0, (index as number) + 1)
          .some((e) => e?.type === 'SpreadElement')
        if (element && !shifted) next.push({ node: element, scope: s, followed })
        else lose(walk)
      }
    } else if (writtenBase(n, s)) {
      lose(walk)
    } else {
      opaque = true
    }
  }
  return { next, opaque }
}

/**
 * A base of a member that the program writes, which the walk ends at without reading the member out of it: an object
 * literal whose key it does not read, a logical expression, a name it does not follow (already on the path).
 */
function writtenBase(node: Node, scope: Scope): boolean {
  if (node.type === 'Identifier') {
    const b = scope.resolve(node.name)
    return b?.init !== undefined || b?.source !== undefined
  }
  return node.type === 'ObjectExpression' || node.type === 'LogicalExpression'
}

function resolveFollowed(
  n: Node,
  s: Scope,
  active: Set<Binding>,
  walk: Walk | undefined
): string[] | undefined {
  switch (n.type) {
    case LITERAL_TYPES:
      return n.values.length > MAX_RESOLVED_VALUES ? undefined : (n.values as string[])
    case 'Literal':
      return typeof n.value === 'string' ? [n.value] : undefined
    case 'TemplateLiteral': {
      let out: string[] = ['']
      const quasis = n.quasis as Node[]
      const expressions = n.expressions as Node[]
      for (let i = 0; i < quasis.length; i++) {
        const cooked = quasis[i]!.value?.cooked
        if (typeof cooked !== 'string') return undefined
        out = out.map((prefix) => prefix + cooked)
        const expression = expressions[i]
        if (!expression) continue
        const values = substitution(expression, s, active, walk)
        if (!values || out.length * values.length > MAX_RESOLVED_VALUES) return undefined
        out = out.flatMap((prefix) => values.map((v) => prefix + v))
      }
      return [...new Set(out)]
    }
    case 'ConditionalExpression': {
      // a proof needs both alternatives (a discovery walk reads each as one of its own: `writtenValues`)
      const a = resolveStrings(n.consequent, s, active)
      const b = a && resolveStrings(n.alternate, s, active)
      return a && b ? union([a, b]) : undefined
    }
    case 'MemberExpression':
      return exportAlternatives(n, s, active)
    default:
      return undefined
  }
}

/**
 * Why `resolveStrings` leaves an expression unresolved, for a message. Best effort: it names the first thing that stops
 * the resolution.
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
        if (!substitution(e, s, new Set(), undefined)) {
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
      return resolveStrings(n.consequent, s)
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

/** The computed keys being resolved up the stack: `const a = { [a.k]: 1 }` reads its own key to name its own member. */
const resolvingKeys = new Set<Node>()

/** A property's key as a string, `undefined` for computed keys that don't resolve to exactly one string. */
export function propertyKey(prop: Node, scope: Scope): string | undefined {
  const key = prop.key as Node
  if (prop.computed) {
    if (resolvingKeys.has(key)) return undefined
    resolvingKeys.add(key)
    try {
      const values = resolveStrings(key, scope)
      return values?.length === 1 ? values[0] : undefined
    } finally {
      resolvingKeys.delete(key)
    }
  }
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

/**
 * The own keys of an object literal (following an unannotated `const`), sorted and unique. `undefined` when the object has
 * a spread, a computed key that doesn't resolve, or isn't an object literal at all. `__proto__: v` is no own key, and what
 * reads the keys (`match`) reads own keys only.
 */
export function objectKeys(node: Node, scope: Scope): string[] | undefined {
  const { node: n, scope: s } = followConst(node, scope)
  if (n.type !== 'ObjectExpression') return undefined
  const keys = new Set<string>()
  for (const p of n.properties as Node[]) {
    if (p.type !== 'Property') return undefined
    if (isProtoSetter(p)) continue
    const k = propertyKey(p, s)
    if (k === undefined) return undefined
    keys.add(k)
  }
  return [...keys].sort()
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
   * Whether anything is sent, when `keys` is `null` because a key cannot be named (`{ [f()]: v }`): what every property
   * is written to send (`presence`) says it, whatever the names are. Absent for any other object.
   */
  sends?: 'none' | 'maybe' | 'sure'
  /**
   * The object is recovered through a held key (`Classified.recovered`): the key may select another, so every key set
   * the function takes is planned too (`keys: null`), beside `keys`
   */
  open?: true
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
 * each alternative it was written as (`writtenValues`: a name, a tuple element, a member of each, each element of a loop,
 * each alternative of a conditional, each export a namespace key names). Excluding a hook is evidence (`Walk`): where the
 * walk lost a value the program writes (`Walk.lost`: a member it cannot project, an element a spread shifts, a variable
 * written again) the value may be one, whatever the alternatives it found hold. What the program does not write (the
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
  seen = new Map<Node, Set<Way>>()
): boolean {
  const walk: Walk = { complete: true }
  const alternatives = writtenValues(node, scope, undefined, walk)
  return (
    walk.lost === true ||
    alternatives.some(({ node: n, scope: s }) => {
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
 * Whether a property may be named `toJSON`: it is written so, or a computed key may name it (`resolveStrings`: any of the
 * finite alternatives of the key, not only a key that names exactly one string, which `propertyKey` requires). Hook
 * detection only: the visible evidence of a hook is a warning, whichever alternative the key holds. An annotated key
 * (`const key: string = 'toJSON'`) is read at its initializer: the annotation hides no hook the code shows. Excluding
 * the hook is evidence (`Walk`): a key whose discovery is incomplete (a parameter of type `string`, a call, a variable
 * written again, a loop over an array that is no tuple, a default) may name it as well, whatever it was found to name:
 * silence on a key the scanner does not see is a defect. Precision loss: such a computed key in an argument object warns,
 * whatever it names.
 */
function mayBeHook(p: Node, scope: Scope): boolean {
  if (!p.computed) return propertyKey(p, scope) === 'toJSON'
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
 * Precision loss: a member that is not proven (`opts.p` of a held object, a nested member) and a function may be either,
 * though the member may be sent as written.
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
 * array or an object may not). The keys are unknown (`keys` is `null`) when the object is not an object literal the
 * scanner reads (a parameter, an annotated `const`, a call), has a spread, or has a computed key that does not resolve to
 * one string; with a key that cannot be named only, `sends` says whether anything is sent all the same.
 *
 * The keys are a candidate where `unstable` is set, the object literal as it is written: a POST request keeps the
 * object it is given and serializes it when it runs, and `match` reads it when it is called, so a change of the object
 * before that moves the keys. `unstable` is the node where that may happen, the first of: the object itself when its
 * source is held (`changed`: an object that something else reads, an export, another file's, reached through whatever
 * shape: `heldSource`); a computed key that is; a value that is, where it is not sent for sure (what is written there may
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
 * Discovery never moves a key that was uncertain into the keys sent for sure without positive evidence: the contents of
 * the argument are recovered through a held key (`classify`, `recover`), the value of a property never is, so a property
 * written as a member of a held object stays a maybe-key whatever the key names. A recovered argument is a candidate,
 * not the object the key selects (`Walk`: incomplete): its keys are maybe-keys, and it is `open`, so the coverage of an
 * argument the scanner does not read is kept beside them.
 *
 * Precision loss: an object read again is unstable though the read may not change it.
 */
export function argumentKeys(node: Node, scope: Scope, access: Access): Sent {
  const object = classify(node, scope, access, true)
  const unknown: Sent = { keys: null, maybe: [], unstable: node }
  if (object.node.type !== 'ObjectExpression') return unknown
  let unstable = object.kind === 'changed' ? node : undefined
  const sent = new Map<string, Presence>()
  const every: Presence[] = []
  let unnamed = false
  const unproven = object.kind === 'opaque' || object.recovered === true
  for (const p of object.node.properties as Node[]) {
    if (p.type !== 'Property') return unknown
    if (p.computed && classify(p.key as Node, object.scope, access).kind === 'changed') {
      unstable ??= p.key as Node
    }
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
    // a getter or a method is not a value the scanner reads
    const value =
      p.kind === 'init' && !p.method ? classify(p.value as Node, object.scope, access) : undefined
    const unsent = p.method === true || (value !== undefined && callable(value.node, value.scope))
    // an object with an accessor, a method or a prototype setter proves nothing (`isPlain`): it grades every key as a
    // maybe-key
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
        (state !== 'sure' || value.via === 'member' || mayBeObject(value.node, value.scope)))
    ) {
      unstable ??= p.value as Node
    }
    every.push(state)
    const key = propertyKey(p, object.scope)
    if (key === undefined) {
      unnamed = true
      continue
    }
    // a numeric key is an own key of the request, and a key the consumer's types do not name as a string (`keyof A & string`
    // leaves the number out): it is planned with and without it unless it is written `undefined`, and the use warns.
    // Precision loss: it warns where every overload agrees, and the consumer's types (the key set without it) may differ
    // from the request (the one with it)
    const numeric = isNumericKey(p)
    if (numeric) unstable ??= p.value as Node
    // the last write of a key wins
    sent.set(key, numeric ? 'maybe' : state)
  }
  if (unnamed) {
    const sends = every.every((v) => v === 'absent')
      ? 'none'
      : every.every((v) => v === 'sure')
        ? 'sure'
        : 'maybe'
    return { keys: null, maybe: [], sends, ...(unstable ? { unstable } : {}) }
  }
  const keysOf = (keep: (v: Presence) => boolean): string[] =>
    [...sent]
      .filter(([, v]) => keep(v))
      .map(([k]) => k)
      .sort()
  return {
    keys: keysOf((v) => v !== 'absent'),
    maybe: keysOf((v) => v === 'maybe'),
    ...(unstable ? { unstable } : {}),
    ...(object.recovered ? { open: true } : {}),
  }
}

/**
 * The string-literal `column` of every condition in an `or([...])` tree: an array literal (following an unannotated
 * `const`) of conditions, `{ and: [...] }` / `{ or: [...] }` groups and `{ not: ... }` objects. Anything that isn't
 * literal (a spread, an identifier that isn't a `const`, a call, a column that doesn't resolve) is skipped.
 */
export function treeColumns(node: Node, scope: Scope, seen = new Set<Node>()): string[] {
  const { node: n, scope: s } = followConst(node, scope)
  // a `const` array that holds itself has no end
  if (seen.has(n)) return []
  seen.add(n)
  if (n.type === 'ArrayExpression') {
    return (n.elements as (Node | null)[]).flatMap((e) =>
      e && e.type !== 'SpreadElement' ? treeColumns(e, s, seen) : []
    )
  }
  if (n.type !== 'ObjectExpression') return []
  const out: string[] = []
  for (const key of ['and', 'or', 'not']) {
    const p = objectProperty(n, s, key)
    if (p !== 'absent' && p !== 'unknown') out.push(...treeColumns(p.value, p.scope, seen))
  }
  const column = objectProperty(n, s, 'column')
  if (column !== 'absent' && column !== 'unknown') {
    out.push(...(resolveStrings(column.value, column.scope) ?? []))
  }
  return out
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
    const key = p.type === 'Property' ? writtenKey(p, s) : undefined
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
  const alias = constBinding(value, scope, false)
  if (alias) return plainContainer(alias.init as Node, alias.scope, depth + 1)
  if (value.type === 'MemberExpression') {
    const object = unwrapValue(value.object as Node)
    // the export a namespace member names is a binding, which no spread replaces
    const exported =
      object.type === 'Identifier' && scope.resolve(object.name)?.namespace !== undefined
    if (!exported && !plainContainer(object, scope, depth + 1)) return false
    // the property the member selects is a path of its own (`box.opts` of `{ opts: config.options }`), read one step at
    // a time
    const { target } = followMember(value, scope, new Set(), undefined)
    return target !== undefined && plainContainer(target.node, target.scope, depth + 1)
  }
  if (value.type !== 'ObjectExpression' || !isPlain(value)) return false
  return (value.properties as Node[]).every((p) =>
    p.type === 'SpreadElement'
      ? depth < SPREAD_DEPTH && plainContainer(p.argument as Node, scope, depth + 1)
      : writtenKey(p, scope) !== undefined
  )
}

/**
 * An object literal's property by key, as at run time: the last write wins. A property written after the last spread
 * (or computed key) that doesn't resolve is definite; a later one may overwrite it, so it is `'unknown'`, as it is when
 * it comes first and nothing is written after. `'unknown'` too when the object isn't an object literal.
 *
 * With `followSpreads`, a spread of an object literal (or of an identifier whose `const` initializer is one) writes its
 * own properties, so it overwrites `name` only when it has it. Only for a caller that reads the value as a string: a
 * property that comes through a spread may have a type TypeScript widened (`const flags = { get: true }` spreads
 * `get: boolean`), which a reader of literal booleans can't tell from the AST.
 */
export function objectProperty(
  node: Node,
  scope: Scope,
  name: string,
  followSpreads = false,
  depth = 0
): { value: Node; scope: Scope } | 'absent' | 'unknown' {
  const { node: n, scope: s } = followConst(node, scope)
  if (n.type !== 'ObjectExpression') return 'unknown'
  let found: { value: Node; scope: Scope } | undefined
  let unsure = false
  for (const p of n.properties as Node[]) {
    if (p.type === 'SpreadElement') {
      const spread =
        followSpreads && depth < SPREAD_DEPTH
          ? objectProperty(p.argument as Node, s, name, true, depth + 1)
          : 'unknown'
      if (spread === 'absent') continue
      if (spread === 'unknown') {
        found = undefined
        unsure = true
      } else {
        found = spread
      }
      continue
    }
    const k = p.type === 'Property' ? propertyKey(p, s) : undefined
    if (k === undefined) {
      found = undefined
      unsure = true
    } else if (k === name) {
      found = { value: p.value as Node, scope: s }
    }
  }
  return found ?? (unsure ? 'unknown' : 'absent')
}
