import { DiagnosticCode } from '../content-mapper/options'
import { relationKey } from '../keys'
import { derivedColumnType } from '../printer/column-facts'
import type { FieldClaim, FunctionClaim, FunctionDimension } from '../printer/overrides'
import {
  attributesOf,
  sameType,
  classifyType,
  isJsonType,
  tsTypeOf,
  type CompositeAttribute,
  type TypeContext,
} from '../printer/pg-types'
import {
  requiresNullDefaults,
  resultRowType,
  type RoutineDescriptor,
  type RoutineDescriptors,
} from '../printer/routines'
import { signatureName } from '../schema/routines'
import type { Supplementary } from '../schema'
import type { TracedColumn, TracedFunction } from '../tracer'
import {
  restates,
  type DeclaredArgs,
  type DeclaredFunction,
  type DeclaredMember,
  type DeclaredReturns,
  type OverrideFinding,
} from './read'

/** What the database says, as far as a function declaration is checked against it. */
export interface FunctionFacts {
  routines: RoutineDescriptors
  types: TypeContext
  composites: Supplementary['composites']
  /** The JSON Schema type of a stored column by `columnKey`, which the printer gives it wherever the column is read unchanged */
  jsonSchemas: ReadonlyMap<string, string>
  /** What the tracer proved of the rows of each `LANGUAGE sql` function, by `relationKey(schema, name)` */
  traced: ReadonlyMap<string, readonly TracedFunction[]>
}

/** A declared `value`, asserted in the check file against what the database gives that place. */
export interface FunctionCheck {
  /** `public.f(bigint) (returns)`: how the assertion names the declaration */
  name: string
  /** Where the value is in the declaration: `['returns', 'fields', 'author', 'value']` */
  path: string[]
  /** What the database gives it */
  base: string
  /** A JSON document is declared: whatever its own shape is, it must be one */
  json: boolean
  /** A value that is read (a result) or one that is sent (an argument) */
  read: boolean
}

/** A function declaration that passed validation (the parts that did not are left out and reported). */
export interface ValidFunctionClaim {
  claim: FunctionClaim
  /** As written: the manifest says what the project declared in its own words */
  declared: DeclaredFunction
  reason: string
  /** What was kept of each dimension: `value`, `nullable`, `fields.<name>`, `variants` */
  declares: Record<FunctionDimension, string[]>
  /** The dimensions where a kept part says something new: the others only repeat what the database says */
  effective: ReadonlySet<FunctionDimension>
  checks: FunctionCheck[]
}

type Report = (
  code: number,
  message: string,
  at: number,
  severity?: OverrideFinding['severity']
) => void

const unique = (names: readonly string[]): string[] => [...new Set(names)]

/**
 * Checks every function declaration against the overloads PostgREST serves, and keeps what holds. A declaration says
 * what the generator cannot prove about a call: the type of its result, that the result is never NULL, which key sets
 * it takes. It may not remove a NULL the call can introduce itself: a function that returns one composite finds no row
 * and returns a row of nulls whatever its columns are declared.
 */
export function validateFunctions(
  declared: readonly DeclaredFunction[],
  facts: FunctionFacts,
  report: Report
): ValidFunctionClaim[] {
  const served = new Map<string, RoutineDescriptor>()
  const byName = new Map<string, RoutineDescriptor[]>()
  for (const overloads of facts.routines.values()) {
    for (const r of overloads) {
      // a call, or a computed field or relationship, which the API reads without a name for its argument
      if (!r.exposed && !r.computed) continue
      served.set(r.signature.id, r)
      const name = signatureName(r.signature.id)
      byName.set(name, [...(byName.get(name) ?? []), r])
    }
  }
  const argTypes: TypeContext = { ...facts.types, jsonType: 'JsonIn' }

  const valid: ValidFunctionClaim[] = []
  const seen = new Set<string>()
  for (const fn of declared) {
    if (seen.has(fn.key)) continue // the reader reported the second one
    seen.add(fn.key)
    const routine = served.get(fn.key)
    if (!routine) {
      const name = signatureName(fn.key)
      const offered = byName.get(name)
      report(
        DiagnosticCode.OverridesUnknownRoutine,
        offered
          ? `'${fn.key}' names no overload the API serves of '${name}': ${offered.map((r) => `'${r.signature.id}'`).join(', ')}`
          : `'${fn.key}': the API serves no function '${name}', written as 'schema.name(argument types)'`,
        fn.at
      )
      continue
    }
    if (!fn.reasonRejected && (fn.reason === undefined || fn.reason.value.trim() === '')) {
      report(
        DiagnosticCode.OverridesMissingReason,
        `'${fn.key}' needs a reason: say why the database cannot prove what it declares`,
        fn.reason?.at ?? fn.at
      )
    }
    const claim: FunctionClaim = { key: fn.key }
    const declares: Record<FunctionDimension, string[]> = { args: [], returns: [] }
    let told = 0
    const sink: Sink = {
      checks: [],
      declares,
      effective: new Set(),
      warn: (dimension, message, at) => {
        told++
        report(
          DiagnosticCode.OverridesRedundant,
          `'${fn.key}' (${dimension}): ${message}`,
          at,
          'warning'
        )
      },
      refuse: (code, message, at) => {
        told++
        report(code, `'${fn.key}': ${message}`, at)
      },
    }

    // a dimension that is declared and says nothing is told, unless something was already said of it
    const nothing = (dimension: FunctionDimension, at: number, before: number): void => {
      if (told === before && declares[dimension].length === 0) {
        sink.warn(dimension, 'declares nothing', at)
      }
    }
    if (fn.returns) {
      const before = told
      const returns = validateReturns(fn.returns, routine, facts, sink)
      if (returns) claim.returns = returns
      else if (!fn.returns.rejected) nothing('returns', fn.returns.at, before)
    }
    if (fn.args && !routine.exposed) {
      // `Args` is printed for the functions a call reaches: a computed field or relationship has none to declare
      sink.refuse(
        DiagnosticCode.OverridesUnknownMember,
        `'${routine.signature.id}' is served as a computed field or relationship, not as a call, so it has no arguments to declare`,
        fn.args.at
      )
    } else if (fn.args) {
      const before = told
      const args = validateArgs(fn.args, routine, argTypes, claim.returns?.nonNull === true, sink)
      if (args) claim.args = args
      else if (!fn.args.rejected) nothing('args', fn.args.at, before)
    }
    if (!fn.returns && !fn.args && !fn.rejected) {
      report(DiagnosticCode.OverridesRedundant, `'${fn.key}' declares nothing`, fn.at, 'warning')
    }
    if (!claim.returns && !claim.args) continue
    valid.push({
      claim,
      declared: fn,
      reason: fn.reason?.value ?? '',
      declares,
      effective: sink.effective,
      checks: sink.checks,
    })
  }
  return valid
}

interface Sink {
  warn: (dimension: FunctionDimension, message: string, at: number) => void
  refuse: (code: number, message: string, at: number) => void
  checks: FunctionCheck[]
  declares: Record<FunctionDimension, string[]>
  effective: Set<FunctionDimension>
}

/** `returns`: the value of the result, that it is never NULL, or the columns of its rows. */
function validateReturns(
  declared: DeclaredReturns,
  routine: RoutineDescriptor,
  facts: FunctionFacts,
  sink: Sink
): FunctionClaim['returns'] | undefined {
  const { refuse, checks, declares } = sink
  const { result } = routine
  const name = `${routine.signature.id} (returns)`
  if (result.kind === 'void') {
    refuse(
      DiagnosticCode.OverridesVoidResult,
      `'${routine.signature.id}' returns void: there is no result to declare`,
      declared.at
    )
    return undefined
  }

  if (result.kind === 'table' || result.kind === 'named-composite') {
    for (const [field, at] of [
      ['value', declared.value],
      ['nullable', declared.nullable?.at],
    ] as const) {
      if (at !== undefined) {
        refuse(
          DiagnosticCode.OverridesResultForm,
          `'${field}' declares the whole result, which is the rows of ${result.kind === 'table' ? 'a table' : `a ${result.type}`}: declare its columns under 'fields'`,
          at
        )
      }
    }
    const columns: readonly CompositeAttribute[] | undefined =
      result.kind === 'table'
        ? result.columns
        : attributesOf(result.type, facts.types, facts.composites)
    if (declared.fieldsAt !== undefined && columns === undefined) {
      refuse(
        DiagnosticCode.OverridesResultForm,
        `the columns of '${result.type}' are not known, so none can be declared`,
        declared.fieldsAt
      )
      return undefined
    }
    const fields = new Map<string, FieldClaim>()
    const seen = new Set<string>()
    for (const member of declared.fields) {
      if (seen.has(member.name)) continue // the reader reported the second one
      seen.add(member.name)
      const column = columns?.find((c) => c.name === member.name)
      if (!column) {
        refuse(
          DiagnosticCode.OverridesUnknownMember,
          `'${routine.signature.id}' has no output column '${member.name}' (${(columns ?? []).map((c) => `'${c.name}'`).join(', ')})`,
          member.at
        )
        continue
      }
      const field = validateField(member, column, routine, facts, sink)
      if (field) fields.set(member.name, field)
    }
    return fields.size > 0 ? { value: false, nonNull: false, fields } : undefined
  }

  let value = false
  let nonNull = false
  if (declared.fieldsAt !== undefined) {
    refuse(
      DiagnosticCode.OverridesResultForm,
      `'fields' declares the columns of rows, and '${routine.signature.id}' returns one ${result.kind === 'anonymous-record' ? 'record' : 'value'}: declare its 'value' or that it is never null`,
      declared.fieldsAt
    )
  }
  if (declared.value !== undefined && classifyType(result.type, facts.types).kind === 'enum') {
    refuse(
      DiagnosticCode.OverridesNarrowsEnum,
      `'returns.value': '${result.type}' is a database enum, which a call returns with every label: its value cannot be declared`,
      declared.value
    )
  } else if (declared.value !== undefined) {
    value = true
    declares.returns.push('value')
    const base = resultRowType(result, facts.types)
    if (restates(declared.valueText, base)) {
      sink.warn(
        'returns',
        `value: ${declared.valueText} says what the database already says`,
        declared.value
      )
    } else sink.effective.add('returns')
    checks.push({
      name,
      path: ['returns', 'value'],
      base,
      json: isJsonType(result.type, facts.types),
      read: true,
    })
  }
  if (declared.nullable?.value === true) {
    // never a claim: a call that can return NULL says so already, and a proof is not for the file to contradict
    if (!result.nullable) {
      refuse(
        DiagnosticCode.OverridesConflict,
        `nullable: true contradicts the generator, which proves a call never returns NULL${routine.proof?.nonNull ? ` (${routine.proof.basis})` : ''}`,
        declared.nullable.at
      )
    } else {
      sink.warn(
        'returns',
        'nullable: true acknowledges that a call can return NULL, which the generator already says',
        declared.nullable.at
      )
    }
  } else if (declared.nullable && routine.proof?.queryNull !== undefined) {
    // the NULL of a call that finds no row is the one a declaration removes, not the one the body makes
    refuse(
      DiagnosticCode.OverridesConflict,
      `nullable: false contradicts the function's query, which makes its result NULL whatever the data holds (${routine.proof.queryNull})`,
      declared.nullable.at
    )
  } else if (declared.nullable) {
    if (result.nullable) sink.effective.add('returns')
    else {
      sink.warn(
        'returns',
        `nullable: false says what the generator already proves${routine.proof?.nonNull ? ` (${routine.proof.basis})` : ''}: a call never returns NULL`,
        declared.nullable.at
      )
    }
    nonNull = true
    declares.returns.push('nullable')
  }
  return value || nonNull ? { value, nonNull, fields: new Map() } : undefined
}

/**
 * What the printer gives a column of the rows of a function before any declaration: the JSON Schema type of the stored
 * column the trace of the body found it is unchanged, else the type of its Postgres type.
 */
function fieldBase(
  column: CompositeAttribute,
  routine: RoutineDescriptor,
  { types, jsonSchemas, traced }: FunctionFacts
): string {
  const origin = tracedOf(routine, traced)?.get(column.name)?.source
  return origin !== undefined && isJsonType(column.type, types)
    ? derivedColumnType(origin, column.type, types, jsonSchemas)
    : tsTypeOf(column.type, types)
}

/** The verdicts of the trace of the overload's body per output column, found as the printer finds them: by argument names, then types. */
function tracedOf(
  routine: RoutineDescriptor,
  traced: FunctionFacts['traced']
): ReadonlyMap<string, TracedColumn> | undefined {
  const { schema, name } = routine.signature
  const found = (traced.get(relationKey(schema, name)) ?? []).filter(
    (f) =>
      f.argNames.length === routine.args.length &&
      f.argNames.every((n, i) => n === routine.args[i]!.name) &&
      f.argTypes.every((t, i) => sameType(t, routine.args[i]!.type))
  )
  return found.length === 1 ? new Map(found[0]!.columns) : undefined
}

/** One column of the rows: its value, and that it is never NULL, which holds only for a set of rows. */
function validateField(
  member: DeclaredMember,
  column: CompositeAttribute,
  routine: RoutineDescriptor,
  facts: FunctionFacts,
  { warn, refuse, checks, declares, effective }: Sink
): FieldClaim | undefined {
  const { types } = facts
  const field: FieldClaim = { value: false, nonNull: false }
  if (member.value !== undefined && classifyType(column.type, types).kind === 'enum') {
    refuse(
      DiagnosticCode.OverridesNarrowsEnum,
      `'returns.fields.${member.name}': '${member.name}' is a database enum, which a read returns with every label: its value cannot be declared`,
      member.value
    )
  } else if (member.value !== undefined) {
    field.value = true
    declares.returns.push(`fields.${member.name}.value`)
    const base = fieldBase(column, routine, facts)
    if (restates(member.valueText, base)) {
      warn(
        'returns',
        `value: ${member.valueText} for '${member.name}' says what the database already says`,
        member.value
      )
    } else effective.add('returns')
    checks.push({
      name: `${routine.signature.id} (returns.fields.${member.name})`,
      path: ['returns', 'fields', member.name, 'value'],
      base,
      json: isJsonType(column.type, types),
      read: true,
    })
  }
  if (member.nullable) {
    const traced = tracedOf(routine, facts.traced)?.get(member.name)
    // what the rows of a set prove of the field: a single composite can be a null one, whatever the trace says
    const proven = routine.result.setof && traced?.nullable === false
    if (member.nullable.value === true) {
      if (proven) {
        refuse(
          DiagnosticCode.OverridesConflict,
          `'returns.fields.${member.name}': nullable: true contradicts the generator, which proves '${member.name}' is never NULL`,
          member.nullable.at
        )
      } else {
        warn(
          'returns',
          `nullable: true for '${member.name}' acknowledges that the column can be null, which the generator already says`,
          member.nullable.at
        )
      }
    } else if (traced?.queryNull !== undefined) {
      refuse(
        DiagnosticCode.OverridesConflict,
        `'returns.fields.${member.name}': nullable: false contradicts the function's query, which makes '${member.name}' NULL whatever the data holds (${traced.queryNull})`,
        member.nullable.at
      )
    } else if (routine.result.setof) {
      field.nonNull = true
      declares.returns.push(`fields.${member.name}.nullable`)
      if (proven) {
        warn(
          'returns',
          `nullable: false for '${member.name}' says what the generator already proves: the column is never NULL`,
          member.nullable.at
        )
      } else effective.add('returns')
    } else {
      // a call that finds no row returns a row of nulls, and so does a null composite
      warn(
        'returns',
        `nullable: false for '${member.name}' is not kept: a function that returns one composite can return a row of nulls, so every column of it can be null`,
        member.nullable.at
      )
    }
  }
  if (member.value === undefined && member.nullable === undefined && !member.rejected) {
    warn('returns', `'${member.name}' declares nothing`, member.at)
  }
  return field.value || field.nonNull ? field : undefined
}

/** `args`: the type of some arguments, and the key sets a call may carry. */
function validateArgs(
  declared: DeclaredArgs,
  routine: RoutineDescriptor,
  types: TypeContext,
  neverNull: boolean,
  { warn, refuse, checks, declares, effective }: Sink
): FunctionClaim['args'] | undefined {
  const names = unique(routine.args.map((a) => a.name))
  const unknown = (name: string, at: number): void =>
    refuse(
      DiagnosticCode.OverridesUnknownMember,
      names.length === 0
        ? `'${routine.signature.id}' takes no arguments, so '${name}' is not one`
        : `'${routine.signature.id}' has no argument '${name}' (${names.map((n) => `'${n}'`).join(', ')})`,
      at
    )

  // the unnamed parameter that takes the request body has no name to declare under: the body is not a key of the call
  const bodyKey = (name: string): boolean => name === '' && routine.transport.body !== null
  const refuseBody = (at: number, code: number): void =>
    refuse(
      code,
      `'${routine.signature.id}' takes the request body as its one unnamed argument: '' is that body, not an argument a declaration can name`,
      at
    )

  const values = new Set<string>()
  const seen = new Set<string>()
  for (const member of declared.fields) {
    if (seen.has(member.name)) continue // the reader reported the second one
    seen.add(member.name)
    if (bodyKey(member.name)) {
      refuseBody(member.at, DiagnosticCode.OverridesUnknownMember)
      continue
    }
    const arg = routine.args.find((a) => a.name === member.name)
    if (!arg) {
      unknown(member.name, member.at)
      continue
    }
    if (member.value === undefined) {
      if (!member.rejected) warn('args', `'${member.name}' declares nothing`, member.at)
      continue
    }
    values.add(member.name)
    declares.args.push(`fields.${member.name}.value`)
    const base = tsTypeOf(arg.type, types)
    if (restates(member.valueText, base)) {
      warn(
        'args',
        `value: ${member.valueText} for '${member.name}' says what the database already says`,
        member.value
      )
    } else effective.add('args')
    checks.push({
      name: `${routine.signature.id} (args.fields.${member.name})`,
      path: ['args', 'fields', member.name, 'value'],
      base,
      json: isJsonType(arg.type, types),
      read: false,
    })
  }

  const variants: string[][] = []
  if (declared.variants) {
    const sets = new Set<string>()
    const { allowedKeys } = routine
    // the names a call must pass: the catalog's, and the ones that default to NULL when the result is declared never NULL
    const nullDefaults =
      neverNull && requiresNullDefaults(routine)
        ? routine.args.filter((a) => a.nullDefault).map((a) => a.name)
        : []
    const requiredKeys = unique([...routine.requiredKeys, ...nullDefaults])
    if (declared.variants.sets.length === 0 && !declared.rejected) {
      refuse(
        DiagnosticCode.OverridesInvalidVariant,
        "'variants' lists no key set, which no call fits",
        declared.variants.at
      )
    }
    // a set the reader rejected is reported there: what it kept of its keys is not the set that was meant
    const listed = declared.variants.sets.filter((s) => !s.rejected)
    // each set on its own: a body key, a key that is no argument, or a key listed twice
    const wellFormed = listed.map((set) => {
      const keys = set.keys.map((k) => k.value)
      let valid = true
      for (const key of set.keys) {
        if (bodyKey(key.value)) {
          refuseBody(key.at, DiagnosticCode.OverridesInvalidVariant)
          valid = false
        } else if (!allowedKeys.includes(key.value)) {
          refuse(
            DiagnosticCode.OverridesInvalidVariant,
            `a variant names '${key.value}', which is not an argument of '${routine.signature.id}' (${allowedKeys.map((k) => `'${k}'`).join(', ')})`,
            key.at
          )
          valid = false
        } else if (keys.indexOf(key.value) !== keys.lastIndexOf(key.value)) {
          if (keys.indexOf(key.value) === set.keys.indexOf(key)) {
            refuse(
              DiagnosticCode.OverridesInvalidVariant,
              `a variant names '${key.value}' twice`,
              key.at
            )
          }
          valid = false
        }
      }
      return valid
    })
    // the arguments the variants are about: a call carries the ones a variant lists and none of the others of these. A
    // set that is refused is reported alone: the arguments it lists do not make another set's omission a missing one
    const affected = unique(
      listed.flatMap((s, i) => (wellFormed[i] ? s.keys.map((k) => k.value) : []))
    )
    let allPassed = true
    for (const [i, set] of listed.entries()) {
      const keys = set.keys.map((k) => k.value)
      let valid = wellFormed[i]!
      const missing = valid
        ? requiredKeys.filter((k) => affected.includes(k) && !keys.includes(k))
        : []
      if (missing.length > 0) {
        refuse(
          DiagnosticCode.OverridesInvalidVariant,
          `${missing.map((k) => `'${k}'`).join(', ')} ${missing.length === 1 ? 'is a required argument' : 'are required arguments'} that another variant lists: a variant without ${missing.length === 1 ? 'it' : 'them'} would be a call that leaves ${missing.length === 1 ? 'it' : 'them'} out, so every variant lists ${missing.length === 1 ? 'it' : 'them'} or none does${missing.some((k) => nullDefaults.includes(k)) ? ' (an argument that defaults to NULL is required where a STRICT function is declared never NULL: leaving it out sends NULL)' : ''}`,
          set.at
        )
        valid = false
      }
      const id = JSON.stringify([...keys].sort())
      if (valid && sets.has(id)) {
        refuse(
          DiagnosticCode.OverridesInvalidVariant,
          `the key set ${tuple(keys)} is listed twice`,
          set.at
        )
        valid = false
      }
      if (!valid) {
        allPassed = false
        continue
      }
      sets.add(id)
      variants.push(allowedKeys.filter((k) => keys.includes(k)))
    }
    // every combination of the optional arguments the variants are about is listed: they restrict nothing, so none is
    // kept. Only a list whose elements were all read and passed is assessed: a refused one is not part of the
    // combinations
    if (
      allPassed &&
      !declared.variants.rejected &&
      variants.length === 2 ** affected.filter((k) => !requiredKeys.includes(k)).length
    ) {
      warn(
        'args',
        'variants lists every combination of the arguments it names, which restricts nothing',
        declared.variants.at
      )
      variants.length = 0
    } else if (variants.length > 0) {
      effective.add('args')
      declares.args.push('variants')
    }
  }
  return values.size > 0 || variants.length > 0 ? { values, variants } : undefined
}

const tuple = (keys: readonly string[]): string => `[${keys.map((k) => `'${k}'`).join(', ')}]`
