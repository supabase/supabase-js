import { visitorKeys } from 'oxc-parser'

// Minimal ESTree / TS-ESTree view of oxc-parser's AST, plus the lexical scopes the resolvers need.

/** An AST node. oxc-parser's node types are a large union; the scanner reads a handful of fields by name. */
export interface Node {
  type: string
  start: number
  end: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any
}

export interface Binding {
  /**
   * What the binding's value is: the initializer of `const name = init`, a `LiteralTypes` node for a `const` or a
   * parameter annotated with string literal types, or a `ColumnList` node for a parameter annotated with a list of
   * them; absent for every other kind of binding
   */
  init?: Node
  /**
   * The identifier that declares the variable (every `const`, `let`, `var`, parameter, loop variable, function and class,
   * a name of a destructuring pattern included): what the scanner counts the reads of, and the writes through, since an
   * initializer is shared by every name a pattern declares. Absent for an import and a namespace, which are read in the
   * module they come from, and for a default export, which no name declares.
   */
  id?: Node
  /**
   * What initialized the variable at run time, whatever `init` holds of it: the initializer of any `const`, `let` or `var`
   * (an annotated one, one with literal types and one with `as T` included), the expression a destructured name is read
   * out of (a member of the initializer, `?? default` for a default), the default of a parameter, the element of the
   * iterable of a `for...of`, a declared function or class, the expression of a default export. Absent for what nothing in
   * the program gives a value: a parameter with no default, a `for...in` variable, an import, a `let` without one.
   */
  source?: Node
  /**
   * `source` is one of the values the variable may hold, not what it holds: a name a parameter declares that has a
   * default (a caller may pass anything else), which a discovery walk reads as a candidate of an incomplete result
   */
  partial?: true
  /**
   * The initializers of the declarations of a `var` after its first (`var a = 1; if (f) { var a = 2 }`): one variable,
   * which holds any of them, each evaluated in the scope it is written in
   */
  redeclared?: { source: Node; scope: Scope }[]
  /** declared with an explicit type annotation: the literal type is gone */
  annotated: boolean
  /** the scope the initializer is evaluated in */
  scope: Scope
  /** `import { name } from 'specifier'` (`name` is `*` for a namespace import, `default` for the default export) */
  imported?: { specifier: string; name: string }
  /** a namespace (`import * as ns`, `export * as ns`): the file whose exports its members are */
  namespace?: string
}

/** What the scanner needs of the modules a file imports (implemented by `ModuleGraph`). */
export interface ModuleHost {
  /** The binding an import names in the module it comes from, followed through re-exports; `undefined` when unknown */
  resolveImport(binding: Binding): Binding | undefined
  /** The binding a module exports under `name` */
  exportOf(file: string, name: string): Binding | undefined
  /**
   * Whether the module that declares `binding` assigns a variable of its name anywhere (`name = x`, `name++`, `[name] = x`,
   * `for (name of x)`): what a variable was initialized with (`Binding.source`) is then not what it holds. By name, not by
   * scope: a same-named variable of another scope that is assigned counts too (precision loss: the walk stops at this one).
   */
  isWritten(binding: Binding): boolean
}

export class Scope {
  readonly bindings = new Map<string, Binding>()
  /** The type names this scope declares (aliases, interfaces, classes, imports, type parameters) */
  readonly types = new Set<string>()
  /** The file the scope belongs to (inherited): what an import's specifier is relative to */
  readonly file: string | undefined
  readonly host: ModuleHost | undefined
  constructor(
    readonly parent?: Scope,
    file?: string,
    host?: ModuleHost
  ) {
    this.file = file ?? parent?.file
    this.host = host ?? parent?.host
  }

  /** The binding as declared: an import is not followed. */
  lookup(name: string): Binding | undefined {
    return this.bindings.get(name) ?? this.parent?.lookup(name)
  }

  /** The binding `name` stands for, an import followed to the module it comes from. */
  resolve(name: string): Binding | undefined {
    const b = this.lookup(name)
    return b?.imported ? this.host?.resolveImport(b) : b
  }

  /** Whether a type named `name` is declared in this scope or an enclosing one: it is not the global of that name. */
  hasType(name: string): boolean {
    return this.types.has(name) || (this.parent?.hasType(name) ?? false)
  }

  /** `evaluated` is the scope the initializer is evaluated in, when it is not this one (a `var` written in a block). */
  declare(
    name: string,
    id: Node,
    init?: Node,
    annotated = false,
    source?: Node,
    partial = false,
    evaluated: Scope = this
  ): void {
    this.bindings.set(name, {
      id,
      init,
      annotated,
      scope: evaluated,
      source,
      ...(partial ? { partial } : {}),
    })
  }

  /**
   * A `var` this scope already holds, declared again: its initializer is one more value the variable may hold
   * (`Binding.redeclared`). `false` when the scope holds none of that name.
   */
  redeclare(name: string, source: Node | undefined, evaluated: Scope): boolean {
    const b = this.bindings.get(name)
    if (!b) return false
    if (source) (b.redeclared ??= []).push({ source, scope: evaluated })
    return true
  }

  declareImport(name: string, specifier: string, imported: string): void {
    this.bindings.set(name, {
      annotated: false,
      scope: this,
      imported: { specifier, name: imported },
    })
  }
}

/** The pseudo node of a `const` declared with string literal types: the type, not the initializer, is its value. */
export const LITERAL_TYPES = 'LiteralTypes'

/** The pseudo node of a parameter declared as a list of string literal types: a column list, whatever its length. */
export const COLUMN_LIST = 'ColumnList'

/** The string literal types a type annotation names (`'a'`, `'a' | 'b'`), or `undefined` for any other type. */
export function literalTypes(annotation: Node | null | undefined): string[] | undefined {
  const type =
    annotation?.type === 'TSTypeAnnotation' ? (annotation.typeAnnotation as Node) : annotation
  switch (type?.type) {
    case 'TSLiteralType': {
      const lit = type.literal as Node
      if (lit.type === 'Literal') return typeof lit.value === 'string' ? [lit.value] : undefined
      if (lit.type === 'TemplateLiteral' && (lit.expressions as Node[]).length === 0) {
        const cooked = lit.quasis[0]?.value?.cooked
        return typeof cooked === 'string' ? [cooked] : undefined
      }
      return undefined
    }
    case 'TSParenthesizedType':
      return literalTypes(type.typeAnnotation as Node)
    case 'TSUnionType': {
      const out = new Set<string>()
      for (const t of type.types as Node[]) {
        const values = literalTypes(t)
        if (!values) return undefined
        for (const v of values) out.add(v)
      }
      return [...out]
    }
    default:
      return undefined
  }
}

/**
 * Whether a type is a list of string literal types: `('a' | 'b')[]`, `readonly ['a', 'b']`, `Array<'a'>`,
 * `ReadonlyArray<'a' | 'b'>`. The global `Array` and `ReadonlyArray` only: one a scope declares is not a list.
 */
function isColumnListType(type: Node | undefined, scope: Scope): boolean {
  switch (type?.type) {
    case 'TSParenthesizedType':
      return isColumnListType(type.typeAnnotation as Node, scope)
    case 'TSTypeOperator':
      return type.operator === 'readonly' && isColumnListType(type.typeAnnotation as Node, scope)
    case 'TSArrayType':
      return literalTypes(type.elementType as Node) !== undefined
    case 'TSTupleType':
      return (type.elementTypes as Node[]).every((t) => literalTypes(t) !== undefined)
    case 'TSTypeReference': {
      const name = type.typeName as Node
      const args = type.typeArguments?.params as Node[] | undefined
      return (
        name.type === 'Identifier' &&
        (name.name === 'Array' || name.name === 'ReadonlyArray') &&
        !scope.hasType(name.name) &&
        args?.length === 1 &&
        literalTypes(args[0]) !== undefined
      )
    }
    default:
      return false
  }
}

/**
 * Declares a required identifier parameter by what its annotation says: string literal types are its values, a list of
 * them (directly, or through a type parameter of the function constrained to one) a column list. A parameter with a
 * default that is annotated with string literal types holds one of them, the default included (TypeScript checks it).
 * Any other parameter (optional, with a default, destructured, rest, or of another type) is declared bare, a default
 * as one value of several (`partial`: what a caller passes is not seen).
 */
function declareParam(scope: Scope, param: Node, constraints: ReadonlyMap<string, Node>): void {
  const left = param.type === 'AssignmentPattern' ? (param.left as Node) : undefined
  const defaulted = left?.type === 'Identifier' ? literalTypes(left.typeAnnotation) : undefined
  if (left && defaulted) {
    const types = { type: LITERAL_TYPES, start: left.start, end: left.end, values: defaulted }
    return scope.declare(left.name, left, types, false, param.right as Node)
  }
  if (param.type !== 'Identifier' || param.optional)
    return declarePattern(scope, param, undefined, true)
  let type = param.typeAnnotation?.typeAnnotation as Node | undefined
  const values = literalTypes(type)
  if (values) {
    scope.declare(param.name, param, {
      type: LITERAL_TYPES,
      start: param.start,
      end: param.end,
      values,
    })
    return
  }
  if (type?.type === 'TSTypeReference' && type.typeName?.type === 'Identifier') {
    type = constraints.get(type.typeName.name as string) ?? type
  }
  if (isColumnListType(type, scope)) {
    scope.declare(param.name, param, { type: COLUMN_LIST, start: param.start, end: param.end })
  } else {
    scope.declare(param.name, param)
  }
}

export function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'
}

/** `from.key` as a member read: a name that is not an identifier (`'a'`, `0`) is read as a computed key. */
function memberOf(from: Node, key: Node, computed: boolean): Node {
  return {
    type: 'MemberExpression',
    start: key.start,
    end: key.end,
    object: from,
    property: key,
    computed: computed || key.type !== 'Identifier',
    optional: false,
  }
}

/** An element of an array or an iterable, whichever: a numeric index is no key (`from[0]`, read as a computed one). */
function elementOf(from: Node, index: number): Node {
  return memberOf(from, { type: 'Literal', start: from.start, end: from.end, value: index }, true)
}

/**
 * The identifiers a pattern declares, each with the expression it takes its value from when `from`, the expression the
 * pattern destructures, is given: a member of it, `?? default` where the pattern has a default, and the whole of it for a
 * rest (a copy, whose members are the same).
 */
function bound(pattern: Node | null | undefined, from?: Node): { id: Node; from?: Node }[] {
  switch (pattern?.type) {
    case 'Identifier':
      return [{ id: pattern, from }]
    case 'ObjectPattern':
      return (pattern.properties as Node[]).flatMap((p) =>
        p.type === 'RestElement'
          ? bound(p.argument, from)
          : bound(p.value, from && memberOf(from, p.key, p.computed))
      )
    case 'ArrayPattern':
      return (pattern.elements as (Node | null)[]).flatMap((e, i) =>
        bound(e, from && elementOf(from, i))
      )
    case 'AssignmentPattern':
      // a pattern with no expression to read (a parameter) is given what its default writes: that is what the names hold
      // when nothing is passed. Precision loss: a value that is passed is unseen, so a name with a default is no more
      // than that default.
      return bound(
        pattern.left,
        from
          ? {
              type: 'LogicalExpression',
              start: from.start,
              end: from.end,
              operator: '??',
              left: from,
              right: pattern.right,
              // a default the pattern writes, not a logical expression of the program: discovery reads both sides
              default: true,
            }
          : (pattern.right as Node)
      )
    case 'RestElement':
      return bound(pattern.argument, from)
    case 'TSParameterProperty':
      return bound(pattern.parameter, from)
    default:
      return []
  }
}

/** The identifiers a pattern declares. */
export function patternIds(pattern: Node | null | undefined): Node[] {
  return bound(pattern).map((b) => b.id)
}

/** `evaluated`: a `var` hoisted into `scope` from the scope its initializer is evaluated in (`hoistVars`). */
function declarePattern(
  scope: Scope,
  pattern: Node | null | undefined,
  from?: Node,
  partial = false,
  evaluated?: Scope
): void {
  for (const { id, from: source } of bound(pattern, from)) {
    if (evaluated && scope.redeclare(id.name, source, evaluated)) continue
    scope.declare(id.name, id, undefined, false, source, partial, evaluated)
  }
}

/**
 * Declares the variables of a declaration in `scope`. `from` is what a declaration that writes no initializer is given
 * (the element of a `for...of`); a `const` that is an identifier with one carries it as its value too. `evaluated`: a
 * `var`, hoisted from the scope its initializer is evaluated in.
 */
function declareVariables(scope: Scope, declaration: Node, from?: Node, evaluated?: Scope): void {
  for (const d of declaration.declarations as Node[]) {
    const id = d.id as Node
    // the parser writes `null` where there is no initializer (`let { a }`, a loop variable): no source, not a null one
    const init = (d.init as Node | null) ?? undefined
    const types =
      declaration.kind === 'const' && id.type === 'Identifier'
        ? literalTypes(id.typeAnnotation)
        : undefined
    if (types) {
      // the declared type wins over the initializer (`const t: 'a' | 'b' = 'a'` is `'a' | 'b'`); what ran is the
      // initializer, which `source` keeps
      scope.declare(
        id.name,
        id,
        { type: LITERAL_TYPES, start: id.start, end: id.end, values: types },
        false,
        init
      )
    } else if (declaration.kind === 'const' && id.type === 'Identifier' && init) {
      scope.declare(id.name, id, init, id.typeAnnotation != null, init)
    } else {
      declarePattern(scope, id, init ?? from, false, evaluated)
    }
  }
}

const FUNCTIONS = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'TSDeclareFunction',
])

/** The nodes that are a function or a module of their own: a `var` below one is theirs, not the enclosing one's. */
const VAR_SCOPES = new Set([
  ...FUNCTIONS,
  'ClassDeclaration',
  'ClassExpression',
  'StaticBlock',
  'TSModuleBlock',
])

/**
 * What a `for...in` or `for...of` declares its variable from: an element of the iterable, for `of` only, marked `loop`:
 * every element, not the first (`discover`). Precision loss: the element is whatever the iterable holds, so a
 * variable that is read again is held where the iterable may hold an object.
 */
function loopElement(loop: Node): Node | undefined {
  return loop.type === 'ForOfStatement'
    ? { ...elementOf(loop.right as Node, 0), loop: true }
    : undefined
}

/**
 * Declares in `scope`, the scope of a function or a module, the `var`s the statements hold wherever they nest (a block, a
 * branch, a loop, a `try`, a `switch`, a label, a loop header), since a `var` belongs to the function, not to the block it is
 * written in. Not into a nested function, class or namespace: theirs. Block level functions are not hoisted: a module is
 * strict, where they are block scoped. `lexical` is the scope `node` is written in: the initializer of a `var` is evaluated
 * in the block it is written in, which this builds as the walk does (`enterScope`), so every binding has its initializer's
 * scope when it is declared, whichever module or use reads it first. A `var` declared again is one variable
 * (`Scope.redeclare`).
 */
function hoistVars(scope: Scope, node: Node, lexical: Scope): void {
  if (VAR_SCOPES.has(node.type) || !/(Statement|Declaration|Clause|Case)$/.test(node.type)) return
  if (node.type === 'VariableDeclaration') {
    if (node.kind === 'var') declareVariables(scope, node, undefined, lexical)
    return
  }
  const inner = enterScope(node, lexical)
  if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
    const left = node.left as Node
    if (left.type === 'VariableDeclaration' && left.kind === 'var') {
      declareVariables(scope, left, loopElement(node), inner)
    }
    return hoistVars(scope, node.body as Node, inner)
  }
  for (const key of visitorKeys[node.type] ?? []) {
    const child: unknown = node[key]
    for (const c of Array.isArray(child) ? child : [child]) {
      if (isNode(c)) hoistVars(scope, c, childScope(node, key, inner, lexical))
    }
  }
}

/**
 * Declares what the statements bind in `scope` itself (lexical declarations, functions, classes, imports). A `var` is not
 * one of them but the function's: `hoist` says `scope` is the function's or the module's, which declares those of the
 * statements too (`hoistVars`).
 */
export function declareStatements(scope: Scope, statements: readonly Node[], hoist = false): void {
  if (hoist) {
    for (const stmt of statements) hoistVars(scope, stmt, scope)
  }
  for (const raw of statements) {
    const stmt =
      (raw.type === 'ExportNamedDeclaration' || raw.type === 'ExportDefaultDeclaration') &&
      raw.declaration
        ? (raw.declaration as Node)
        : raw
    switch (stmt.type) {
      case 'VariableDeclaration':
        if (stmt.kind !== 'var') declareVariables(scope, stmt)
        break
      case 'FunctionDeclaration':
        if (stmt.id?.type === 'Identifier') {
          scope.declare(stmt.id.name, stmt.id, undefined, false, stmt)
        }
        break
      case 'ClassDeclaration':
      case 'TSEnumDeclaration':
      case 'TSImportEqualsDeclaration':
      case 'TSModuleDeclaration':
        if (stmt.id?.type === 'Identifier') {
          scope.declare(
            stmt.id.name,
            stmt.id,
            undefined,
            false,
            stmt.type === 'ClassDeclaration' ? stmt : undefined
          )
          scope.types.add(stmt.id.name)
        }
        break
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
        if (stmt.id?.type === 'Identifier') scope.types.add(stmt.id.name)
        break
      case 'ImportDeclaration':
        for (const s of (stmt.specifiers ?? []) as Node[]) {
          if (s.local?.type !== 'Identifier') continue
          scope.types.add(s.local.name)
          const specifier = stmt.source?.value
          if (
            typeof specifier !== 'string' ||
            stmt.importKind === 'type' ||
            s.importKind === 'type'
          ) {
            scope.declare(s.local.name, s.local)
          } else if (s.type === 'ImportDefaultSpecifier') {
            scope.declareImport(s.local.name, specifier, 'default')
          } else if (s.type === 'ImportNamespaceSpecifier') {
            scope.declareImport(s.local.name, specifier, '*')
          } else {
            const imported = s.imported as Node
            scope.declareImport(
              s.local.name,
              specifier,
              imported.type === 'Identifier' ? imported.name : String(imported.value)
            )
          }
        }
        break
    }
  }
}

/** The scope `node`'s children live in: a new one for scope-creating nodes, `parent` otherwise. */
export function enterScope(node: Node, parent: Scope): Scope {
  switch (node.type) {
    case 'Program':
    case 'StaticBlock':
    case 'TSModuleBlock': {
      const s = new Scope(parent)
      declareStatements(s, node.body, true)
      return s
    }
    case 'BlockStatement': {
      const s = new Scope(parent)
      declareStatements(s, node.body)
      return s
    }
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'TSDeclareFunction': {
      const s = new Scope(parent)
      const constraints = new Map<string, Node>()
      for (const t of (node.typeParameters?.params ?? []) as Node[]) {
        s.types.add(t.name.name)
        if (t.constraint) constraints.set(t.name.name, t.constraint)
      }
      for (const p of node.params as Node[]) declareParam(s, p, constraints)
      if (node.type === 'FunctionExpression' && node.id?.type === 'Identifier') {
        s.declare(node.id.name, node.id)
      }
      return s
    }
    case 'ForStatement': {
      const s = new Scope(parent)
      if (node.init?.type === 'VariableDeclaration') declareStatements(s, [node.init])
      return s
    }
    case 'ForInStatement':
    case 'ForOfStatement': {
      const s = new Scope(parent)
      // a `var` is the function's (`hoistVars`)
      if (node.left?.type === 'VariableDeclaration' && node.left.kind !== 'var') {
        declareVariables(s, node.left, loopElement(node))
      }
      return s
    }
    case 'CatchClause': {
      const s = new Scope(parent)
      declarePattern(s, node.param)
      return s
    }
    case 'SwitchStatement': {
      const s = new Scope(parent)
      declareStatements(
        s,
        (node.cases as Node[]).flatMap((c) => c.consequent as Node[])
      )
      return s
    }
    default:
      return parent
  }
}

/**
 * The scope the `key` child of `node` lives in, given the scope `enterScope` made for the children of `node` and the one
 * `node` is in (`outer`). A switch's discriminant is evaluated before its cases' declarations exist: it lives in `outer`.
 * The `var`s of a function body are the function's, but a parameter initializer does not see them (a parameter with an
 * initializer has an environment of its own, and the body's variables are declared in the one after it): they are
 * declared in a scope of their own that only the body lives in.
 */
export function childScope(node: Node, key: string, scope: Scope, outer: Scope): Scope {
  if (node.type === 'SwitchStatement' && key === 'discriminant') return outer
  if (key === 'body' && FUNCTIONS.has(node.type) && node.body?.type === 'BlockStatement') {
    const vars = new Scope(scope)
    const body = enterScope(node.body as Node, vars)
    for (const stmt of node.body.body as Node[]) hoistVars(vars, stmt, body)
    return vars
  }
  return scope
}
