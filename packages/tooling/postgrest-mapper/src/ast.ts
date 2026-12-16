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
   * What the binding's value is: the initializer of `const name = init`, or a `LiteralTypes` node for a `const`
   * annotated with string literal types; absent for every other kind of binding
   */
  init?: Node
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

  declare(name: string, init?: Node, annotated = false): void {
    this.bindings.set(name, { init, annotated, scope: this })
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

export function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'
}

function declarePattern(scope: Scope, pattern: Node | null | undefined): void {
  if (!pattern) return
  switch (pattern.type) {
    case 'Identifier':
      scope.declare(pattern.name)
      break
    case 'ObjectPattern':
      for (const p of pattern.properties as Node[]) {
        declarePattern(scope, p.type === 'RestElement' ? p.argument : p.value)
      }
      break
    case 'ArrayPattern':
      for (const e of pattern.elements as (Node | null)[]) declarePattern(scope, e)
      break
    case 'AssignmentPattern':
      declarePattern(scope, pattern.left)
      break
    case 'RestElement':
      declarePattern(scope, pattern.argument)
      break
    case 'TSParameterProperty':
      declarePattern(scope, pattern.parameter)
      break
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
          if (types) {
            // the declared type wins over the initializer (`const t: 'a' | 'b' = 'a'` is `'a' | 'b'`)
            scope.declare(id.name, {
              type: LITERAL_TYPES,
              start: id.start,
              end: id.end,
              values: types,
            })
          } else if (stmt.kind === 'const' && id.type === 'Identifier' && d.init) {
            scope.declare(id.name, d.init as Node, id.typeAnnotation != null)
          } else {
            declarePattern(scope, id)
          }
        }
        break
      case 'FunctionDeclaration':
      case 'ClassDeclaration':
      case 'TSEnumDeclaration':
      case 'TSImportEqualsDeclaration':
        if (stmt.id?.type === 'Identifier') scope.declare(stmt.id.name)
        break
      case 'TSModuleDeclaration':
        if (stmt.id?.type === 'Identifier') scope.declare(stmt.id.name)
        break
      case 'ImportDeclaration':
        for (const s of (stmt.specifiers ?? []) as Node[]) {
          if (s.local?.type !== 'Identifier') continue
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
      for (const p of node.params as Node[]) declarePattern(s, p)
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
