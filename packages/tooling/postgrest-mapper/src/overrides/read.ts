import { parseSync } from 'oxc-parser'
import type { Node } from '../ast'
import { DiagnosticCode } from '../content-mapper/options'
import type { Dimension } from '../printer/overrides'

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
  /** `value` as it is written, to tell one that only restates the database's type */
  valueText?: string
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  nullable?: { value: boolean; at: number }
  required?: { value: boolean; at: number }
}

export interface DeclaredColumn {
  /** `schema.relation.column`, as written */
  key: string
  at: number
  reason?: { value: string; at: number }
  /** The reader reported the `reason`: that there is none is not reported again */
  reasonRejected?: true
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  dimensions: DeclaredDimension[]
}

/** A string literal of the file, with where it is. */
export interface DeclaredString {
  value: string
  at: number
}

/** An `!inner` descendant an embed declaration vouches for: the foreign key it is reached by, and the relation. */
export interface DeclaredRequirement {
  at: number
  via?: DeclaredString
  target?: DeclaredString
  requires: DeclaredRequirement[]
}

/** One declaration that a to-one embed is present: the relationship it names, and what it says of it. */
export interface DeclaredEmbed {
  at: number
  origin?: DeclaredString
  via?: DeclaredString
  target?: DeclaredString
  /** `nullable: false`, the one thing an embed declaration says */
  nullable?: { at: number }
  reason?: DeclaredString
  /** The reader reported the `reason`: that there is none is not reported again */
  reasonRejected?: true
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  requires: DeclaredRequirement[]
  queries: DeclaredString[]
}

/** A column of a declared result, or an argument: where its `value` is, and whether it says `nullable: false`. */
export interface DeclaredMember {
  name: string
  at: number
  value?: number
  valueText?: string
  nullable?: { value: boolean; at: number }
  /** The reader rejected a field of it, which is reported: that it then declares nothing is not */
  rejected?: true
}

/** What a function declaration says of the result: the whole of it, or the columns of its rows. */
export interface DeclaredReturns {
  at: number
  value?: number
  valueText?: string
  nullable?: { value: boolean; at: number }
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  fields: DeclaredMember[]
  /** Where `fields` is, when the declaration has it */
  fieldsAt?: number
}

/** What a function declaration says of the arguments: the type of some, and which key sets a call may carry. */
export interface DeclaredArgs {
  at: number
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  fields: DeclaredMember[]
  /** `variants`: each tuple lists the keys a call carries of the ones the tuples name */
  variants?: {
    at: number
    /** `rejected`: the reader reported an element of the list or of a set: the sets read are not all that was meant */
    rejected?: true
    /** `rejected`: the reader reported it, and what it holds of its keys is not the key set that was meant */
    sets: { at: number; keys: DeclaredString[]; rejected?: true }[]
  }
}

/** One declaration about an overload of a function, by the signature as written. */
export interface DeclaredFunction {
  /** `schema.name(argument types)`, as written */
  key: string
  at: number
  reason?: { value: string; at: number }
  /** The reader reported the `reason`: that there is none is not reported again */
  reasonRejected?: true
  /** The reader reported a member of it: that it then declares nothing is not reported again */
  rejected?: true
  returns?: DeclaredReturns
  args?: DeclaredArgs
}

export interface DeclaredOverrides {
  columns: DeclaredColumn[]
  embeds: DeclaredEmbed[]
  functions: DeclaredFunction[]
}

/**
 * Whether a declared `value`, as written, is the type the database already gives the place: it spells the same, so it
 * changes nothing. A type that merely means the same (`Array<string>` for `string[]`) is not told.
 */
export function restates(written: string | undefined, derived: string): boolean {
  const spell = (type: string): string => type.replaceAll(/\s+/g, '')
  return written !== undefined && spell(written) === spell(derived)
}

const DIMENSIONS: readonly Dimension[] = ['read', 'insert', 'update']
const FIELDS: Readonly<Record<Dimension, readonly string[]>> = {
  read: ['value', 'nullable'],
  insert: ['value', 'nullable', 'required'],
  update: ['value', 'nullable', 'required'],
}
const EMBED_FIELDS = ['origin', 'via', 'target', 'nullable', 'requires', 'queries', 'reason']

/**
 * Reads `export type Overrides = { columns: { 'schema.relation.column': { read?, insert?, update?, reason } }, embeds: [
 * { origin, via, target, nullable: false, reason } ], functions: { 'schema.name(types)': { args?, returns?, reason } } }`
 * from the text of the overrides file, syntactically. Nothing is evaluated: keys, `reason`, `nullable`, `required` and
 * the names of `variants` must be literals, and a `value` is any type, of which only the presence is recorded. What is
 * declared and well formed is returned even when other members are not, so one mistake does not hide the rest.
 */
export function readOverrides(
  fileName: string,
  sourceText: string
): { declared: DeclaredOverrides; findings: OverrideFinding[] } {
  const declared: DeclaredOverrides = { columns: [], embeds: [], functions: [] }
  const findings: OverrideFinding[] = []
  /** Findings so far: a declaration the count grew over has a member that was reported */
  let problems = 0
  const invalid = (message: string, at: number): void => {
    problems++
    findings.push({ severity: 'error', code: DiagnosticCode.OverridesInvalid, message, at })
  }
  const duplicate = (what: string, at: number): void => {
    problems++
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

  /**
   * The members of an object type literal, each as `[name, member]`; anything else is reported, not read. A named
   * member that is reported (optional, without a type) is added to `refused`: it is there, so it is not also missing.
   */
  const membersOf = (
    type: Node | undefined,
    what: string,
    at: number,
    refused?: Set<string>
  ): [string, Node][] => {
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
        refused?.add(nameOf(member))
        continue
      }
      if (!member.typeAnnotation) {
        invalid(`'${nameOf(member)}' needs a type`, member.start)
        refused?.add(nameOf(member))
        continue
      }
      members.push([nameOf(member), member])
    }
    return members
  }
  const nameOf = (member: Node): string =>
    String(member.key.type === 'Identifier' ? member.key.name : member.key.value)
  const typeOf = (member: Node): Node => member.typeAnnotation.typeAnnotation
  const textOf = (member: Node): string => {
    const type = typeOf(member)
    return sourceText.slice(type.start, type.end)
  }

  /** The value of a `true` / `false` literal type. */
  const booleanOf = (member: Node): boolean | undefined => {
    const type = typeOf(member)
    const literal = type.type === 'TSLiteralType' ? (type.literal as Node) : undefined
    if (literal?.type === 'Literal' && typeof literal.value === 'boolean') return literal.value
    invalid(`'${nameOf(member)}' must be the literal type true or false`, member.start)
    return undefined
  }
  /** The text of a string literal type (a template without substitutions is one too). */
  const stringLiteral = (type: Node): string | undefined => {
    const literal = type.type === 'TSLiteralType' ? (type.literal as Node) : undefined
    if (literal?.type === 'Literal' && typeof literal.value === 'string') return literal.value
    if (literal?.type === 'TemplateLiteral' && literal.expressions.length === 0) {
      return literal.quasis[0].value.cooked as string
    }
    return undefined
  }
  const stringOf = (member: Node): string | undefined => {
    const value = stringLiteral(typeOf(member))
    if (value === undefined) invalid(`'${nameOf(member)}' must be a string literal`, member.start)
    return value
  }
  /**
   * Whether a `nullable` member is the literal `false`, the one thing a declaration of a presence says: `message` is
   * what a `true` is told.
   */
  const neverNull = (member: Node, message: string): boolean => {
    const value = booleanOf(member)
    if (value === true) invalid(message, member.start)
    return value === false
  }
  /** The elements of a tuple type, each as its type; an optional, rest or named element is reported, not read. */
  const elementsOf = (type: Node, what: string): Node[] => {
    if (type.type !== 'TSTupleType') {
      invalid(`${what} must be a tuple type`, type.start)
      return []
    }
    return (type.elementTypes as Node[]).filter((element) => {
      const plain = !['TSOptionalType', 'TSRestType', 'TSNamedTupleMember'].includes(element.type)
      if (!plain) invalid(`${what} can only hold plain elements`, element.start)
      return plain
    })
  }

  const readDimension = (dimension: Dimension, member: Node): DeclaredDimension => {
    const out: DeclaredDimension = { dimension, at: member.start }
    const seen = new Set<string>()
    const before = problems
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
      if (name === 'value') {
        out.value = field.start
        out.valueText = textOf(field)
      } else {
        const value = booleanOf(field)
        if (value === undefined) continue
        if (name === 'nullable') out.nullable = { value, at: field.start }
        else out.required = { value, at: field.start }
      }
    }
    if (problems > before) out.rejected = true
    return out
  }

  const readColumn = (key: string, member: Node): DeclaredColumn => {
    const out: DeclaredColumn = { key, at: member.start, dimensions: [] }
    const seen = new Set<string>()
    const before = problems
    const refused = new Set<string>()
    for (const [name, entry] of membersOf(typeOf(member), `'${key}'`, member.start, refused)) {
      if (seen.has(name)) duplicate(`'${key}' ${name}`, entry.start)
      seen.add(name)
      if (name === 'reason') {
        const value = stringOf(entry)
        if (value !== undefined) out.reason = { value, at: entry.start }
        else out.reasonRejected = true
      } else if ((DIMENSIONS as readonly string[]).includes(name)) {
        out.dimensions.push(readDimension(name as Dimension, entry))
      } else {
        invalid(
          `'${name}' is not a declaration of a column (read, insert, update, reason)`,
          entry.start
        )
      }
    }
    if (refused.has('reason')) out.reasonRejected = true
    if (problems > before) out.rejected = true
    return out
  }

  const readRequirements = (type: Node, what: string): DeclaredRequirement[] =>
    elementsOf(type, what).map((element) => {
      const out: DeclaredRequirement = { at: element.start, requires: [] }
      const seen = new Set<string>()
      const refused = new Set<string>()
      for (const [name, entry] of membersOf(element, what, element.start, refused)) {
        if (seen.has(name)) duplicate(`'${name}' of ${what}`, entry.start)
        seen.add(name)
        if (name === 'via' || name === 'target') {
          const value = stringOf(entry)
          if (value !== undefined) out[name] = { value, at: entry.start }
        } else if (name === 'requires') {
          out.requires = readRequirements(typeOf(entry), `'requires'`)
        } else {
          invalid(`'${name}' is not a field of ${what} (via, target, requires)`, entry.start)
        }
      }
      // a member that is there and malformed was reported where it was read: it is not also missing, and an element
      // that is not an object was reported whole by `membersOf`
      const lacks = (name: string): boolean => !seen.has(name) && !refused.has(name)
      if (element.type === 'TSTypeLiteral' && (lacks('via') || lacks('target'))) {
        invalid(`${what} needs a 'via' and a 'target'`, element.start)
      }
      return out
    })

  const readEmbed = (element: Node): DeclaredEmbed => {
    const out: DeclaredEmbed = { at: element.start, requires: [], queries: [] }
    const seen = new Set<string>()
    const before = problems
    const refused = new Set<string>()
    for (const [name, entry] of membersOf(
      element,
      'an embed declaration',
      element.start,
      refused
    )) {
      if (seen.has(name)) duplicate(`'${name}' of an embed declaration`, entry.start)
      seen.add(name)
      if (name === 'origin' || name === 'via' || name === 'target' || name === 'reason') {
        const value = stringOf(entry)
        if (value !== undefined) out[name] = { value, at: entry.start }
        else if (name === 'reason') out.reasonRejected = true
      } else if (name === 'nullable') {
        if (
          neverNull(
            entry,
            "'nullable' must be false: an embed declaration says the embed is present, the planner already says when it is not"
          )
        ) {
          out.nullable = { at: entry.start }
        }
      } else if (name === 'requires') {
        out.requires = readRequirements(typeOf(entry), `'requires'`)
      } else if (name === 'queries') {
        const queries = typeOf(entry)
        const listed =
          queries.type === 'TSTypeOperator' && queries.operator === 'readonly'
            ? (queries.typeAnnotation as Node)
            : queries
        // no select at all is no restriction, not a declaration that applies to nothing: say which was meant
        if (listed.type === 'TSTupleType' && (listed.elementTypes as Node[]).length === 0) {
          invalid(
            "'queries' is empty: leave it out to declare for every select, or name one",
            entry.start
          )
          continue
        }
        for (const query of elementsOf(queries, `'queries'`)) {
          const value = stringLiteral(query)
          if (value === undefined) invalid("'queries' can only hold string literals", query.start)
          else out.queries.push({ value, at: query.start })
        }
      } else {
        invalid(
          `'${name}' is not a field of an embed declaration (${EMBED_FIELDS.join(', ')})`,
          entry.start
        )
      }
    }
    // a member that is there and malformed was reported where it was read: it is not also missing, and a declaration
    // that is not an object was reported whole by `membersOf`
    const lacks = (name: string): boolean => !seen.has(name) && !refused.has(name)
    if (element.type === 'TSTypeLiteral' && (lacks('origin') || lacks('via') || lacks('target'))) {
      invalid("an embed declaration needs an 'origin', a 'via' and a 'target'", element.start)
    }
    if (refused.has('reason')) out.reasonRejected = true
    if (problems > before) out.rejected = true
    return out
  }

  /** A column of a declared result, or an argument: `{ value?, nullable?: false }` as far as `allowed` goes. */
  const readMember = (
    name: string,
    member: Node,
    what: string,
    allowed: readonly string[]
  ): DeclaredMember => {
    const out: DeclaredMember = { name, at: member.start }
    const seen = new Set<string>()
    const before = problems
    for (const [field, entry] of membersOf(typeOf(member), `'${name}'`, member.start)) {
      if (!allowed.includes(field)) {
        invalid(`'${field}' is not a field of ${what} (${allowed.join(', ')})`, entry.start)
        continue
      }
      if (seen.has(field)) duplicate(`'${field}' of '${name}'`, entry.start)
      seen.add(field)
      if (field === 'value') {
        out.value = entry.start
        out.valueText = textOf(entry)
      } else {
        const value = booleanOf(entry)
        if (value !== undefined) out.nullable = { value, at: entry.start }
      }
    }
    if (problems > before) out.rejected = true
    return out
  }

  const readMembers = (member: Node, of: string, allowed: readonly string[]): DeclaredMember[] => {
    const seen = new Set<string>()
    return membersOf(typeOf(member), `'fields'`, member.start).map(([name, entry]) => {
      if (seen.has(name)) duplicate(`'${name}' of 'fields'`, entry.start)
      seen.add(name)
      return readMember(name, entry, of, allowed)
    })
  }

  const readReturns = (member: Node): DeclaredReturns => {
    const out: DeclaredReturns = { at: member.start, fields: [] }
    const seen = new Set<string>()
    const before = problems
    for (const [name, entry] of membersOf(typeOf(member), "'returns'", member.start)) {
      if (seen.has(name)) duplicate(`'returns' ${name}`, entry.start)
      seen.add(name)
      if (name === 'value') {
        out.value = entry.start
        out.valueText = textOf(entry)
      } else if (name === 'nullable') {
        const value = booleanOf(entry)
        if (value !== undefined) out.nullable = { value, at: entry.start }
      } else if (name === 'fields') {
        out.fieldsAt = entry.start
        out.fields = readMembers(entry, 'an output column', ['value', 'nullable'])
      } else {
        invalid(`'${name}' is not a field of 'returns' (value, nullable, fields)`, entry.start)
      }
    }
    if (problems > before) out.rejected = true
    return out
  }

  const readArgs = (member: Node): DeclaredArgs => {
    const out: DeclaredArgs = { at: member.start, fields: [] }
    const seen = new Set<string>()
    const before = problems
    for (const [name, entry] of membersOf(typeOf(member), "'args'", member.start)) {
      if (seen.has(name)) duplicate(`'args' ${name}`, entry.start)
      seen.add(name)
      if (name === 'fields') {
        out.fields = readMembers(entry, 'an argument', ['value'])
      } else if (name === 'variants') {
        const listing = problems
        const sets = elementsOf(typeOf(entry), "'variants'").map((set) => {
          const first = problems
          const keys = elementsOf(set, 'a variant').flatMap((key) => {
            const value = stringLiteral(key)
            if (value === undefined) invalid('a variant can only hold string literals', key.start)
            return value === undefined ? [] : [{ value, at: key.start }]
          })
          return { at: set.start, keys, ...(problems > first ? { rejected: true as const } : {}) }
        })
        out.variants = {
          at: entry.start,
          sets,
          ...(problems > listing ? { rejected: true as const } : {}),
        }
      } else {
        invalid(`'${name}' is not a field of 'args' (fields, variants)`, entry.start)
      }
    }
    if (problems > before) out.rejected = true
    return out
  }

  const readFunction = (key: string, member: Node): DeclaredFunction => {
    const out: DeclaredFunction = { key, at: member.start }
    const seen = new Set<string>()
    const before = problems
    const refused = new Set<string>()
    for (const [name, entry] of membersOf(typeOf(member), `'${key}'`, member.start, refused)) {
      if (seen.has(name)) duplicate(`'${key}' ${name}`, entry.start)
      seen.add(name)
      if (name === 'reason') {
        const value = stringOf(entry)
        if (value !== undefined) out.reason = { value, at: entry.start }
        else out.reasonRejected = true
      } else if (name === 'returns') out.returns = readReturns(entry)
      else if (name === 'args') out.args = readArgs(entry)
      else {
        invalid(`'${name}' is not a declaration of a function (args, returns, reason)`, entry.start)
      }
    }
    if (refused.has('reason')) out.reasonRejected = true
    if (problems > before) out.rejected = true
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
      "the file must export a type named 'Overrides': export type Overrides = { columns: { ... }, embeds: [ ... ], functions: { ... } }",
      0
    )
    return { declared, findings }
  }

  const keys = new Set<string>()
  const relationships = new Set<string>()
  const functions = new Set<string>()
  const sections = new Set<string>()
  let declares = false
  for (const [name, member] of membersOf(alias.typeAnnotation, "'Overrides'", alias.start)) {
    if (sections.has(name)) {
      duplicate(`'${name}' of 'Overrides'`, member.start)
      continue // its members are not read: the section is one, once
    }
    if (name === 'columns' || name === 'embeds' || name === 'functions') sections.add(name)
    if (name === 'columns') {
      declares = true
      for (const [key, column] of membersOf(typeOf(member), "'columns'", member.start)) {
        if (keys.has(key)) duplicate(`'${key}'`, column.start)
        keys.add(key)
        declared.columns.push(readColumn(key, column))
      }
    } else if (name === 'embeds') {
      declares = true
      for (const element of elementsOf(typeOf(member), "'embeds'")) {
        const embed = readEmbed(element)
        if (!embed.origin || !embed.via || !embed.target) continue
        const id = JSON.stringify([embed.origin.value, embed.via.value, embed.target.value])
        if (relationships.has(id)) {
          duplicate(`the embed '${embed.origin.value}' via '${embed.via.value}'`, element.start)
        }
        relationships.add(id)
        declared.embeds.push(embed)
      }
    } else if (name === 'functions') {
      declares = true
      for (const [key, fn] of membersOf(typeOf(member), "'functions'", member.start)) {
        if (functions.has(key)) duplicate(`'${key}'`, fn.start)
        functions.add(key)
        declared.functions.push(readFunction(key, fn))
      }
    } else {
      invalid(
        `'${name}' is not a declaration of Overrides (columns, embeds, functions)`,
        member.start
      )
    }
  }
  if (!declares) invalid("'Overrides' must declare 'columns', 'embeds' or 'functions'", alias.start)
  return { declared, findings }
}
