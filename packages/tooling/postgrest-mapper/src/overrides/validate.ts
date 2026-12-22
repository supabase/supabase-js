import { DiagnosticCode } from '../content-mapper/options'
import { declaredColumnKey, joinKey, relationKey, splitKey, type ColumnRef } from '../keys'
import {
  derivedColumnType,
  readFact,
  writableOf,
  writeFacts,
  type PrintedRelation,
} from '../printer/column-facts'
import type { ColumnClaim, Dimension } from '../printer/overrides'
import { classifyType, isJsonType, type TypeContext } from '../printer/pg-types'
import { validateEmbeds, type EmbedFacts, type ValidEmbedClaim } from './embeds'
import { validateFunctions, type FunctionFacts, type ValidFunctionClaim } from './functions'
import {
  restates,
  type DeclaredColumn,
  type DeclaredDimension,
  type DeclaredOverrides,
  type OverrideFinding,
} from './read'

/** What a declared `value` is asserted against in the check file. */
export interface ClaimCheck {
  /** The type the database gives the column */
  base: string
  /** The column holds a JSON document: the declared value must be one, whatever its own shape is */
  json: boolean
}

export type DeclaredField = 'value' | 'nullable' | 'required'

/** A declaration that passed validation (the fields that did not are left out and reported). */
export interface ValidClaim {
  claim: ColumnClaim
  reason: string
  /** The fields of the declaration that were kept, in a fixed order */
  declares: DeclaredField[]
  /** No kept field changes what the database already says */
  redundant: boolean
  check?: ClaimCheck
}

/** What the database says, as far as a declaration is checked against it. */
export interface OverrideFacts extends EmbedFacts, FunctionFacts {}

interface Target {
  p: PrintedRelation
  column: string
}

/** Every column of a printed relation by the spelling a declaration key uses (`declaredColumnKey`). */
function indexColumns(printed: ReadonlyMap<string, PrintedRelation>): Map<string, Target> {
  const index = new Map<string, Target>()
  for (const p of printed.values()) {
    const names = new Set([
      ...p.relation.columns.map((c) => c.name),
      ...p.fields.map((f) => f.name),
    ])
    for (const column of names) {
      index.set(
        declaredColumnKey({ schema: p.relation.schema, relation: p.relation.name, column }),
        { p, column }
      )
    }
  }
  return index
}

/**
 * Checks every declaration against the database, and keeps the ones that hold. A declaration is a claim of what the
 * database cannot prove: it may never weaken what it proves (a column that cannot be null stays so, an insert
 * requirement stays, a database enum read keeps every label), and it is reported when it says nothing new.
 */
export function validateOverrides(
  declared: DeclaredOverrides,
  facts: OverrideFacts
): {
  claims: ValidClaim[]
  embeds: ValidEmbedClaim[]
  functions: ValidFunctionClaim[]
  findings: OverrideFinding[]
} {
  const claims: ValidClaim[] = []
  const findings: OverrideFinding[] = []
  const index = indexColumns(facts.printed)
  const seen = new Set<string>()
  const report = (
    code: number,
    message: string,
    at: number,
    severity: OverrideFinding['severity'] = 'error'
  ): void => {
    findings.push({ severity, code, message, at })
  }

  for (const column of declared.columns) {
    if (seen.has(column.key)) continue // the reader reported the second one
    seen.add(column.key)
    const target = resolve(column, index, facts, report)
    if (!target) continue
    if (
      !column.reasonRejected &&
      (column.reason === undefined || column.reason.value.trim() === '')
    ) {
      report(
        DiagnosticCode.OverridesMissingReason,
        `'${column.key}' needs a reason: say why the database cannot prove what it declares`,
        column.reason?.at ?? column.at
      )
    }
    if (column.dimensions.length === 0 && !column.rejected) {
      report(
        DiagnosticCode.OverridesRedundant,
        `'${column.key}' declares nothing`,
        column.at,
        'warning'
      )
    }
    const dimensions = new Set<Dimension>()
    for (const declaration of column.dimensions) {
      if (dimensions.has(declaration.dimension)) continue // the reader reported the second one
      dimensions.add(declaration.dimension)
      const valid = validateDimension(column, declaration, target, facts, report)
      if (valid) claims.push({ ...valid, reason: column.reason?.value ?? '' })
    }
  }
  return {
    claims,
    embeds: validateEmbeds(declared.embeds, facts, report),
    functions: validateFunctions(declared.functions, facts, report),
    findings,
  }
}

/** The relation and column a key names, or a finding saying which part of it the database does not have. */
function resolve(
  column: DeclaredColumn,
  index: ReadonlyMap<string, Target>,
  facts: OverrideFacts,
  report: (code: number, message: string, at: number) => void
): Target | undefined {
  const unknown = (message: string): undefined => {
    report(DiagnosticCode.OverridesUnknownTarget, message, column.at)
    return undefined
  }
  const parts = splitKey(column.key)
  if (parts?.length !== 3 || parts.some((part) => part === '')) {
    return unknown(
      `'${column.key}' is not a column: expected 'schema.relation.column', where a dot or a backslash inside a name is escaped with a backslash`
    )
  }
  const hit = index.get(joinKey(...parts))
  if (hit) return hit
  const [schema, relation, name] = parts as [string, string, string]
  if (!facts.schemas.has(schema)) {
    return unknown(`'${column.key}': the API does not serve a schema named '${schema}'`)
  }
  if (!facts.printed.has(relationKey(schema, relation))) {
    return unknown(`'${column.key}': '${schema}' has no table or view '${relation}' the API serves`)
  }
  return unknown(`'${column.key}': '${schema}.${relation}' has no column '${name}'`)
}

/** The kept fields of one declared dimension as a claim, or nothing when none holds. */
function validateDimension(
  column: DeclaredColumn,
  declaration: DeclaredDimension,
  { p, column: name }: Target,
  facts: OverrideFacts,
  report: (
    code: number,
    message: string,
    at: number,
    severity?: OverrideFinding['severity']
  ) => void
): Omit<ValidClaim, 'reason'> | undefined {
  const { dimension } = declaration
  const where = `'${column.key}' (${dimension})`
  const own: ColumnRef = { schema: p.relation.schema, relation: p.relation.name, column: name }
  const claim: ColumnClaim = { ref: own, key: column.key, dimension, value: false }
  const declares: DeclaredField[] = []
  let effective = false
  let check: ClaimCheck | undefined

  // ---- what the database says about this dimension of the column
  let pgType: string | null
  let base: ColumnRef
  let nullable: boolean
  let queryNull: string | undefined
  let required = false
  if (dimension === 'read') {
    const field = p.fields.find((f) => f.name === name)
    const fact = field && readFact(p, field)
    if (!fact) {
      report(
        DiagnosticCode.OverridesUnknownTarget,
        `${where}: the API does not return '${name}' of '${p.relation.schema}.${p.relation.name}'`,
        declaration.at
      )
      return undefined
    }
    ;({ pgType, base, nullable, queryNull } = fact)
  } else {
    const relation = `'${p.relation.schema}.${p.relation.name}'`
    if (!writableOf(p)[dimension]) {
      report(
        DiagnosticCode.OverridesNotWritable,
        `${where}: ${relation} does not take ${dimension === 'insert' ? 'inserts' : 'updates'}`,
        declaration.at
      )
      return undefined
    }
    const fact = writeFacts(p, dimension).find((f) => f.name === name)
    if (!fact) {
      const catalog = p.relation.columns.find((c) => c.name === name)
      report(
        catalog ? DiagnosticCode.OverridesNotWritable : DiagnosticCode.OverridesUnknownTarget,
        catalog
          ? `${where}: '${name}' is ${
              catalog.generated !== null
                ? 'a generated column'
                : catalog.identity === 'always'
                  ? 'an identity ALWAYS column'
                  : `a column of a view that is not a plain reference to a column of an updatable table, and no INSTEAD OF trigger takes the ${dimension}`
            }: the database does not let a statement write it`
          : `${where}: ${relation} has no column '${name}'`,
        declaration.at
      )
      return undefined
    }
    ;({ pgType, base, nullable, required } = fact)
  }

  // ---- value
  if (declaration.value !== undefined) {
    if (
      dimension === 'read' &&
      pgType !== null &&
      classifyType(pgType, facts.types).kind === 'enum'
    ) {
      report(
        DiagnosticCode.OverridesNarrowsEnum,
        `${where}: '${name}' is a database enum, which a read returns with every label: its value cannot be declared`,
        declaration.value
      )
    } else {
      claim.value = true
      declares.push('value')
      if (
        restates(
          declaration.valueText,
          derivedColumnType(base, pgType, facts.types, facts.jsonSchemas)
        )
      ) {
        report(
          DiagnosticCode.OverridesRedundant,
          `${where}: value: ${declaration.valueText} says what the database already says`,
          declaration.value,
          'warning'
        )
      } else effective = true
      check = {
        base: derivedColumnType(base, pgType, facts.types, facts.jsonSchemas),
        json: pgType !== null && isJsonType(pgType, facts.types),
      }
    }
  }

  // ---- nullable
  const declaredNullable = declaration.nullable
  if (declaredNullable) {
    const same = declaredNullable.value === nullable
    if (declaredNullable.value && !nullable) {
      report(
        DiagnosticCode.OverridesConflict,
        dimension === 'read'
          ? `${where}: nullable: true contradicts the database, which proves '${name}' is never null`
          : `${where}: nullable: true contradicts the database: '${name}' is NOT NULL`,
        declaredNullable.at
      )
    } else if (!declaredNullable.value && queryNull !== undefined) {
      report(
        DiagnosticCode.OverridesConflict,
        `${where}: nullable: false contradicts the view's query, which makes '${name}' NULL whatever the data holds (${queryNull})`,
        declaredNullable.at
      )
    } else {
      claim.nullable = declaredNullable.value
      declares.push('nullable')
      if (same) {
        report(
          DiagnosticCode.OverridesRedundant,
          `${where}: nullable: ${declaredNullable.value} says what the database already says`,
          declaredNullable.at,
          'warning'
        )
      } else effective = true
    }
  }

  // ---- required
  const declaredRequired = declaration.required
  if (declaredRequired) {
    if (!declaredRequired.value && required) {
      report(
        DiagnosticCode.OverridesRemovesRequirement,
        `${where}: the database requires '${name}' in an insert (NOT NULL, no default): required: false cannot remove that`,
        declaredRequired.at
      )
    } else {
      claim.required = declaredRequired.value
      declares.push('required')
      if (declaredRequired.value === required) {
        report(
          DiagnosticCode.OverridesRedundant,
          `${where}: required: ${required} says what the database already says`,
          declaredRequired.at,
          'warning'
        )
      } else effective = true
    }
  }

  if (declares.length === 0) {
    if (
      !declaration.rejected &&
      !declaration.value &&
      !declaration.nullable &&
      !declaration.required
    ) {
      report(
        DiagnosticCode.OverridesRedundant,
        `${where} declares nothing`,
        declaration.at,
        'warning'
      )
    }
    return undefined
  }
  return { claim, declares, redundant: !effective, ...(check ? { check } : {}) }
}
