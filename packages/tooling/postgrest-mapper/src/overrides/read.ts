import { parseSync } from 'oxc-parser'
import type { Node } from '../ast'
import { DiagnosticCode } from '../content-mapper/options'
import type { Dimension } from '../printer/column-overrides'

/** A problem with the overrides file, at an offset of its text. */
export interface OverrideFinding {
  severity: 'error' | 'warning'
  code: number
  message: string
  /** UTF-16 offset into the overrides file */
  at: number
}

/** One declared dimension of a column: which of its fields are there, and the literal ones with their value. */
export interface DeclaredDimension {
  dimension: Dimension
  at: number
  /** The offset of `value`: its type is not evaluated, only that it is declared */
  value?: number
  nullable?: { value: boolean; at: number }
  required?: { value: boolean; at: number }
}

export interface DeclaredColumn {
  /** `schema.relation.column`, as written */
  key: string
  at: number
  reason?: { value: string; at: number }
  dimensions: DeclaredDimension[]
}

export interface DeclaredOverrides {
  columns: DeclaredColumn[]
}

const DIMENSIONS: readonly Dimension[] = ['read', 'insert', 'update']
const FIELDS: Readonly<Record<Dimension, readonly string[]>> = {
  read: ['value', 'nullable'],
  insert: ['value', 'nullable', 'required'],
  update: ['value', 'nullable', 'required'],
}
/** Declarations of the overrides file that later slices read: a clear refusal now, not a silent skip */
const UNSUPPORTED: readonly string[] = ['embeds', 'functions']

/**
 * Reads `export type Overrides = { columns: { 'schema.relation.column': { read?, insert?, update?, reason } } }` from the
 * text of the overrides file, syntactically. Nothing is evaluated: keys, `reason`, `nullable` and `required` must be
 * literals, and a `value` is any type, of which only the presence is recorded. What is declared and well formed is
 * returned even when other members are not, so one mistake does not hide the rest.
 */
export function readOverrides(
  fileName: string,
  sourceText: string
): { declared: DeclaredOverrides; findings: OverrideFinding[] } {
  const declared: DeclaredOverrides = { columns: [] }
  const findings: OverrideFinding[] = []
  const invalid = (message: string, at: number): void => {
    findings.push({ severity: 'error', code: DiagnosticCode.OverridesInvalid, message, at })
  }
  const duplicate = (what: string, at: number): void => {
    findings.push({
      severity: 'error',
      code: DiagnosticCode.OverridesConflict,
      message: `${what} is declared twice`,
      at,
    })
  }

  const parsed = parseSync(fileName, sourceText, { preserveParens: false })
  if (parsed.errors.length > 0) {
    const first = parsed.errors[0]!
    invalid(`syntax error: ${first.message}`, first.labels[0]?.start ?? 0)
    return { declared, findings }
  }
  const program = parsed.program as unknown as Node

  /** The members of an object type literal, each as `[name, member]`; anything else is reported, not read. */
  const membersOf = (type: Node | undefined, what: string, at: number): [string, Node][] => {
    if (type?.type !== 'TSTypeLiteral') {
      invalid(`${what} must be an object type literal`, type?.start ?? at)
      return []
    }
    const members: [string, Node][] = []
    for (const member of type.members as Node[]) {
      if (member.type !== 'TSPropertySignature') {
        invalid(`${what} can only hold properties`, member.start)
        continue
      }
      if (member.computed || member.key.type === 'TemplateLiteral') {
        invalid('a property name must be written out, not computed', member.start)
        continue
      }
      if (member.optional) {
        invalid(`'${nameOf(member)}' must not be optional: leave it out instead`, member.start)
        continue
      }
      if (!member.typeAnnotation) {
        invalid(`'${nameOf(member)}' needs a type`, member.start)
        continue
      }
      members.push([nameOf(member), member])
    }
    return members
  }
  const nameOf = (member: Node): string =>
    String(member.key.type === 'Identifier' ? member.key.name : member.key.value)
  const typeOf = (member: Node): Node => member.typeAnnotation.typeAnnotation

  /** The value of a `true` / `false` literal type. */
  const booleanOf = (member: Node): boolean | undefined => {
    const type = typeOf(member)
    const literal = type.type === 'TSLiteralType' ? (type.literal as Node) : undefined
    if (literal?.type === 'Literal' && typeof literal.value === 'boolean') return literal.value
    invalid(`'${nameOf(member)}' must be the literal type true or false`, member.start)
    return undefined
  }
  /** The text of a string literal type (a template without substitutions is one too). */
  const stringOf = (member: Node): string | undefined => {
    const type = typeOf(member)
    const literal = type.type === 'TSLiteralType' ? (type.literal as Node) : undefined
    if (literal?.type === 'Literal' && typeof literal.value === 'string') return literal.value
    if (literal?.type === 'TemplateLiteral' && literal.expressions.length === 0) {
      return literal.quasis[0].value.cooked as string
    }
    invalid(`'${nameOf(member)}' must be a string literal`, member.start)
    return undefined
  }

  const readDimension = (dimension: Dimension, member: Node): DeclaredDimension => {
    const out: DeclaredDimension = { dimension, at: member.start }
    const seen = new Set<string>()
    for (const [name, field] of membersOf(typeOf(member), `'${dimension}'`, member.start)) {
      if (!FIELDS[dimension].includes(name)) {
        invalid(
          `'${name}' is not a field of '${dimension}' (${FIELDS[dimension].join(', ')})`,
          field.start
        )
        continue
      }
      if (seen.has(name)) duplicate(`'${dimension}.${name}'`, field.start)
      seen.add(name)
      if (name === 'value') out.value = field.start
      else {
        const value = booleanOf(field)
        if (value === undefined) continue
        if (name === 'nullable') out.nullable = { value, at: field.start }
        else out.required = { value, at: field.start }
      }
    }
    return out
  }

  const readColumn = (key: string, member: Node): DeclaredColumn => {
    const out: DeclaredColumn = { key, at: member.start, dimensions: [] }
    const seen = new Set<string>()
    for (const [name, entry] of membersOf(typeOf(member), `'${key}'`, member.start)) {
      if (seen.has(name)) duplicate(`'${key}' ${name}`, entry.start)
      seen.add(name)
      if (name === 'reason') {
        const value = stringOf(entry)
        if (value !== undefined) out.reason = { value, at: entry.start }
      } else if ((DIMENSIONS as readonly string[]).includes(name)) {
        out.dimensions.push(readDimension(name as Dimension, entry))
      } else {
        invalid(
          `'${name}' is not a declaration of a column (read, insert, update, reason)`,
          entry.start
        )
      }
    }
    return out
  }

  const alias = (program.body as Node[])
    .map((statement) =>
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : null
    )
    .find(
      (declaration): declaration is Node =>
        declaration?.type === 'TSTypeAliasDeclaration' && declaration.id.name === 'Overrides'
    )
  if (!alias) {
    invalid(
      "the file must export a type named 'Overrides': export type Overrides = { columns: { ... } }",
      0
    )
    return { declared, findings }
  }

  const keys = new Set<string>()
  let hasColumns = false
  for (const [name, member] of membersOf(alias.typeAnnotation, "'Overrides'", alias.start)) {
    if (UNSUPPORTED.includes(name)) {
      findings.push({
        severity: 'error',
        code: DiagnosticCode.OverridesUnsupported,
        message: `declaring '${name}' is not supported yet`,
        at: member.start,
      })
    } else if (name !== 'columns') {
      invalid(`'${name}' is not a declaration of Overrides (columns)`, member.start)
    } else {
      hasColumns = true
      for (const [key, column] of membersOf(typeOf(member), "'columns'", member.start)) {
        if (keys.has(key)) duplicate(`'${key}'`, column.start)
        keys.add(key)
        declared.columns.push(readColumn(key, column))
      }
    }
  }
  if (!hasColumns) invalid("'Overrides' must declare 'columns'", alias.start)
  return { declared, findings }
}
