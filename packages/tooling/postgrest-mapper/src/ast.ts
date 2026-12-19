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
   * What initialized the variable at run time, whatever `init` holds of it: the initializer of any `const`, `let` or `var`
   * (an annotated one, one with literal types and one with `as T` included), the expression a destructured name is read
   * out of (a member of the initializer, `?? default` for a default), a declared function or class. `id` is the
   * identifier that declares it, which is what a read counts against (`init` is shared by every name a pattern declares).
   * Absent for what nothing in the program gives a value: a parameter, a loop variable, an import, a `let` without one.
   */
  source?: { node: Node; id: Node }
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

  declare(name: string, init?: Node, annotated = false, source?: Binding['source']): void {
    this.bindings.set(name, { init, annotated, scope: this, source })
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
 * them (directly, or through a type parameter of the function constrained to one) a column list. Any other parameter
 * (optional, with a default, destructured, rest, or of another type) is declared bare.
 */
function declareParam(scope: Scope, param: Node, constraints: ReadonlyMap<string, Node>): void {
  if (param.type !== 'Identifier' || param.optional) return declarePattern(scope, param)
  let type = param.typeAnnotation?.typeAnnotation as Node | undefined
  const values = literalTypes(type)
  if (values) {
    scope.declare(param.name, { type: LITERAL_TYPES, start: param.start, end: param.end, values })
    return
  }
  if (type?.type === 'TSTypeReference' && type.typeName?.type === 'Identifier') {
    type = constraints.get(type.typeName.name as string) ?? type
  }
  if (isColumnListType(type, scope)) {
    scope.declare(param.name, { type: COLUMN_LIST, start: param.start, end: param.end })
  } else {
    scope.declare(param.name)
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
        bound(
          e,
          from &&
            memberOf(from, { type: 'Literal', start: from.start, end: from.end, value: i }, true)
        )
      )
    case 'AssignmentPattern':
      return bound(
        pattern.left,
        from && {
          type: 'LogicalExpression',
          start: from.start,
          end: from.end,
          operator: '??',
          left: from,
          right: pattern.right,
        }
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

function declarePattern(scope: Scope, pattern: Node | null | undefined, from?: Node): void {
  for (const { id, from: source } of bound(pattern, from)) {
    // `from` is null where the parser writes no initializer (`let { a }`, a parameter): no source, not a null one
    scope.declare(id.name, undefined, false, source ? { node: source, id } : undefined)
  }
}

/** Declares what the statements bind in `scope` itself (lexical declarations, functions, classes, imports). */
export function declareStatements(scope: Scope, statements: readonly Node[]): void {
  for (const raw of statements) {
    const stmt =
      (raw.type === 'ExportNamedDeclaration' || raw.type === 'ExportDefaultDeclaration') &&
      raw.declaration
        ? (raw.declaration as Node)
        : raw
    switch (stmt.type) {
      case 'VariableDeclaration':
        for (const d of stmt.declarations as Node[]) {
          const id = d.id as Node
          const types =
            stmt.kind === 'const' && id.type === 'Identifier'
              ? literalTypes(id.typeAnnotation)
              : undefined
          const source = d.init ? { node: d.init as Node, id } : undefined
          if (types) {
            // the declared type wins over the initializer (`const t: 'a' | 'b' = 'a'` is `'a' | 'b'`); what ran is the
            // initializer, which `source` keeps
            scope.declare(
              id.name,
              { type: LITERAL_TYPES, start: id.start, end: id.end, values: types },
              false,
              source
            )
          } else if (stmt.kind === 'const' && id.type === 'Identifier' && d.init) {
            scope.declare(id.name, d.init as Node, id.typeAnnotation != null, source)
          } else {
            declarePattern(scope, id, d.init as Node | undefined)
          }
        }
        break
      case 'FunctionDeclaration':
        if (stmt.id?.type === 'Identifier') {
          scope.declare(stmt.id.name, undefined, false, { node: stmt, id: stmt.id })
        }
        break
      case 'ClassDeclaration':
      case 'TSEnumDeclaration':
      case 'TSImportEqualsDeclaration':
      case 'TSModuleDeclaration':
        if (stmt.id?.type === 'Identifier') {
          scope.declare(
            stmt.id.name,
            undefined,
            false,
            stmt.type === 'ClassDeclaration' ? { node: stmt, id: stmt.id } : undefined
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
            scope.declare(s.local.name)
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
    case 'Program': {
      const s = new Scope(parent)
      declareStatements(s, node.body)
      return s
    }
    case 'BlockStatement':
    case 'StaticBlock':
    case 'TSModuleBlock': {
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
        s.declare(node.id.name)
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
      if (node.left?.type === 'VariableDeclaration') {
        for (const d of node.left.declarations as Node[]) declarePattern(s, d.id)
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
