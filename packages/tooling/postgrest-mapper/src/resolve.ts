import { MAX_RESOLVED_VALUES } from './methods'
import { COLUMN_LIST, LITERAL_TYPES, type Binding, type Node, type Scope } from './ast'

/** TS wrappers that keep a value's literal type (or don't matter for a receiver). */
function unwrapOnce(node: Node, receiver: boolean): Node | undefined {
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'ChainExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
      return node.expression
    case 'TSAsExpression':
    case 'TSTypeAssertion': {
      const t = node.typeAnnotation as Node
      const isConst = t.type === 'TSTypeReference' && t.typeName?.name === 'const'
      return receiver || isConst ? node.expression : undefined
    }
    default:
      return undefined
  }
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
 * `a` (`target`; absent when it is neither), and the bindings followed to find out.
 */
function followMember(
  member: Node,
  scope: Scope,
  active: Set<Binding>
): { target?: { node: Node; scope: Scope }; followed: Binding[] } {
  const key = staticKey(member)
  if (key === undefined) return { followed: [] }
  const object = unwrapValue(member.object as Node)
  if (object.type === 'Identifier') {
    const ns = scope.resolve(object.name)
    if (ns?.namespace !== undefined) {
      const b = scope.host?.exportOf(ns.namespace, key)
      return {
        ...(b?.init && !b.annotated ? { target: { node: b.init, scope: b.scope } } : {}),
        followed: [],
      }
    }
  }
  const base = followConst(object, scope, active)
  if (base.node.type !== 'ObjectExpression') return { followed: base.followed }
  const p = objectProperty(base.node, base.scope, key, true)
  return {
    ...(p === 'absent' || p === 'unknown' ? {} : { target: { node: p.value, scope: p.scope } }),
    followed: base.followed,
  }
}

/**
 * The initializer behind a chain of unannotated `const` identifiers (imports followed to the module they come from)
 * and static members (`T.posts`, `ns.list`), with the scope it is evaluated in. A binding in `active` is being
 * resolved up the stack, so it stops the chain; the bindings followed are added to it and returned. `viaMember` says
 * that a member (a property of an object literal, the export of a namespace) was followed on the way: what it reads is
 * the value the object had when it was written, which a change of the object since then may have replaced.
 */
export function followConst(
  node: Node,
  scope: Scope,
  active = new Set<Binding>()
): { node: Node; scope: Scope; followed: Binding[]; viaMember: boolean } {
  const followed: Binding[] = []
  const members = new Set<Node>()
  let viaMember = false
  for (;;) {
    node = unwrapValue(node)
    if (node.type === 'MemberExpression') {
      // `const a = { x: a.x }` has no end
      if (members.has(node)) return { node, scope, followed, viaMember }
      members.add(node)
      const m = followMember(node, scope, active)
      followed.push(...m.followed)
      if (!m.target) return { node, scope, followed, viaMember }
      viaMember = true
      node = m.target.node
      scope = m.target.scope
      continue
    }
    const b = constBinding(node, scope)
    if (!b || active.has(b)) return { node, scope, followed, viaMember }
    active.add(b)
    followed.push(b)
    node = b.init as Node
    scope = b.scope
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

/** `true` / `false` for a literal (or unannotated const) boolean, `undefined` when unknown. */
export function resolveBoolean(node: Node, scope: Scope): boolean | undefined {
  const { node: n } = followConst(node, scope)
  return n.type === 'Literal' && typeof n.value === 'boolean' ? n.value : undefined
}

export function isUndefinedLiteral(node: Node): boolean {
  const n = unwrapValue(node)
  return n.type === 'Identifier' && n.name === 'undefined'
}

/** `undefined` itself, or an unannotated `const` that is: TypeScript types it `undefined`, so it is as absent as the literal. */
export function isUndefinedValue(node: Node, scope: Scope): boolean {
  return isUndefinedLiteral(followConst(node, scope).node)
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

type Presence = 'defined' | 'absent' | 'maybe'

/**
 * Whether an object literal's property value is there for sure: a literal (`null` included), a template, an object or
 * an array literal is `'defined'`; `undefined` itself, or an unannotated `const` that is (TypeScript types it
 * `undefined`, so it is as absent as the literal), is `'absent'`; any other value is `'maybe'`. A value that a member
 * reads (`opts.p`, whether the scanner can follow the member or not) is always `'maybe'`, whatever the object it comes
 * from says: a change of that object since it was written may have replaced the value (it makes the key a
 * maybe-key, not the object that holds it unstable: the literal's keys are fixed when it is evaluated). `late` is a member
 * that only a literal property of a `const` object literal stands behind (`{ a: cfg.a }`, `const cfg = { a: 1 }`).
 */
function presenceOf(node: Node, scope: Scope): { presence: Presence; late: boolean } {
  const { node: n, viaMember } = followConst(node, scope)
  if (viaMember || n.type === 'MemberExpression') {
    const literal =
      n.type === 'Literal' ||
      n.type === 'TemplateLiteral' ||
      n.type === 'ObjectExpression' ||
      n.type === 'ArrayExpression'
    return { presence: 'maybe', late: viaMember && literal }
  }
  if (isUndefinedLiteral(n)) return { presence: 'absent', late: false }
  const defined =
    n.type === 'Literal' ||
    n.type === 'TemplateLiteral' ||
    n.type === 'ObjectExpression' ||
    n.type === 'ArrayExpression'
  return { presence: defined ? 'defined' : 'maybe', late: false }
}

/** The object literal `node` reaches, and whether something may have changed it since it was written (`held`). */
function reach(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): { n: Node; s: Scope; held: boolean } {
  const { node: n, scope: s, followed, viaMember } = followConst(node, scope)
  // the object itself may have changed before it is read
  return { n, s, held: viaMember || !followed.every(readOnce) }
}

/**
 * Whether an object nothing can have changed is what `node` stands for: an object literal without a spread, written
 * inline or reached through unannotated `const`s that the program reads once (`readOnce`), none of them exported or
 * another file's, and no member followed. The one rule of stability for what the scanner reads from a value: anything
 * else (an annotated `const`, a parameter, a call, a member path, an import, a `const` read elsewhere) may hold
 * something other than what it was written with. Precision loss: an object read again is unstable, though the read may
 * not change it.
 */
export function stableObject(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): boolean {
  const { n, held } = reach(node, scope, readOnce)
  return (
    n.type === 'ObjectExpression' &&
    !held &&
    !(n.properties as Node[]).some((p) => p.type === 'SpreadElement')
  )
}

/**
 * The keys an rpc `args` object literal (or a `match` object) serializes. The SDK drops a key whose value is
 * `undefined` from the request, so a key that is `undefined` itself (or an unannotated `const` that is) is absent, a
 * key with a literal value is present for sure, and any other key may be absent, whatever its value: the scanner has
 * no types, so an identifier, a call or a member may hold `undefined`. `keys` are the keys that may be sent, `maybe` the
 * ones of them that may be absent (a subset of `keys`); `keys` is sorted and unique, `maybe` is ordered (below).
 * `undefined` when the object has a spread, a computed key that doesn't resolve, or isn't an object literal at all
 * (an annotated `const`, a parameter, a call): its keys are not known, which is as unstable as an object that was
 * written with them (`stable`).
 *
 * `maybe` lists last the keys whose only uncertainty is a member read of a `const` object literal whose property is a
 * literal (`{ a: cfg.a }`, `const cfg = { a: 1 }`): they are the ones a caller that cannot vary every maybe-key should
 * vary last. The rest are sorted, and so are those.
 *
 * Whether the keys are what the request carries is `stable` (`stableObject`). A POST request keeps the object it is
 * given and serializes it when it runs, and `match` reads it when it is called, so a change of the object before that
 * moves the keys. It is not stable when the object is a `const` that `readOnce` says the program reads elsewhere (or
 * another file does) or when a member was followed to reach it. A value read through a member of another object makes
 * its key a `maybe` one (its presence may have changed) but not the object unstable: the literal's keys are fixed when
 * it is evaluated and nothing else holds it. The keys stay a candidate then (the literal's keys, as they are written, except that a key written as
 * `undefined` is a `maybe`: it may have been set since), but they prove nothing: a caller that grades a request by them
 * (a `match` that sends nothing, the call an rpc answers with a row) must not take them for what is sent, and warns.
 * Precision loss: an object read again is unstable, though the read may not change it.
 */
export function argumentKeys(
  node: Node,
  scope: Scope,
  readOnce: (binding: Binding) => boolean
): { keys: string[]; maybe: string[]; stable: boolean } | undefined {
  const { n, s, held } = reach(node, scope, readOnce)
  if (n.type !== 'ObjectExpression') return undefined
  const state = new Map<string, { presence: Presence; late: boolean }>()
  for (const p of n.properties as Node[]) {
    if (p.type !== 'Property') return undefined
    const k = propertyKey(p, s)
    if (k === undefined) return undefined
    // a getter or a method is not a value the scanner reads
    const value =
      p.kind === 'init' && !p.method
        ? presenceOf(p.value as Node, s)
        : { presence: 'maybe' as const, late: false }
    state.set(k, value)
  }
  const keys: string[] = []
  const maybe: string[] = []
  const late: string[] = []
  for (const [k, v] of state) {
    if (v.presence === 'absent' && !held) continue
    keys.push(k)
    if (v.presence !== 'defined') (v.late ? late : maybe).push(k)
  }
  return {
    keys: keys.sort(),
    maybe: [...maybe.sort(), ...late.sort()],
    stable: !held,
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
