import { visitorKeys } from 'oxc-parser'
import { scanSource, type ScanOptions, type ScanResult } from '../src'
import {
  childScope,
  enterScope,
  isNode,
  patternIds,
  type Binding,
  type Node,
  type Scope,
} from '../src/ast'
import { ModuleGraph } from '../src/modules'
import type { Access } from '../src/resolve'

export function scan(source: string, options?: ScanOptions, fileName = 'a.ts'): ScanResult {
  return scanSource(fileName, source, options)
}

/** `kind|schemas|name|select` per select request, for compact assertions. */
export function selects(result: ScanResult): string[] {
  return result.selects.map((s) => {
    const t = s.target
    const schemas = t.schemas === 'exposed' ? '*' : t.schemas.join(',')
    const name =
      t.kind === 'f' ? `${t.function}(${t.keys ? t.keys.join(',') : '?'}):${t.method}` : t.relation
    return `${t.kind}|${schemas}|${name}|${s.select}`
  })
}

/**
 * `kind|schemas|name|select|operand` per operand request; the column of an order through a `referencedTable` reads
 * `table#column`.
 */
export function operands(result: ScanResult): string[] {
  return result.operands.map((o) => {
    const t = o.target
    const schemas = t.schemas === 'exposed' ? '*' : t.schemas.join(',')
    const name = t.kind === 'f' ? t.function : t.relation
    return `${t.kind}|${schemas}|${name}|${o.select}|${o.table === undefined ? '' : `${o.table}#`}${o.operand}`
  })
}

/** Whether an identifier reads the variable it names (the scanner's `isReference`, for the shapes `probeOf` reads). */
function reads(node: Node, parent: Node): boolean {
  switch (parent.type) {
    case 'MemberExpression':
      return parent.property !== node || parent.computed
    case 'Property':
      return parent.computed || parent.key !== node || parent.value === node
    case 'VariableDeclarator':
      return parent.id !== node
    case 'ImportNamespaceSpecifier':
      return false
    default:
      return !parent.type.startsWith('TS') || parent.type === 'TSAsExpression'
  }
}

/** The argument of `probe(...)` in `app.ts`, its scope, and how far the file reads each variable (`Access`). */
export function probeOf(files: Record<string, string>): {
  node: Node
  scope: Scope
  access: Access
} {
  const graph = new ModuleGraph()
  for (const [f, text] of Object.entries(files)) graph.add(f, text)
  const counts = new Map<Node, number>()
  const exported = new Set<Node>()
  let found: { node: Node; scope: Scope } | undefined
  const walk = (node: Node, parent: Node, outer: Scope): void => {
    const scope = enterScope(node, outer)
    if (node.type === 'Identifier' && reads(node, parent)) {
      const id = scope.lookup(node.name as string)?.id
      if (id && id !== node) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    if (
      node.type === 'ExportNamedDeclaration' &&
      node.declaration?.type === 'VariableDeclaration'
    ) {
      for (const d of node.declaration.declarations as Node[]) {
        for (const id of patternIds(d.id as Node)) exported.add(id)
      }
    }
    if (
      node.type === 'CallExpression' &&
      (node.callee as Node).type === 'Identifier' &&
      node.callee.name === 'probe'
    ) {
      found = { node: node.arguments[0] as Node, scope }
    }
    for (const key of visitorKeys[node.type] ?? []) {
      const child = node[key] as unknown
      for (const c of Array.isArray(child) ? child : [child]) {
        if (isNode(c)) walk(c, node, childScope(node, key, scope, outer))
      }
    }
  }
  const program = graph.module('app.ts')!.program
  for (const statement of program.body as Node[])
    walk(statement, program, graph.moduleScope('app.ts'))
  const access: Access = (b: Binding) =>
    b.scope.file !== 'app.ts' || !b.id || exported.has(b.id)
      ? 'public'
      : counts.get(b.id) === 1
        ? 'once'
        : 'shared'
  return { ...found!, access }
}
