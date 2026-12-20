import type { PlanForm } from '@supabase/postgrest-planner'
import { relationKey } from '../keys'
import {
  routineOutput,
  routineOverload,
  routineTypesOf,
  type RoutineArg,
  type RoutineOutput,
  type Supplementary,
} from '../schema'
import type { ProofResult } from '../tracer'
import type { RpcMethod } from '../types'
import {
  sameType,
  catalogTypeFacts,
  classifyType,
  excludesNull,
  normalizeType,
  tsTypeOf,
  type TypeContext,
} from './pg-types'

/**
 * What one overload of a function is, said once: `Database[schema]['Functions']` (`printDatabase`) and the planned call
 * of an rpc entry (`printRpcEntry`) both print from it, so they cannot disagree about the result of the same routine.
 * It is derived from the catalog alone; the planner's answer for a call is checked against it, never the other way.
 */
export interface RoutineDescriptor {
  /** `schema.name(argument types)` as `regprocedure` writes it, with the parts it is made of */
  signature: { id: string; schema: string; name: string; argTypes: readonly string[] }
  /**
   * Whether PostgREST can call it and the database type lists it: not a trigger, and not one of the overloads its schema
   * cache drops (`isCallable`)
   */
  exposed: boolean
  /**
   * Whether PostgREST can read it as a computed field or relationship of a relation: its first argument is the row type
   * of a relation exposed by the API and the others, if any, have defaults. It does not need a name for the argument,
   * so a function that is `computed` is not always `exposed`: it is a field or an embed, never a call
   */
  computed: boolean
  /** The input arguments in order: `Args` keys the call may carry, by name (`''` for an unnamed one) */
  args: readonly RoutineArg[]
  /** The names of the arguments whose type excludes NULL (a domain declared NOT NULL): a call that sends NULL for one fails */
  nonNullArgs: readonly string[]
  /** `proisstrict`: a NULL argument returns NULL (a set: no row) without running the body */
  strict: boolean
  /** The names a call must pass, each once, in argument order */
  requiredKeys: readonly string[]
  /** Every name a call may pass, each once, in argument order: the required ones and those with a default value */
  allowedKeys: readonly string[]
  /** How the request reaches it */
  transport: {
    /** The one unnamed parameter that takes the request body, when that is the only parameter: PostgREST passes it the body */
    body: BodyType | null
  }
  /**
   * The methods the SDK can call the overload with. A function takes `GET` and `HEAD`, which name their arguments,
   * whatever its volatility (PostgREST plans a GET or HEAD call read-only, `REST/Plan.hs` `callReadPlan`), unless one
   * is VARIADIC: PostgREST reads each occurrence of a variadic key as one element, and the SDK sends an array as one
   * `{1,2}` value (precision loss: the array is one element), so only a POST carries it. So does a lone unnamed
   * parameter, which takes the request body, except that a GET or HEAD that sends no key calls it with an empty body
   * when the parameter has a default value (`printer/rpc.ts`, `tailOf`).
   */
  methods: readonly RpcMethod[]
  /**
   * What the result is in three layers (`routineOutput`), the one every reader of it takes: the declared type, how a body
   * reaches it and the columns PostgREST exposes. `result` is what the printer says of it.
   */
  output: RoutineOutput
  result: RoutineResult
  /**
   * What the tracer proved about the scalar result (`result.nullable` is false exactly when `proof.nonNull`): set for
   * a `LANGUAGE sql` function that returns a scalar, absent for any other. `basis` is the rule that proved it, or why
   * nothing was
   */
  proof?: ProofResult
  /**
   * `SetofOptions`: null when the function returns none of a set, an array and one scalar (a row, nothing). `elementType` is
   * the returned type, null for a table's columns
   */
  setof: { isSetofReturn: boolean; elementType: string | null } | null
}

/** The parameter types PostgREST passes the request body to when the parameter is unnamed. */
export type BodyType = 'bytea' | 'json' | 'jsonb' | 'text' | 'xml'

const BODY_TYPES: ReadonlySet<string> = new Set<BodyType>(['bytea', 'json', 'jsonb', 'text', 'xml'])

/** How a routine answers, by the forms of the result (design v5 §2.6). */
export type ResultKind =
  /** `RETURNS void`: the body is `null` */
  | 'void'
  /** one scalar, or a set of them: `T | null` each */
  | 'scalar'
  /** an array of scalars: one value, `T[] | null`, or a set of them */
  | 'scalar-array'
  /** `RETURNS record` with no OUT columns: the columns are not known, and a record can be NULL */
  | 'anonymous-record'
  /** a named composite type or a table row, one (expanded to its columns) or a set */
  | 'named-composite'
  /** `RETURNS TABLE (...)` or OUT parameters: one object, or a set of them */
  | 'table'

interface ResultFacts {
  setof: boolean
  /** The form the planner reports for a call of it. A plan that says another is the planner's disagreement with the catalog */
  form: PlanForm
  /** The returned type, as the catalog writes it (`record` for an anonymous record and the OUT columns of a record) */
  type: string
  /**
   * Whether the value (each element of a set) can be NULL: nothing proves a record is not, and a scalar or an array is
   * unless the tracer proved it (`RoutineDescriptor.proof`). A composite is expanded to its columns, so a null one is
   * a row of nulls, and a table row is an object.
   */
  nullable: boolean
}

/** `RETURNS TABLE (...)` or OUT parameters: the columns are `RoutineDescriptor.output.wire`'s. */
export interface TableResult extends ResultFacts {
  kind: 'table'
}

/** Every other result: a named composite's columns are `RoutineDescriptor.output.wire`'s too, where the catalog describes it. */
export interface ValueResult extends ResultFacts {
  kind: Exclude<ResultKind, 'table'>
}

export type RoutineResult = TableResult | ValueResult

const trigger = (type: string): boolean => type === 'trigger' || type === 'event_trigger'

/**
 * Whether PostgREST can call an overload: the `callable` column of its schema cache query (`SchemaCache.hs`, v16.8),
 * which keeps a function unless it has no argument names at all (`proargnames` is null: every argument is unnamed)
 * and takes more than one argument, or one whose type is not json, jsonb, text, xml or bytea. The name of an
 * argument of a partly named function is an empty string, which that query counts as a name.
 */
function isCallable(argNames: readonly string[] | null, argTypes: readonly string[]): boolean {
  if (argNames !== null) return true
  return argTypes.length < 2 && (argTypes.length === 0 || BODY_TYPES.has(argTypes[0]!))
}

/** The rule of the acquisition query for the functions of a search path: one argument that is not defaulted, the row type of a relation. */
function isComputed(
  fn: { argTypes: readonly string[]; defaults: number },
  rowTypes: ReadonlySet<string>
): boolean {
  if (fn.argTypes.length === 0 || fn.argTypes.length - fn.defaults > 1) return false
  const first = normalizeType(fn.argTypes[0]!)
  return (
    first.dims === 0 &&
    first.schema !== undefined &&
    rowTypes.has(relationKey(first.schema, first.name))
  )
}

/** Every overload of every function by `relationKey(schema, function)`, in the catalog's order. */
export type RoutineDescriptors = ReadonlyMap<string, readonly RoutineDescriptor[]>

/**
 * The descriptor of every overload of every function in `supplementary`. `proofs` are the tracer's verdicts on scalar
 * results by `RoutineOverload.signature` (see `planDatabase`): an overload with none keeps a nullable result. `planned`
 * is the relations the planner expands a call into (`readTables`), the ones whose rows have columns on the wire.
 */
export function buildRoutineDescriptors(
  supplementary: Pick<
    Supplementary,
    'functions' | 'types' | 'referencedTypes' | 'relations' | 'referencedRelations' | 'composites'
  >,
  proofs: ReadonlyMap<string, ProofResult> = new Map(),
  planned?: ReadonlySet<string>
): RoutineDescriptors {
  const { domains, notNullDomains, arrays } = catalogTypeFacts([
    ...supplementary.types,
    ...supplementary.referencedTypes,
  ])
  const dimsContext: TypeContext = {
    enums: new Set(),
    composites: new Set(),
    relations: new Map(),
    domains,
    notNullDomains,
    arrays,
  }
  const types = routineTypesOf(supplementary, planned)
  const rowTypes = new Set(supplementary.relations.map((r) => relationKey(r.schema, r.name)))
  const out = new Map<string, RoutineDescriptor[]>()
  for (const fn of supplementary.functions) {
    const overload = routineOverload(fn)
    const { args } = overload

    const required: string[] = []
    const allowed: string[] = []
    const seen = new Set<string>()
    for (const arg of args) {
      if (seen.has(arg.name)) continue
      seen.add(arg.name)
      allowed.push(arg.name)
      // PostgREST keeps requiredness and VARIADIC apart (`SchemaCache.hs`): a variadic argument without a default is required
      if (!arg.hasDefault) required.push(arg.name)
    }

    const body =
      args.length === 1 && args[0]!.name === '' && BODY_TYPES.has(args[0]!.type)
        ? (args[0]!.type as BodyType)
        : null
    const methods: RpcMethod[] =
      body === null && !args.some((a) => a.mode === 'variadic') ? ['GET', 'HEAD', 'POST'] : ['POST']

    const { setof, type } = fn.returns
    const proof = proofs.get(overload.signature)
    const output = routineOutput(fn, types)
    const { wire } = output
    // the array dimensions of the type: a domain over an array is an array, whatever else it is
    const dims = wire.form === 'columns' ? 0 : classifyType(type, dimsContext).dims
    let result: RoutineResult
    // OUT columns describe the rows of a function that returns `record` or one scalar (`f(INOUT n int)`). One OUT
    // column of a named row type returns that row, expanded (`f(OUT u users)` answers the columns of `users`, not
    // a `u` key), which is the `row` wire, as it is for the planner.
    if (wire.form === 'columns') {
      result = {
        kind: 'table',
        setof,
        form: setof ? 'rowset' : 'single-composite',
        type,
        nullable: false,
      }
    } else if (output.declared.kind === 'record') {
      // the planner reads an anonymous record as a scalar: it has no columns to select
      result = {
        kind: 'anonymous-record',
        setof,
        form: setof ? 'setof-scalar' : 'single-scalar',
        type,
        nullable: true,
      }
    } else if (wire.form === 'row') {
      result = {
        kind: 'named-composite',
        setof,
        form: setof ? 'rowset' : 'single-composite',
        type,
        nullable: false,
      }
    } else {
      result = {
        kind: type === 'void' ? 'void' : dims > 0 ? 'scalar-array' : 'scalar',
        setof,
        form: setof ? 'setof-scalar' : 'single-scalar',
        type,
        nullable: type !== 'void' && !proof?.nonNull,
      }
    }

    const k = relationKey(fn.schema, fn.name)
    const list = out.get(k) ?? []
    list.push({
      signature: {
        id: overload.signature,
        schema: fn.schema,
        name: fn.name,
        argTypes: fn.argTypes,
      },
      exposed: !trigger(type) && isCallable(fn.argNames, fn.argTypes),
      computed: isComputed(fn, rowTypes),
      args,
      nonNullArgs: args.filter((a) => excludesNull(a.type, dimsContext)).map((a) => a.name),
      strict: overload.strict,
      requiredKeys: required,
      allowedKeys: allowed,
      transport: { body },
      methods,
      output,
      result,
      ...(proof ? { proof } : {}),
      // what `Returns` alone can't say (`SetofOptions`, as `supabase gen types` names it): a set of values is an array
      // with a row per element, while an array is the one value of a function returning it, and so is any one scalar
      // (a `jsonb` document of any shape, which a declaration of the result can type as an array or an object)
      setof:
        !setof && dims === 0 && !(result.form === 'single-scalar' && result.kind !== 'void')
          ? null
          : { isSetofReturn: setof, elementType: wire.form === 'columns' ? null : type },
    })
    out.set(k, list)
  }
  return out
}

/** Every overload of the function `schema.name`, in the catalog's order. */
export function routinesOf(
  routines: RoutineDescriptors,
  schema: string,
  name: string
): readonly RoutineDescriptor[] {
  return routines.get(relationKey(schema, name)) ?? []
}

/** The overloads PostgREST can call of the function `schema.name`, in the catalog's order. */
export function exposedRoutines(
  routines: RoutineDescriptors,
  schema: string,
  name: string
): RoutineDescriptor[] {
  return routinesOf(routines, schema, name).filter((r) => r.exposed)
}

/**
 * The overload a plan called, found among the exposed overloads of its function by the parameters the planner reports
 * (`routine.params`): the one whose argument names and types are all those, as `SupabaseDatabase` matches them. Every
 * reader of a call finds its overload here, so none of them takes another for it. `undefined` when the planner did not
 * say or the overload cannot be told.
 */
export function routineOfCall(
  routines: RoutineDescriptors,
  call: {
    rpc: { function: { schema: string; name: string } } | null
    routine: { params: readonly { name: string; type: string }[] } | null
  }
): RoutineDescriptor | undefined {
  const { rpc, routine } = call
  if (!rpc || !routine) return undefined
  const { params } = routine
  const found = exposedRoutines(routines, rpc.function.schema, rpc.function.name).filter(
    (r) =>
      r.args.length === params.length &&
      r.args.every((a, i) => a.name === params[i]!.name && sameType(a.type, params[i]!.type))
  )
  return found.length === 1 ? found[0] : undefined
}

/**
 * The TypeScript type of the value of a result, or of each element of a set, before its null: `undefined` for void, the
 * row of a named composite (`Record<string, unknown>` for one the catalog does not describe), the type of a scalar or an
 * array. A table's columns are the printer's to write, so it has none.
 */
export function resultRowType(result: ValueResult, types: TypeContext): string {
  switch (result.kind) {
    case 'void':
      return 'undefined'
    case 'anonymous-record':
      return 'Record<string, unknown>'
    case 'named-composite': {
      const c = classifyType(result.type, types)
      return c.kind === 'composite' || c.kind === 'relation'
        ? tsTypeOf(result.type, types)
        : 'Record<string, unknown>'
    }
    default:
      return tsTypeOf(result.type, types)
  }
}

/**
 * Whether a STRICT function can answer NULL for a call that sends NULL, which a result the file declares never NULL
 * rules out for the calls it types: an argument that defaults to NULL is then required (`RoutineArg.nullDefault`),
 * as a call that leaves it out sends NULL. A set has no NULL row to remove, so its calls are untouched.
 */
export const requiresNullDefaults = (r: RoutineDescriptor): boolean =>
  r.strict && r.result.nullable && !r.result.setof

/**
 * Whether a call leaves out an argument that defaults to NULL, `sent` saying which arguments it carries: it sends NULL,
 * which a STRICT function answers with NULL whatever the file declares (a set answers with no row). The call the types
 * admit sends the arguments `requiresNullDefaults` requires; a computed field and the `{}` an unnamed json overload
 * admit do not.
 */
export const leavesOutNullDefault = (
  r: RoutineDescriptor,
  sent: (arg: RoutineArg, index: number) => boolean
): boolean =>
  r.strict &&
  !r.result.setof &&
  r.transport.body === null &&
  r.args.some((a, i) => a.nullDefault && !sent(a, i))

/** The key sets of one overload as the generator plans them: the names a call must pass, and those it may leave out. */
export interface RoutineSignature {
  /** The overload's `RoutineDescriptor.signature.id`: what a range of its key sets names (`CallRange.overload`) */
  id: string
  /** Names the caller must pass: required members of `Args` (`''` is an unnamed argument) */
  required: string[]
  /** Members printed optional (`name?:`): a default value */
  optional: string[]
  /** A lone unnamed json or jsonb parameter: a POST hands it the whole body, whatever keys the body has */
  body: boolean
}

/**
 * What every call of the only overload of a function is: any key set `K` with `required <= K <= allowed` selects that
 * overload, so the planner's answer for the smallest and the largest stands for all of them (`printRpcEntry` prints the
 * one call, keyed by `allowed`, that says so when they agree).
 */
export interface CallSignature {
  allowed: readonly string[]
  /** A lone unnamed json or jsonb parameter: a POST hands it the whole body, whatever keys the body has */
  body: boolean
}

/**
 * The key sets `K` with `lo <= K <= hi` a call may send that one overload of a function with several takes, past the
 * bound the generator lists key sets to (`rangesOf`): the consumer matches a key set it has no call of its own for
 * against them (`PickAll`), and the planner's answer for a key set of the range that reached `overload` answers for all.
 */
export interface CallRange {
  lo: string[]
  hi: string[]
  /** The overload every key set of the range selects (`RoutineDescriptor.signature.id`) */
  overload: string
  /**
   * The overload takes the range as the whole body of a POST (its lone unnamed json or jsonb parameter): PostgREST
   * falls back to it only for a key set no overload takes by its names (`REST/Plan.hs` `findProc`)
   */
  bodyFallback: boolean
}

/**
 * The exposed overloads of every function by `relationKey(schema, function)`: the same names and optionality
 * `printDatabase` puts in `Args`, so the key sets the generator plans are the ones the consumer's `KeyMethods` looks up.
 */
export function routineSignatures(routines: RoutineDescriptors): Map<string, RoutineSignature[]> {
  const out = new Map<string, RoutineSignature[]>()
  for (const [k, overloads] of routines) {
    const signatures = overloads
      .filter((r) => r.exposed)
      .map((r) => ({
        id: r.signature.id,
        required: [...r.requiredKeys],
        optional: r.allowedKeys.filter((name) => !r.requiredKeys.includes(name)),
        body: r.transport.body === 'json' || r.transport.body === 'jsonb',
      }))
    if (signatures.length > 0) out.set(k, signatures)
  }
  return out
}
