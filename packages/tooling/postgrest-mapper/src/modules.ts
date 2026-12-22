import { posix } from 'node:path'
import { parseSync, visitorKeys } from 'oxc-parser'
import {
  declareStatements,
  isNode,
  patternIds,
  Scope,
  type Binding,
  type ModuleHost,
  type Node,
} from './ast'

/** One parsed source file of the module graph. */
export interface ParsedModule {
  fileName: string
  sourceText: string
  program: Node
  parseErrors: number
}

type ExportEntry =
  | { kind: 'local'; local: string }
  | { kind: 'default'; node: Node; binding?: Binding }
  | { kind: 'from'; specifier: string; name: string }

interface ExportTable {
  named: Map<string, ExportEntry>
  /** the specifiers of `export * from` */
  stars: string[]
}

const SCRIPT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
/** What TypeScript reads for a specifier that names a built file (`./a.js` is `./a.ts`). */
const SOURCE_OF: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
}

/** Candidate file names for the path a relative specifier names, in the order TypeScript tries them. */
export function fileCandidates(
  base: string,
  join: (...parts: string[]) => string = posix.join
): string[] {
  const out: string[] = []
  const ext = SCRIPT.find((e) => base.endsWith(e))
  if (ext) {
    for (const source of SOURCE_OF[ext] ?? []) out.push(base.slice(0, -ext.length) + source)
    out.push(base)
  } else {
    for (const e of SCRIPT) out.push(base + e)
  }
  for (const e of SCRIPT) out.push(join(base, `index${e}`))
  return out
}

const nameOf = (node: Node): string =>
  node.type === 'Identifier' ? (node.name as string) : String((node as { value?: unknown }).value)

/**
 * The parsed files of a scan and the modules they import (whether or not they are scanned themselves), with how each
 * import specifier resolves. Resolution is not done here: the loader (`loadModules`) fills `resolutions` from the
 * file system, and a graph built from in-memory files resolves relative specifiers among the files it holds.
 */
export class ModuleGraph implements ModuleHost {
  private readonly modules = new Map<string, ParsedModule>()
  private readonly resolutions = new Map<string, string | undefined>()
  private readonly scopes = new Map<string, Scope>()
  private readonly tables = new Map<string, ExportTable>()
  private readonly assigned = new Map<string, Set<string>>()

  /** Parses `sourceText` as `fileName` unless the graph already holds that file. */
  add(fileName: string, sourceText: string): ParsedModule {
    const held = this.modules.get(fileName)
    if (held) return held
    const result = parseSync(fileName, sourceText, { preserveParens: false })
    const module = {
      fileName,
      sourceText,
      program: result.program as unknown as Node,
      parseErrors: result.errors.length,
    }
    this.modules.set(fileName, module)
    return module
  }

  has(fileName: string): boolean {
    return this.modules.has(fileName)
  }

  module(fileName: string): ParsedModule | undefined {
    return this.modules.get(fileName)
  }

  fileNames(): string[] {
    return [...this.modules.keys()]
  }

  /** The module scope: the top-level bindings of the file, an import standing for its specifier. */
  moduleScope(fileName: string): Scope {
    let scope = this.scopes.get(fileName)
    if (!scope) {
      scope = new Scope(undefined, fileName, this)
      declareStatements(scope, (this.modules.get(fileName)?.program.body ?? []) as Node[], true)
      this.scopes.set(fileName, scope)
    }
    return scope
  }

  /** The static module specifiers of a file's imports and re-exports. */
  specifiers(fileName: string): string[] {
    const out = new Set<string>()
    for (const stmt of (this.modules.get(fileName)?.program.body ?? []) as Node[]) {
      if (
        (stmt.type === 'ImportDeclaration' ||
          stmt.type === 'ExportNamedDeclaration' ||
          stmt.type === 'ExportAllDeclaration') &&
        typeof stmt.source?.value === 'string' &&
        stmt.importKind !== 'type' &&
        stmt.exportKind !== 'type'
      ) {
        out.add(stmt.source.value)
      }
    }
    return [...out]
  }

  setResolution(from: string, specifier: string, target: string | undefined): void {
    this.resolutions.set(`${from}\0${specifier}`, target)
  }

  hasResolution(from: string, specifier: string): boolean {
    return this.resolutions.has(`${from}\0${specifier}`)
  }

  /** The file a specifier written in `from` names: what the loader resolved, else a relative path among the held files. */
  resolve(from: string, specifier: string): string | undefined {
    const key = `${from}\0${specifier}`
    if (this.resolutions.has(key)) return this.resolutions.get(key)
    if (!specifier.startsWith('.')) return undefined
    const base = posix.join(posix.dirname(from), specifier)
    return fileCandidates(base).find((candidate) => this.modules.has(candidate))
  }

  // ------------------------------------------------------------ ModuleHost
  resolveImport(binding: Binding): Binding | undefined {
    const { imported, scope } = binding
    if (!imported || scope.file === undefined) return undefined
    const target = this.resolve(scope.file, imported.specifier)
    if (target === undefined) return undefined
    return imported.name === '*' ? this.namespaceOf(target) : this.exportOf(target, imported.name)
  }

  exportOf(file: string, name: string, seen = new Set<string>()): Binding | undefined {
    const key = `${file}\0${name}`
    if (seen.has(key) || !this.modules.has(file)) return undefined
    seen.add(key)
    const table = this.exportTable(file)
    const entry = table.named.get(name)
    if (entry) {
      const scope = this.moduleScope(file)
      switch (entry.kind) {
        case 'default':
          // no variable declares it, so no read of the file counts (`reachIn`: public); `source` is what it holds.
          // One identity per export: the `active` guards of the resolvers are sets of Bindings, so a default export
          // that reads itself (through another module) must meet the same Binding again to end the walk.
          return (entry.binding ??= {
            init: entry.node,
            annotated: false,
            scope,
            source: entry.node,
          })
        case 'local': {
          const b = scope.lookup(entry.local)
          return b?.imported ? this.resolveImport(b) : b
        }
        case 'from': {
          const target = this.resolve(file, entry.specifier)
          if (target === undefined) return undefined
          return entry.name === '*'
            ? this.namespaceOf(target)
            : this.exportOf(target, entry.name, seen)
        }
      }
    }
    if (name === 'default') return undefined
    for (const star of table.stars) {
      const target = this.resolve(file, star)
      const found = target === undefined ? undefined : this.exportOf(target, name, seen)
      if (found) return found
    }
    return undefined
  }

  isWritten(binding: Binding): boolean {
    const { file } = binding.scope
    const name = binding.id?.name as string | undefined
    if (file === undefined || name === undefined) return false
    let names = this.assigned.get(file)
    if (!names) {
      names = new Set<string>()
      const found = names
      const target = (pattern: Node): void => {
        let node = pattern
        // `(name as T) = x`, `name! = x`: the variable written through a wrapper
        while (node.type.startsWith('TS') && isNode(node.expression)) node = node.expression
        for (const id of patternIds(node)) found.add(id.name as string)
      }
      const visit = (node: Node): void => {
        if (node.type === 'AssignmentExpression') target(node.left as Node)
        else if (node.type === 'UpdateExpression') target(node.argument as Node)
        else if (
          (node.type === 'ForInStatement' || node.type === 'ForOfStatement') &&
          (node.left as Node).type !== 'VariableDeclaration'
        ) {
          target(node.left as Node)
        }
        for (const key of visitorKeys[node.type] ?? []) {
          const child = node[key] as unknown
          for (const c of Array.isArray(child) ? child : [child]) if (isNode(c)) visit(c)
        }
      }
      const program = this.modules.get(file)?.program
      if (program) visit(program)
      this.assigned.set(file, names)
    }
    return names.has(name)
  }

  private namespaceOf(file: string): Binding | undefined {
    return this.modules.has(file)
      ? { annotated: false, scope: this.moduleScope(file), namespace: file }
      : undefined
  }

  private exportTable(file: string): ExportTable {
    let table = this.tables.get(file)
    if (table) return table
    table = { named: new Map(), stars: [] }
    this.tables.set(file, table)
    for (const stmt of (this.modules.get(file)?.program.body ?? []) as Node[]) {
      if (stmt.exportKind === 'type') continue
      const specifier =
        typeof stmt.source?.value === 'string' ? (stmt.source.value as string) : undefined
      switch (stmt.type) {
        case 'ExportAllDeclaration':
          if (specifier === undefined) break
          if (stmt.exported) {
            table.named.set(nameOf(stmt.exported as Node), { kind: 'from', specifier, name: '*' })
          } else {
            table.stars.push(specifier)
          }
          break
        case 'ExportDefaultDeclaration': {
          const d = stmt.declaration as Node
          if (d.id && (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration')) {
            table.named.set('default', { kind: 'local', local: d.id.name })
          } else {
            // an anonymous function or class is no local: it is the expression itself (`callable` reads it)
            table.named.set('default', { kind: 'default', node: d })
          }
          break
        }
        case 'ExportNamedDeclaration': {
          const d = stmt.declaration as Node | null
          if (d?.type === 'VariableDeclaration') {
            for (const decl of d.declarations as Node[]) {
              for (const id of patternIds(decl.id as Node)) {
                table.named.set(id.name, { kind: 'local', local: id.name })
              }
            }
          } else if (d && isNode(d.id) && d.id.type === 'Identifier') {
            table.named.set(d.id.name, { kind: 'local', local: d.id.name })
          }
          for (const s of (stmt.specifiers ?? []) as Node[]) {
            if (s.exportKind === 'type') continue
            const local = nameOf(s.local as Node)
            const exported = nameOf(s.exported as Node)
            table.named.set(
              exported,
              specifier === undefined
                ? { kind: 'local', local }
                : { kind: 'from', specifier, name: local }
            )
          }
          break
        }
      }
    }
    return table
  }
}
