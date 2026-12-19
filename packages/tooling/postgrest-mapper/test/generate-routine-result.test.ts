import { Client } from 'pg'
import {
  createTracer,
  generateDeclarations,
  type AcquiredSchema,
  type BodyAdaptation,
  type GenerateDeclarationsResult,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import {
  buildFunctionTraceInputs,
  routineOutput,
  routineOverload,
  routineTypesOf,
  UNDESCRIBED_TYPES,
  type RoutineOutput,
} from '../src/schema'
import { rowNulls, type FunctionRows } from '../src/printer/function-rows'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'
import { createTempProject } from './support/project'

// What a routine returns, read once for everyone who reads it (migration 74, `s74_*`). A routine has a declared result,
// a body that reaches it in one of a few ways, and the columns PostgREST exposes of it; the tracer, the `Returns` of
// `Database[...]['Functions']`, a call, a computed relationship and the override file are all one descriptor's readers,
// so a case is decided once and the same everywhere:
//  - a domain chain, of any length, is one datum, and a domain over a row type is one whole datum;
//  - a whole datum that is NULL has NULL attributes, and one that is not NULL says nothing of its attributes;
//  - a result whose columns the catalog does not describe has no field, and no field is invented for it.
// Each boundary is read from what the generator prints, and the NULLs it claims are checked against the rows the
// functions return in the test stack's Postgres.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

// ---------------------------------------------------------------------------------------------------------------------
// the descriptor: three layers, one per question

/** The layers of one overload, each in one line */
function layers(output: RoutineOutput): { declared: string; body: string; wire: string } {
  const { declared, body, wire } = output
  const extra = [
    declared.kind,
    declared.typtype,
    ...(declared.domain ? ['domain'] : []),
    ...(declared.out
      ? [`declares ${declared.out.map((c) => `${c.mode} ${c.name} ${c.type}`).join(', ')}`]
      : []),
  ]
  const fields = (list: readonly { ordinal: number; name: string; type: string }[]): string =>
    list.map((f) => `${f.ordinal}:${f.name}:${f.type}`).join(' ')
  return {
    declared: `${declared.setof ? 'setof ' : ''}${declared.type} [${extra.join(', ')}]`,
    body:
      body.mode === 'unknown'
        ? 'unknown'
        : body.mode === 'attributes'
          ? `attributes ${body.types.join(', ')}${body.composite ? ` of ${body.composite}` : ''}`
          : `${body.mode} ${body.type}`,
    wire:
      wire.form === 'value'
        ? 'value'
        : wire.form === 'columns'
          ? `columns ${fields(wire.fields)}`
          : `row ${wire.type} ${wire.fields ? fields(wire.fields) : 'opaque'}`,
  }
}

interface Case {
  declared: string
  body: string
  wire: string
  adaptation: BodyAdaptation | 'untraced'
}

const ITEM = 'row public.s74_item 1:id:integer 2:owner_id:integer 3:tag:text'

// the case table: the overload as `regprocedure` writes it, the three layers the catalog gives it, and how the trace of
// its body read the final SELECT against the declared result (`untraced` for a result that is a value, which is proven
// instead of traced, and for one whose columns are not known)
const CASES: Record<string, Case> = {
  // one datum, however many links the chain has, and a set of them
  'public.s74_chain_value()': {
    declared: 'public.s74_t10 [scalar, d, domain]',
    body: 'datum public.s74_t10',
    wire: 'value',
    adaptation: 'untraced',
  },
  'public.s74_chain_set()': {
    declared: 'setof public.s74_t10 [scalar, d, domain]',
    body: 'datum public.s74_t10',
    wire: 'value',
    adaptation: 'untraced',
  },
  // the columns of RETURNS TABLE are the wire, each converted to its declared type
  'public.s74_chain_table()': {
    declared: 'setof record [record, p, declares table v public.s74_t10, table tag text]',
    body: 'attributes public.s74_t10, text',
    wire: 'columns 1:v:public.s74_t10 2:tag:text',
    adaptation: 'positional',
  },
  // a domain over a row type: one whole datum, whose attributes are the row type's
  'public.s74_boxed_item_null()': {
    declared: 'public.s74_r9 [composite, d, domain]',
    body: 'whole public.s74_r9',
    wire: 'row public.s74_r9 1:id:integer 2:owner_id:integer 3:tag:text',
    adaptation: 'whole',
  },
  'public.s74_boxed_items()': {
    declared: 'setof public.s74_r9 [composite, d, domain]',
    body: 'whole public.s74_r9',
    wire: 'row public.s74_r9 1:id:integer 2:owner_id:integer 3:tag:text',
    adaptation: 'whole',
  },
  // the one OUT column holds the whole datum: the wire is the attributes of the row type, never a `boxed` column
  'public.s72_name()': {
    declared: 'setof public.s72_d9 [composite, d, domain, declares table boxed public.s72_d9]',
    body: 'whole public.s72_d9',
    wire: 'row public.s72_d9 1:id:integer 2:s72_name:text 3:s72_near:text',
    adaptation: 'whole',
  },
  // one domain fewer: the same
  'public.s72_near()': {
    declared: 'setof public.s72_d8 [composite, d, domain, declares table boxed public.s72_d8]',
    body: 'whole public.s72_d8',
    wire: 'row public.s72_d8 1:id:integer 2:s72_name:text 3:s72_near:text',
    adaptation: 'whole',
  },
  // a row type: one column per attribute; the body of the function decides what it makes of them, not the descriptor
  'public.s74_owner_first_item(public.s74_owner)': {
    declared: 'public.s74_item [composite, c]',
    body: 'attributes integer, integer, text of public.s74_item',
    wire: ITEM,
    adaptation: 'positional',
  },
  'public.s74_owner_items(public.s74_owner)': {
    declared: 'setof public.s74_item [composite, c]',
    body: 'attributes integer, integer, text of public.s74_item',
    wire: ITEM,
    adaptation: 'positional',
  },
  'public.s74_owner_nulls(public.s74_owner)': {
    declared: 'setof public.s74_item [composite, c]',
    body: 'attributes integer, integer, text of public.s74_item',
    wire: ITEM,
    adaptation: 'whole',
  },
  // a row type the catalog does not describe: opaque, with no field
  'public.s37_class_rows()': {
    declared: 'setof pg_class [composite, c]',
    body: 'unknown',
    wire: 'row pg_class opaque',
    adaptation: 'untraced',
  },
  // the forms that are not a row type
  'public.result_form_record()': {
    declared: 'record [record, p]',
    body: 'unknown',
    wire: 'value',
    adaptation: 'untraced',
  },
  'public.void_func()': {
    declared: 'void [void, p]',
    body: 'datum void',
    wire: 'value',
    adaptation: 'untraced',
  },
  'public.out_single(integer)': {
    declared: 'bigint [scalar, b, declares out doubled bigint]',
    body: 'attributes bigint',
    wire: 'columns 1:doubled:bigint',
    adaptation: 'positional',
  },
  // INOUT is an output as well as an input: the mode is kept
  'public.out_inout(integer)': {
    declared: 'integer [scalar, b, declares inout n integer]',
    body: 'attributes integer',
    wire: 'columns 1:n:integer',
    adaptation: 'positional',
  },
}

describe('a routine result is described once, in three layers', () => {
  it('gives each case the layers its declaration, its body and its wire columns have', async () => {
    const types = routineTypesOf(acquired.supplementary)
    const tracer = await createTracer()
    // how the trace read each body against its result, decided once and carried with the result
    const adapted = new Map<string, Case['adaptation']>()
    for (const f of buildFunctionTraceInputs(acquired.supplementary, { searchPath: ['public'] })) {
      if (f.output.wire.form === 'value') continue
      adapted.set(f.function.signature, (await tracer.trace(f.input)).adaptation)
    }
    const found: Record<string, Case> = {}
    for (const fn of acquired.supplementary.functions) {
      const signature = routineOverload(fn).signature
      if (signature in CASES) {
        found[signature] = {
          ...layers(routineOutput(fn, types)),
          adaptation: adapted.get(fn.signature) ?? 'untraced',
        }
      }
    }
    expect(found).toEqual(CASES)
  })

  it('tells a set of rows of the table from a set of NULL composites by how the body reaches the result', () => {
    // the same declaration, body layer and wire columns: the layers above cannot tell them apart, what the final SELECT is does
    const items = CASES['public.s74_owner_items(public.s74_owner)']!
    const nulls = CASES['public.s74_owner_nulls(public.s74_owner)']!
    expect({ ...items, adaptation: undefined }).toEqual({ ...nulls, adaptation: undefined })
    expect(items.adaptation).toBe('positional')
    expect(nulls.adaptation).toBe('whole')
  })

  it('proves no attribute of a set of rows from a body that is not read positionally', () => {
    // a trace that proved the column, read through each adaptation: only a positional reading keeps the proof
    const traced = { nullable: false }
    const rows = (adaptation: FunctionRows['adaptation']): FunctionRows => ({
      setof: true,
      snapshot: true,
      traced: true,
      adaptation,
      columns: new Map(),
      shared: new Map(),
      table: null,
    })
    const overrides = { declares: () => false }
    expect(rowNulls(overrides, [], traced, rows('positional')).nullable).toBe(false)
    expect(rowNulls(overrides, [], traced, rows('whole')).nullable).toBe(true)
    expect(rowNulls(overrides, [], traced, rows('unknown')).nullable).toBe(true)
  })

  it('reads a domain chain of any length and the row type under it from the same catalog', () => {
    const types = routineTypesOf(acquired.supplementary)
    // ten links over text, nine over a row type
    expect(types.isDomain('public.s74_t10')).toBe(true)
    expect(types.isDomain('public.s74_r9')).toBe(true)
    // the controls: a scalar, a row type and a table are not domains
    expect(types.isDomain('text')).toBe(false)
    expect(types.isDomain('public.s74_item')).toBe(false)
    expect(types.attributes('public.s74_r9')?.map((a) => a.name)).toEqual(['id', 'owner_id', 'tag'])
    expect(types.attributes('public.s74_item')?.map((a) => a.name)).toEqual([
      'id',
      'owner_id',
      'tag',
    ])
    // a type no catalog describes has no attribute
    expect(types.attributes('pg_class')).toBeUndefined()
    expect(types.attributes('public.s74_t10')).toBeUndefined()
  })

  it('leaves the fields of a row type opaque where the catalog does not describe it, and invents none', () => {
    const fn = acquired.supplementary.functions.find(
      (f) => routineOverload(f).signature === 'public.s74_owner_items(public.s74_owner)'
    )!
    // the control: described, the same function has its three columns
    const described = routineOutput(fn, routineTypesOf(acquired.supplementary))
    expect(described.wire).toMatchObject({ form: 'row', type: 'public.s74_item' })
    expect(described.wire.form === 'row' && described.wire.fields?.map((f) => f.name)).toEqual([
      'id',
      'owner_id',
      'tag',
    ])
    // undescribed: no field, no body, and nothing named after the function
    const opaque = routineOutput(fn, UNDESCRIBED_TYPES)
    expect(opaque.body).toEqual({ mode: 'unknown' })
    expect(opaque.wire).toEqual({ form: 'row', type: 'public.s74_item', fields: undefined })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// the declarations: a call, `Returns` and a computed relationship say the same of a case

const CALLS = [
  's74_chain_value',
  's74_chain_near',
  's74_chain_null',
  's74_chain_set',
  's74_chain_table',
  's74_chain_table_near',
  's74_deep_far',
  's74_deep_near',
  's74_deep_short',
  's74_deep_null',
  's74_deep_set',
  's74_boxed_item_null',
  's74_boxed_item_value',
  's74_boxed_items',
  's72_name',
  's72_near',
  's72_null_users',
  's72_value_users',
  's37_class_rows',
]
// the functions of the computed relationships, called as the functions they are: their one argument is a row of the table
const EMBEDS = ['s74_owner_items', 's74_owner_first_item', 's74_owner_nulls']
const OWNER = "{ o: { id: 1, label: 'one' } }"
const SOURCE = [
  "declare const supabase: import('@supabase/postgrest-js').PostgrestClient",
  ...CALLS.map((f) => `supabase.rpc('${f}')`),
  ...EMBEDS.map((f) => `supabase.rpc('${f}', ${OWNER})`),
  ...EMBEDS.map((e) => `supabase.from('s74_owner').select('id, ${e}(id, tag)')`),
].join('\n')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// Every boundary of every case, as a consumer reads it: the data of a call, the `Returns` of the function and the
// rows of the computed relationship are one type where the cases are one result
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Db = SupabaseDatabase['public']
type Fns = Db['Functions']
type Item = { id: number | null; owner_id: number | null; tag: string | null }

// a domain over a row type is one whole datum, NULL or not: every attribute can be NULL, a set of them too
const boxedNull = supabase.rpc('s74_boxed_item_null')
export type BoxedNull = Expect<Equal<Data<typeof boxedNull>, Item>>
export type BoxedNullReturns = Expect<Equal<Fns['s74_boxed_item_null']['Returns'], Item>>
const boxedValue = supabase.rpc('s74_boxed_item_value')
export type BoxedValue = Expect<Equal<Data<typeof boxedValue>, Item>>
export type BoxedValueReturns = Expect<Equal<Fns['s74_boxed_item_value']['Returns'], Item>>
const boxedItems = supabase.rpc('s74_boxed_items')
export type BoxedItems = Expect<Equal<Data<typeof boxedItems>, Item[]>>
export type BoxedItemsReturns = Expect<Equal<Fns['s74_boxed_items']['Returns'], Item[]>>

// one OUT column that holds the whole datum: the rows are the attributes of the row type, and no field is called
// \`boxed\` or after the function (\`s72_name\` is an attribute here, and it is the name of the function too)
type Pair = Db['CompositeTypes']['s72_pair']
const named = supabase.rpc('s72_name')
export type NamedRows = Expect<Equal<Data<typeof named>, Pair[]>>
export type NamedReturns = Expect<Equal<Fns['s72_name']['Returns'], Pair[]>>
export type NamedKeys = Expect<Equal<keyof Pair, 'id' | 's72_name' | 's72_near'>>
export type NamedFields = Expect<
  Equal<Pair, { id: number | null; s72_name: string | null; s72_near: string | null }>
>
const near = supabase.rpc('s72_near')
export type NearRows = Expect<Equal<Data<typeof near>, Pair[]>>
export type NearReturns = Expect<Equal<Fns['s72_near']['Returns'], Pair[]>>

// a domain chain is one datum however long it is, and what is selected is converted to the domain: nullable
const chainValue = supabase.rpc('s74_chain_value')
export type ChainValue = Expect<Equal<Data<typeof chainValue>, string | null>>
export type ChainValueReturns = Expect<Equal<Fns['s74_chain_value']['Returns'], string | null>>
const chainNear = supabase.rpc('s74_chain_near')
export type ChainNear = Expect<Equal<Data<typeof chainNear>, string | null>>
const chainNull = supabase.rpc('s74_chain_null')
export type ChainNull = Expect<Equal<Data<typeof chainNull>, string | null>>
const chainSet = supabase.rpc('s74_chain_set')
export type ChainSet = Expect<Equal<Data<typeof chainSet>, (string | null)[]>>
export type ChainSetReturns = Expect<Equal<Fns['s74_chain_set']['Returns'], (string | null)[]>>
const chainTable = supabase.rpc('s74_chain_table')
export type ChainTable = Expect<Equal<Data<typeof chainTable>, { v: string | null; tag: string | null }[]>>
export type ChainTableReturns = Expect<
  Equal<Fns['s74_chain_table']['Returns'], { v: string | null; tag: string | null }[]>
>

// a column of a domain chain a UNION reads as its base type is the value of the base type, however long the chain is:
// the nine links are as non-null as the seven that always were; the control with a NULL arm stays nullable
const deepFar = supabase.rpc('s74_deep_far')
export type DeepFar = Expect<Equal<Data<typeof deepFar>, { v: string }[]>>
export type DeepFarReturns = Expect<Equal<Fns['s74_deep_far']['Returns'], { v: string }[]>>
const deepNear = supabase.rpc('s74_deep_near')
export type DeepNear = Expect<Equal<Data<typeof deepNear>, { v: string }[]>>
const deepShort = supabase.rpc('s74_deep_short')
export type DeepShort = Expect<Equal<Data<typeof deepShort>, { v: string }[]>>
const deepSet = supabase.rpc('s74_deep_set')
export type DeepSet = Expect<Equal<Data<typeof deepSet>, string[]>>
export type DeepSetReturns = Expect<Equal<Fns['s74_deep_set']['Returns'], string[]>>
const deepNull = supabase.rpc('s74_deep_null')
export type DeepNull = Expect<Equal<Data<typeof deepNull>, { v: string | null }[]>>
export type DeepNullReturns = Expect<Equal<Fns['s74_deep_null']['Returns'], { v: string | null }[]>>

// the computed relationships of s74_owner read the rows of a function as a call does
const items = supabase.from('s74_owner').select('id, s74_owner_items(id, tag)')
export type Items = Expect<
  Equal<Data<typeof items>, { id: number; s74_owner_items: { id: number; tag: string | null }[] }[]>
>
export type ItemsReturns = Expect<
  Equal<Fns['s74_owner_items']['Returns'], { id: number; owner_id: number; tag: string | null }[]>
>
const first = supabase.from('s74_owner').select('id, s74_owner_first_item(id, tag)')
export type First = Expect<
  Equal<
    Data<typeof first>,
    { id: number; s74_owner_first_item: { id: number | null; tag: string | null } }[]
  >
>
export type FirstReturns = Expect<Equal<Fns['s74_owner_first_item']['Returns'], Item>>
const nulls = supabase.from('s74_owner').select('id, s74_owner_nulls(id, tag)')
export type Nulls = Expect<
  Equal<
    Data<typeof nulls>,
    { id: number; s74_owner_nulls: { id: number | null; tag: string | null }[] }[]
  >
>
export type NullsReturns = Expect<Equal<Fns['s74_owner_nulls']['Returns'], Item[]>>

// the same functions called directly say the same as the relationships: the rows of the table, traced attribute by
// attribute, and one composite that can be a row of NULLs
const ownerItems = supabase.rpc('s74_owner_items', ${OWNER})
export type OwnerItemsRows = Expect<
  Equal<Data<typeof ownerItems>, { id: number; owner_id: number; tag: string | null }[]>
>
const ownerFirst = supabase.rpc('s74_owner_first_item', ${OWNER})
export type OwnerFirstRows = Expect<Equal<Data<typeof ownerFirst>, Item>>
const ownerNulls = supabase.rpc('s74_owner_nulls', ${OWNER})
export type OwnerNullsRows = Expect<Equal<Data<typeof ownerNulls>, Item[]>>

// a record of declared columns over one composite: a NULL composite is a row of NULLs, a value says nothing of its attributes
const nullUsers = supabase.rpc('s72_null_users')
export type NullUsers = Expect<Equal<Data<typeof nullUsers>, { id: number | null; name: string | null }[]>>
export type NullUsersReturns = Expect<
  Equal<Fns['s72_null_users']['Returns'], { id: number | null; name: string | null }[]>
>
const valueUsers = supabase.rpc('s72_value_users')
export type ValueUsers = Expect<Equal<Data<typeof valueUsers>, { id: number | null; name: string | null }[]>>
export type ValueUsersReturns = Expect<
  Equal<Fns['s72_value_users']['Returns'], { id: number | null; name: string | null }[]>
>
`

let plain: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await generateResult(acquired, SOURCE)
}, 300_000)

/** The planned entry `key`, from `'key': {` to its closing brace */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The fields of the row of the planned call of `fn` in `text` */
function rowIn(text: string, fn: string): Record<string, string> {
  const row = /row: PgrstObject<\{ (.*?) \}>/.exec(entryOf(text, `f|public|${fn}|*`))?.[1]
  expect([fn, row]).not.toEqual([fn, undefined])
  return fieldsOf(row!)
}

/** The `Returns` of the function `name` in `SupabaseDatabase` of `text`, up to its `SetofOptions` */
function returnsOf(name: string, text = plain.text): string {
  const start = text.indexOf(`\n        ${name}: {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n        }', start + 1))
  const returns = /Returns: ([\s\S]*?)(?:\n {10}SetofOptions|$)/.exec(entry)?.[1]
  expect(returns).toBeDefined()
  return returns!
}

describe('a call, the Returns of the function and a computed relationship say the same of a case', () => {
  it('types every case once, as every consumer reads it', () => {
    expect(plain.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': plain.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)

  it('refuses a stale expectation: the checker above catches a case that is typed otherwise', () => {
    // the control of the test above: the same consumer with one case said otherwise is an error, so a pass is a proof
    const checked = typecheckConsumer({
      files: {
        'db.d.ts': plain.text,
        'helpers.ts': HELPERS,
        'app.ts': `${APP}
const control = supabase.rpc('s74_boxed_item_null')
export type Control = Expect<Equal<Data<typeof control>, { id: number; owner_id: number; tag: string | null }>>
export type NamedHasBoxed = Expect<Equal<keyof Pair, 'boxed'>>
`,
      },
    })
    expect(checked.byFile.get('app.ts')).toHaveLength(2)
  }, 180_000)

  it('leaves a row type the catalog does not describe opaque, with no field and a refused call', () => {
    expect(returnsOf('s37_class_rows')).toBe('Record<string, unknown>[]')
    const call = entryOf(plain.text, 'f|public|s37_class_rows|*')
    expect(call).toContain('the columns of pg_catalog.pg_class are unknown')
    expect(call).not.toContain('row:')
    // the control: the same function over a described row type has its columns
    expect(returnsOf('s74_owner_items')).toContain('tag: string | null')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// the NULLs: what is declared, against the rows the functions return

type Expected = 'nn' | 'null!' | 'null'

/** The `name: type` pairs of the inside of a printed row */
function fieldsOf(row: string): Record<string, string> {
  return Object.fromEntries(
    row.split('; ').map((field) => {
      const colon = field.indexOf(': ')
      return [field.slice(0, colon), field.slice(colon + 2)]
    })
  )
}

/** The fields of a printed `Returns` of one row or a set of rows: `{ id: number; name: string | null }[]` */
function narrowed(returned: string): Record<string, string> {
  const inner = /^\{\s*([\s\S]*?)\s*\}$/.exec(returned.replace(/\[\]$/, ''))?.[1] ?? ''
  return fieldsOf(inner.replace(/\s*;?\s*\n\s*/g, '; '))
}

/** The printed type of `column` of the rows of the planned call of `fn` (the whole result where `column` is `''`) */
function calledType(fn: string, column: string): string {
  const row = /row: (.*)\n/.exec(entryOf(plain.text, `f|public|${fn}|*`))?.[1]
  expect(row).toBeDefined()
  if (column === '') return row!
  const fields = /^PgrstObject<\{ (.*) \}>$/.exec(row!)?.[1]
  expect([fn, fields]).not.toEqual([fn, undefined])
  return fieldsOf(fields!)[column]!
}

/** The printed type of `column` of the rows the relationship `rel` embeds in `s74_owner` */
function embeddedType(rel: string, column: string): string {
  const entry = entryOf(plain.text, `r|public|s74_owner|id, ${rel}(id, tag)`)
  const fields = new RegExp(`${rel}: PgrstObject<\\{ (.*?) \\}>`).exec(entry)?.[1]
  expect([rel, fields]).not.toEqual([rel, undefined])
  return fieldsOf(fields!)[column]!
}

/** The declared type, read where the function is called */
const calls =
  (fn: string, column = ''): (() => string) =>
  () =>
    calledType(fn, column)
/** The declared type of an attribute, read where the relationship is selected */
const embeds =
  (rel: string, column: string): (() => string) =>
  () =>
    embeddedType(rel, column)
/** `Returns` of the function, whole result or one column */
const returns =
  (fn: string, column = ''): (() => string) =>
  () => {
    const text = returnsOf(fn).replace(/\[\]$/, '')
    if (column === '') return text.replace(/^\((.*)\)$/, '$1')
    return narrowed(text)[column]!
  }

// [what is read, where, the rows the function returns and the column, expected]
// - `nn`: declared not nullable on every boundary, and no row has a NULL there
// - `null!`: declared nullable on every boundary, and a row has a NULL there
// - `null`: declared nullable, and no row has a NULL: a proof the generator does not make, never one it should not
const NULLS: [string, (() => string)[], string, string, Expected][] = [
  // a domain chain, ten links: one datum, converted to the domain, so nullable though no row is NULL
  [
    's74_chain_value',
    [calls('s74_chain_value'), returns('s74_chain_value')],
    's74_chain_value()',
    '',
    'null',
  ],
  [
    's74_chain_near',
    [calls('s74_chain_near'), returns('s74_chain_near')],
    's74_chain_near()',
    '',
    'null',
  ],
  [
    's74_chain_null',
    [calls('s74_chain_null'), returns('s74_chain_null')],
    's74_chain_null()',
    '',
    'null!',
  ],
  [
    's74_chain_set',
    [calls('s74_chain_set'), returns('s74_chain_set')],
    's74_chain_set()',
    '',
    'null',
  ],
  [
    's74_chain_table.v',
    [calls('s74_chain_table', 'v'), returns('s74_chain_table', 'v')],
    's74_chain_table()',
    'v',
    'null',
  ],
  [
    's74_chain_table.tag',
    [calls('s74_chain_table', 'tag'), returns('s74_chain_table', 'tag')],
    's74_chain_table()',
    'tag',
    'null!',
  ],
  [
    's74_chain_table_near.v',
    [calls('s74_chain_table_near', 'v')],
    's74_chain_table_near()',
    'v',
    'null',
  ],
  // a domain chain a UNION reads as its base type: nine and ten links prove what seven always did
  [
    's74_deep_far.v',
    [calls('s74_deep_far', 'v'), returns('s74_deep_far', 'v')],
    's74_deep_far()',
    'v',
    'nn',
  ],
  [
    's74_deep_near.v',
    [calls('s74_deep_near', 'v'), returns('s74_deep_near', 'v')],
    's74_deep_near()',
    'v',
    'nn',
  ],
  [
    's74_deep_short.v',
    [calls('s74_deep_short', 'v'), returns('s74_deep_short', 'v')],
    's74_deep_short()',
    'v',
    'nn',
  ],
  ['s74_deep_set', [calls('s74_deep_set'), returns('s74_deep_set')], 's74_deep_set()', '', 'nn'],
  [
    's74_deep_null.v',
    [calls('s74_deep_null', 'v'), returns('s74_deep_null', 'v')],
    's74_deep_null()',
    'v',
    'null!',
  ],
  // a whole datum: a NULL one is a row of NULLs, and one that is not NULL says nothing of its attributes
  [
    's74_boxed_item_null.id',
    [calls('s74_boxed_item_null', 'id'), returns('s74_boxed_item_null', 'id')],
    's74_boxed_item_null()',
    'id',
    'null!',
  ],
  [
    's74_boxed_item_null.tag',
    [calls('s74_boxed_item_null', 'tag')],
    's74_boxed_item_null()',
    'tag',
    'null!',
  ],
  [
    's74_boxed_item_value.id',
    [calls('s74_boxed_item_value', 'id'), returns('s74_boxed_item_value', 'id')],
    's74_boxed_item_value()',
    'id',
    'null',
  ],
  [
    's74_boxed_items.id',
    [calls('s74_boxed_items', 'id'), returns('s74_boxed_items', 'id')],
    's74_boxed_items()',
    'id',
    'null',
  ],
  ['s74_boxed_items.tag', [calls('s74_boxed_items', 'tag')], 's74_boxed_items()', 'tag', 'null!'],
  // the attributes of the row type, whatever the one OUT column and the function are called
  ['s72_name.id', [calls('s72_name', 'id')], 's72_name()', 'id', 'null'],
  ['s72_name.s72_name', [calls('s72_name', 's72_name')], 's72_name()', 's72_name', 'null!'],
  ['s72_name.s72_near', [calls('s72_name', 's72_near')], 's72_name()', 's72_near', 'null!'],
  // the same function with eight domains instead of nine: the attributes are those of the row type at either depth
  ['s72_near.id', [calls('s72_near', 'id')], 's72_near()', 'id', 'null'],
  ['s72_near.s72_name', [calls('s72_near', 's72_name')], 's72_near()', 's72_name', 'null!'],
  // a record of declared columns over one composite: a NULL composite is a row of NULLs, a value says nothing of its attributes
  [
    's72_null_users.id',
    [calls('s72_null_users', 'id'), returns('s72_null_users', 'id')],
    's72_null_users()',
    'id',
    'null!',
  ],
  [
    's72_null_users.name',
    [calls('s72_null_users', 'name'), returns('s72_null_users', 'name')],
    's72_null_users()',
    'name',
    'null!',
  ],
  [
    's72_value_users.id',
    [calls('s72_value_users', 'id'), returns('s72_value_users', 'id')],
    's72_value_users()',
    'id',
    'null',
  ],
  [
    's72_value_users.name',
    [calls('s72_value_users', 'name'), returns('s72_value_users', 'name')],
    's72_value_users()',
    'name',
    'null',
  ],
]

// the rows of a computed relationship are read from the embed, from `Returns` and from the rows the join returns
const EMBED_NULLS: [string, (() => string)[], string, string, Expected][] = [
  // a set of rows of the table, traced attribute by attribute: the primary key is never NULL
  [
    's74_owner_items.id',
    [embeds('s74_owner_items', 'id'), returns('s74_owner_items', 'id')],
    'select i.* from public.s74_owner o cross join lateral public.s74_owner_items(o) i',
    'id',
    'nn',
  ],
  [
    's74_owner_items.tag',
    [embeds('s74_owner_items', 'tag'), returns('s74_owner_items', 'tag')],
    'select i.* from public.s74_owner o cross join lateral public.s74_owner_items(o) i',
    'tag',
    'null!',
  ],
  // one row of the table: the body proves the key, and the result is a row of NULLs for the owner without an item
  [
    's74_owner_first_item.id',
    [embeds('s74_owner_first_item', 'id'), returns('s74_owner_first_item', 'id')],
    'select f.* from public.s74_owner o left join lateral public.s74_owner_first_item(o) f on true',
    'id',
    'null!',
  ],
  // a set of NULL composites: every attribute of every row is NULL, whatever the table's columns are
  [
    's74_owner_nulls.id',
    [embeds('s74_owner_nulls', 'id'), returns('s74_owner_nulls', 'id')],
    'select n.* from public.s74_owner o cross join lateral public.s74_owner_nulls(o) n',
    'id',
    'null!',
  ],
]

describe('what is declared of a NULL is what the rows of the functions hold', () => {
  let db: Client
  beforeAll(async () => {
    db = new Client({ connectionString: await stackDbUrl() })
    await db.connect()
  })
  afterAll(async () => {
    await db.end()
  })

  const isNullable = (type: string): boolean => /\| null$/.test(type)

  async function check(
    declared: (() => string)[],
    sql: string,
    column: string,
    expected: Expected
  ): Promise<void> {
    const { rows } = await db.query<Record<string, unknown>>(sql)
    expect(rows.length).toBeGreaterThan(0)
    const found = rows.some((row) => (column === '' ? Object.values(row)[0] : row[column]) === null)
    // every boundary says the same
    const says = declared.map((read) => isNullable(read()))
    expect(says.every((s) => s === says[0])).toBe(true)
    expect([says[0], found]).toEqual(
      expected === 'nn' ? [false, false] : expected === 'null!' ? [true, true] : [true, false]
    )
  }

  it.each(NULLS)('%s', async (_name, declared, call, column, expected) => {
    await check(declared, `select * from public.${call}`, column, expected)
  })

  it.each(EMBED_NULLS)('%s', async (_name, declared, sql, column, expected) => {
    await check(declared, sql, column, expected)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// the override file: a declaration is checked against the same result

const OVERRIDES = 'src/supabase.overrides.ts'

async function run(overrides: string): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: overrides })
  try {
    return await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}

/** An overrides file that declares each field of each function not nullable */
const declaring = (declared: Record<string, string[]>): string => `export type Overrides = {
  functions: {
${Object.entries(declared)
  .map(
    ([signature, fields]) =>
      `    'public.${signature}': { returns: { fields: { ${fields.map((f) => `${f}: { nullable: false }`).join(', ')} } }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

/** The text of each diagnostic the run raised, without where in the overrides file it is */
const messages = (r: GenerateDeclarationsResult, code: number): string[] =>
  r.diagnostics
    .filter((d) => d.code === code)
    .map((d) => String(d.messageText).replace(/^\S+:\d+:\d+ /, ''))
    .sort()

const refusedNull = (signature: string, field: string): string =>
  `'public.${signature}': 'returns.fields.${field}': nullable: false contradicts the function's query, which makes '${field}' NULL whatever the data holds (NULL constant)`

describe('a declaration over the result of a function is checked against the one result', () => {
  it('refuses what the body and the columns make impossible, and what has no column', async () => {
    const refused = await run(
      declaring({
        // a member that is no column: the columns are the attributes, not the name of the OUT column
        's72_name()': ['boxed'],
        's72_near()': ['boxed'],
        // a set of NULL whole data: every attribute is NULL (refused)
        's74_owner_nulls(public.s74_owner)': ['id'],
        // missed refusals (outside the refusal grammar): a NULL whole datum of a domain over the row type, and a branch of the
        // query that is NULL behind a domain chain of ten links, which reads a stored table
        's74_boxed_item_null()': ['id'],
        's74_deep_null()': ['v'],
        // a row type the catalog does not describe has no column to declare
        's37_class_rows()': ['relname'],
        // the controls: the same shapes where no branch is NULL
        's74_boxed_item_value()': ['id'],
        's74_deep_far()': ['v'],
        's74_owner_items(public.s74_owner)': ['id'],
      })
    )
    expect(messages(refused, DiagnosticCode.OverridesConflict)).toEqual([
      refusedNull('s74_owner_nulls(public.s74_owner)', 'id'),
    ])
    expect(messages(refused, DiagnosticCode.OverridesUnknownMember)).toEqual([
      "'public.s72_name()': 'public.s72_name()' has no output column 'boxed' ('id', 's72_name', 's72_near')",
      "'public.s72_near()': 'public.s72_near()' has no output column 'boxed' ('id', 's72_name', 's72_near')",
    ])
    expect(messages(refused, DiagnosticCode.OverridesResultForm)).toEqual([
      "'public.s37_class_rows()': the columns of 'pg_class' are not known, so none can be declared",
    ])
    // each refusal is one, the missed refusals and the controls raise none
    expect(refused.diagnostics).toHaveLength(4)
  }, 300_000)

  it('accepts what the rows can hold, keeps a claim a whole datum or a single row cannot back, and narrows a set', async () => {
    const accepted = await run(
      declaring({
        's74_boxed_items()': ['id'],
        's74_chain_table()': ['v'],
        's74_deep_far()': ['v'],
        's74_boxed_item_value()': ['id', 'owner_id'],
        's74_owner_first_item(public.s74_owner)': ['id'],
        // an attribute of the row type, at either depth of the domain chain over it
        's72_name()': ['id'],
        's72_near()': ['id'],
      })
    )
    expect(accepted.diagnostics).toEqual([])
    // a set of whole data: the claim narrows the attribute of each, and the others keep what the table says
    expect(rowIn(plain.text, 's74_boxed_items').id).toBe('number | null')
    expect(rowIn(accepted.text, 's74_boxed_items')).toEqual({
      id: 'number',
      owner_id: 'number | null',
      tag: 'string | null',
    })
    // a column of RETURNS TABLE over a domain chain, and a column a UNION already proved
    expect(rowIn(accepted.text, 's74_chain_table')).toEqual({ v: 'string', tag: 'string | null' })
    expect(rowIn(accepted.text, 's74_deep_far')).toEqual({ v: 'string' })
    // one composite is a row of NULLs when the datum is NULL: no claim of an attribute is kept, and a call is no other
    expect(rowIn(accepted.text, 's74_boxed_item_value')).toEqual(
      rowIn(plain.text, 's74_boxed_item_value')
    )
    const first = entryOf(accepted.text, 'r|public|s74_owner|id, s74_owner_first_item(id, tag)')
    expect(first).toContain(
      's74_owner_first_item: PgrstObject<{ id: number | null; tag: string | null }>'
    )
    // and so is the `Returns` of the accepted generation, which is what a consumer of the function reads
    expect(returnsOf('s74_owner_first_item', accepted.text)).toBe(returnsOf('s74_owner_first_item'))
    expect(returnsOf('s74_owner_first_item', accepted.text)).toContain('id: number | null')
    expect(returnsOf('s74_boxed_item_value', accepted.text)).toBe(returnsOf('s74_boxed_item_value'))
    // a declared attribute narrows the rows of the set: the call and the \`Returns\` of the accepted generation, at both depths
    for (const fn of ['s72_name', 's72_near']) {
      expect([fn, rowIn(plain.text, fn).id]).toEqual([fn, 'number | null'])
      expect([fn, rowIn(accepted.text, fn)]).toEqual([
        fn,
        { id: 'number', s72_name: 'string | null', s72_near: 'string | null' },
      ])
      expect([fn, narrowed(returnsOf(fn, accepted.text))]).toEqual([
        fn,
        { id: 'number', s72_name: 'string | null', s72_near: 'string | null' },
      ])
    }
  }, 300_000)
})
