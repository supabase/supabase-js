import { MAX_RESOLVED_VALUES } from './methods'
import { COLUMN_LIST, LITERAL_TYPES, type Binding, type Node, type Scope } from './ast'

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

/** The `const` binding an identifier refers to, when its initializer still carries a literal type. */
function constBinding(node: Node, scope: Scope): Binding | undefined {
  if (node.type !== 'Identifier') return undefined
  const b = scope.resolve(node.name)
  return b?.init && !b.annotated ? b : undefined
}

/** A member's key when it is static: `a.b`, `a['b']`. */
function staticKey(member: Node): string | undefined {
  const p = member.property as Node
  if (!member.computed) return p.type === 'Identifier' ? p.name : undefined
  return p.type === 'Literal' && typeof p.value === 'string' ? p.value : undefined
}

/**
 * What `a.b` stands for: the property of an object literal `a` follows to, or the export `b` of a namespace import
 * `a` (`target`; absent when it is neither), the bindings followed to find out, and, when a property of an object literal
 * was read (`member`), whether the object is `as const`. A namespace's export is a binding: nothing reads it out of an
 * object that holds it.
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
  const key = staticKey(member)
  if (key === undefined) return { followed: [], member: false, asConst: false }
  const object = unwrapValue(member.object as Node)
  if (object.type === 'Identifier') {
    const ns = scope.resolve(object.name)
    if (ns?.namespace !== undefined) {
      const b = scope.host?.exportOf(ns.namespace, key)
      const exported = b?.init && !b.annotated ? b : undefined
      return {
        ...(exported ? { target: { node: exported.init as Node, scope: exported.scope } } : {}),
        followed: exported ? [exported] : [],
        member: false,
        asConst: false,
      }
    }
  }
  const base = followConst(object, scope, active)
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
  /** Those of them that an object literal was read out of: a member read is the value the object had when it was written */
  bases: Binding[]
  /** `inline` when nothing was followed, `member` when a property of an object literal was read */
  via: 'inline' | 'binding' | 'member'
  /** Whether the value is `as const`, which keeps the literal types that a `const` object otherwise widens */
  asConst: boolean
}

/**
 * The initializer behind a chain of unannotated `const` identifiers (imports followed to the module they come from)
 * and static members (`T.posts`, `ns.list`), with the scope it is evaluated in. A binding in `active` is being
 * resolved up the stack, so it stops the chain; the bindings followed are added to it and returned.
 */
export function followConst(node: Node, scope: Scope, active = new Set<Binding>()): Followed {
  const followed: Binding[] = []
  const bases: Binding[] = []
  const members = new Set<Node>()
  let via: Followed['via'] = 'inline'
  let asConst = false
  const end = (): Followed => ({ node, scope, followed, bases, via, asConst })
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
        bases.push(...m.followed)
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
 * Where a value the scanner reads comes from, and how far the static type of the value follows it:
 * - `literal`: a literal the scanner reads, written inline or through unannotated `const`s, whose type derives from it;
 *   a member read out of an object that nothing else reads (`readOnce`) is one;
 * - `changed`: the same, but read out of an object that something else reads (a held object, or an export, or another
 *   file's) and so may have changed since it was written: the literal is a candidate, nothing more;
 * - `opaque`: the type is independent of any literal the scanner sees (a parameter, a call, a `let`, an annotated
 *   `const`, a member the scanner cannot follow, a conditional).
 * `held` is whether something may have changed the object that `node` is (an object read elsewhere, or an export),
 * which only matters for the value that is an object. A primitive reached without a member is immutable, so it is never
 * `changed`. Precision loss: an object read again is `changed`, though the read may not change it.
 */
export interface Classified {
  kind: 'literal' | 'changed' | 'opaque'
  node: Node
  scope: Scope
  held: boolean
  via: Followed['via']
  asConst: boolean
}

export function classify(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): Classified {
  const { node: n, scope: s, followed, bases, via, asConst } = followConst(node, scope)
  const literal =
    n.type === 'Literal' ||
    n.type === 'TemplateLiteral' ||
    n.type === 'ObjectExpression' ||
    n.type === 'ArrayExpression' ||
    isUndefinedLiteral(n)
  return {
    kind: !literal ? 'opaque' : bases.every(readOnce) ? 'literal' : 'changed',
    node: n,
    scope: s,
    held: !followed.every(readOnce),
    via,
    asConst,
  }
}

function union(parts: string[][]): string[] | undefined {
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
 */
export function resolveStrings(
  node: Node,
  scope: Scope,
  active = new Set<Binding>()
): string[] | undefined {
  const { node: n, scope: s, followed } = followConst(node, scope, active)
  try {
    return resolveFollowed(n, s, active)
  } finally {
    // a stack, not a visited set: `flag ? q : q` resolves `q` twice
    for (const b of followed) active.delete(b)
  }
}

/** A template substitution's values: a resolvable string, or a number or boolean literal (`${1}`). */
function substitution(node: Node, scope: Scope, active: Set<Binding>): string[] | undefined {
  const { node: n } = followConst(node, scope)
  if (n.type === 'Literal' && (typeof n.value === 'number' || typeof n.value === 'boolean')) {
    return [String(n.value)]
  }
  return resolveStrings(node, scope, active)
}

function resolveFollowed(n: Node, s: Scope, active: Set<Binding>): string[] | undefined {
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
        const values = substitution(expression, s, active)
        if (!values || out.length * values.length > MAX_RESOLVED_VALUES) return undefined
        out = out.flatMap((prefix) => values.map((v) => prefix + v))
      }
      return [...new Set(out)]
    }
    case 'ConditionalExpression': {
      const a = resolveStrings(n.consequent, s, active)
      const b = a && resolveStrings(n.alternate, s, active)
      return a && b ? union([a, b]) : undefined
    }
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
        if (!substitution(e, s, new Set())) {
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

export function isUndefinedLiteral(node: Node): boolean {
  const n = unwrapValue(node)
  return n.type === 'Identifier' && n.name === 'undefined'
}

/** A property's key as a string, `undefined` for computed keys that don't resolve to exactly one string. */
export function propertyKey(prop: Node, scope: Scope): string | undefined {
  const key = prop.key as Node
  if (prop.computed) {
    const values = resolveStrings(key, scope)
    return values?.length === 1 ? values[0] : undefined
  }
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal') return String(key.value)
  return undefined
}

/**
 * The keys of an object literal (following an unannotated `const`), sorted and unique. `undefined` when the object has
 * a spread, a computed key that doesn't resolve, or isn't an object literal at all.
 */
export function objectKeys(node: Node, scope: Scope): string[] | undefined {
  const { node: n, scope: s } = followConst(node, scope)
  if (n.type !== 'ObjectExpression') return undefined
  const keys = new Set<string>()
  for (const p of n.properties as Node[]) {
    if (p.type !== 'Property') return undefined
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
}

/**
 * The keys an rpc `args` object (or a `match` object) serializes. The SDK drops a key whose value is `undefined` from
 * the request, so a key written `undefined` is absent, a key with a literal value (a member of a literal read out of
 * an object nothing else reads included) is sent for sure, and any other key may be absent whatever its value: the
 * scanner has no types, so a parameter, a call or a `let` may hold `undefined` (`classify`: `opaque`). The keys are
 * unknown (`keys` is `null`) when the object is not an object literal the scanner reads (a parameter, an annotated
 * `const`, a call), has a spread, or has a computed key that does not resolve to one string.
 *
 * The keys are a candidate where `unstable` is set, the object literal as it is written: a POST request keeps the
 * object it is given and serializes it when it runs, and `match` reads it when it is called, so a change of the object
 * before that moves the keys. `unstable` is the node where that may happen, the first of: the object itself, held by a
 * `const` that something else reads or an export (`held`); a value or a computed key that a `const` object something
 * else reads holds (`changed`); the object when its keys are not known. An opaque value does not make it unstable: it
 * is a maybe-key, and is planned for both. A caller that grades a request by the keys (a `match` that sends nothing,
 * the call an rpc answers with a row) must not take them for what is sent there, and warns.
 *
 * Precision loss: a value or key that is built from members of a held object (a template, a conditional) is not read for
 * a change, and an object read again is unstable though the read may not change it.
 */
export function argumentKeys(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): Sent {
  const object = classify(node, scope, readOnce)
  const unknown: Sent = { keys: null, maybe: [], unstable: node }
  if (object.node.type !== 'ObjectExpression') return unknown
  let unstable = object.held ? node : undefined
  const sent = new Map<string, 'sure' | 'maybe' | 'absent'>()
  for (const p of object.node.properties as Node[]) {
    if (p.type !== 'Property') return unknown
    if (p.computed && classify(p.key as Node, object.scope, readOnce).kind === 'changed') {
      unstable ??= p.key as Node
    }
    const key = propertyKey(p, object.scope)
    if (key === undefined) return { keys: null, maybe: [], ...(unstable ? { unstable } : {}) }
    // a getter or a method is not a value the scanner reads
    const value =
      p.kind === 'init' && !p.method ? classify(p.value as Node, object.scope, readOnce) : undefined
    if (value?.kind === 'changed') unstable ??= p.value as Node
    // the last write of a key wins
    sent.set(
      key,
      !value || value.kind === 'opaque'
        ? 'maybe'
        : isUndefinedLiteral(value.node)
          ? 'absent'
          : 'sure'
    )
  }
  const keysOf = (keep: (v: 'sure' | 'maybe' | 'absent') => boolean): string[] =>
    [...sent]
      .filter(([, v]) => keep(v))
      .map(([k]) => k)
      .sort()
  return {
    keys: keysOf((v) => v !== 'absent'),
    maybe: keysOf((v) => v === 'maybe'),
    ...(unstable ? { unstable } : {}),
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
