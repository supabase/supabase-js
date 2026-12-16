import { MAX_RESOLVED_VALUES } from './methods'
import { type Binding, type Node, type Scope } from './ast'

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
  const b = scope.lookup(node.name)
  return b?.init && !b.annotated ? b : undefined
}

/**
 * The initializer behind a chain of unannotated `const` identifiers, with the scope it is evaluated in. A binding in
 * `active` is being resolved up the stack, so it stops the chain; the bindings followed are added to it and returned.
 */
export function followConst(
  node: Node,
  scope: Scope,
  active = new Set<Binding>()
): { node: Node; scope: Scope; followed: Binding[] } {
  const followed: Binding[] = []
  for (;;) {
    node = unwrapValue(node)
    const b = constBinding(node, scope)
    if (!b || active.has(b)) return { node, scope, followed }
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
 * string literals and template literals without substitutions (the parser cooks them as ECMAScript does, so the value
 * equals the literal type TypeScript infers), unannotated same-file `const` identifiers, conditionals whose branches
 * both resolve, and `as const` / `satisfies` / parenthesised forms of those.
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

function resolveFollowed(n: Node, s: Scope, active: Set<Binding>): string[] | undefined {
  switch (n.type) {
    case 'Literal':
      return typeof n.value === 'string' ? [n.value] : undefined
    case 'TemplateLiteral': {
      if ((n.expressions as Node[]).length > 0) return undefined
      const cooked = n.quasis[0]?.value?.cooked
      return typeof cooked === 'string' ? [cooked] : undefined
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
