import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// What an rpc argument takes. NULL is a value PostgreSQL accepts for an argument unless the argument's type is a domain
// that excludes it, and one the call sends is not one it leaves out: omission selects the default, an explicit NULL is
// the argument. A GET or HEAD call encodes its arguments in the query string, where no NULL exists, so those calls take
// none. A STRICT function answers a NULL argument with NULL: a result declared never NULL holds only for a call that
// cannot send one. The objects are those of migration 24 (`s24_*`), migration 33 (`s33_*`), migration 34 (`s34_*`) and
// migration 36 (`s36_*`).

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const DECLARED = `export type Overrides = {
  functions: {
    'public.s24_strict_double(integer)': { returns: { nullable: false }, reason: 'the caller never passes NULL' }
    'public.s33_strict_ip(inet)': { returns: { nullable: false }, reason: 'the caller never passes NULL' }
    'public.s33_strict_json(jsonb)': { returns: { nullable: false }, reason: 'the caller never passes NULL' }
    'public.s34_strict_null_default(integer)': { returns: { nullable: false }, reason: 'the caller always passes n' }
    'public.s34_strict_mixed(integer,integer,integer,public.s34_color)': { returns: { nullable: false }, reason: 'the caller always passes b and d' }
    'public.s34_strict_value_default(integer)': { returns: { nullable: false }, reason: 'the caller never passes NULL' }
    'public.s36_strict_body(integer)': { returns: { nullable: false }, reason: 'the caller always passes n' }
    'public.s36_org_tag(public.s15_orgs,text)': { returns: { nullable: false }, reason: 'the caller always passes prefix' }
    'public.s36_org_value(public.s15_orgs,text)': { returns: { nullable: false }, reason: 'the prefix is a value' }
    'public.s36_org_plain(public.s15_orgs,text)': { returns: { nullable: false }, reason: 'the body never answers NULL' }
    'public.s41_org_tag(public.s15_orgs,text)': { returns: { nullable: false }, reason: 'the caller always passes the argument' }
    'public.s41_org_value(public.s15_orgs,text)': { returns: { nullable: false }, reason: 'the argument is a value' }
  }
}
`

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { JsonIn, PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Fns = SupabaseDatabase['public']['Functions']
`

/** The names of the `export type Name = Expect<...>` assertions of `app` that fail, and the other errors of the program */
async function rejected(app: string, schema: AcquiredSchema = acquired): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(schema, { 'src/app.ts': source, [OVERRIDES]: DECLARED })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  const checked = typecheckConsumer({
    files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': source },
  })
  const lines = source.split('\n')
  return [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
}

describe('an rpc argument takes NULL', () => {
  const APP = `
// a required argument takes NULL, an optional one takes it as well as being left out
const required = supabase.rpc('s24_default_arg', { a: null })
const sent = supabase.rpc('s24_default_arg', { a: 1, b: null })
const omitted = supabase.rpc('s24_default_arg', { a: 1 })
const plain = supabase.rpc('s24_default_arg', { a: 1, b: 2 })
export type DefaultArgs = Expect<Equal<Fns['s24_default_arg']['Args'], { a: number | null; b?: number | null }>>
export type BaseArgs = Expect<Equal<Fns['s24_base_arg']['Args'], { t: string | null }>>
supabase.rpc('s24_base_arg', { t: null })
supabase.rpc('s24_base_arg', { t: 'x' })
// NULL is the value the caller sends, so the argument still counts as sent
// @ts-expect-error an argument the function does not have
supabase.rpc('s24_base_arg', { t: null, extra: 1 })
`
  it('is accepted for a required and an optional argument of a POST call', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  const DOMAIN = `
// a domain that excludes NULL is refused one, a domain over it too, the same function over the base type takes it
export type DomainArgs = Expect<Equal<Fns['s24_domain_arg']['Args'], { d: string }>>
export type ChainArgs = Expect<Equal<Fns['s24_domain_chain_arg']['Args'], { d: string }>>
supabase.rpc('s24_domain_arg', { d: 'x' })
supabase.rpc('s24_domain_chain_arg', { d: 'x' })
// @ts-expect-error the domain is NOT NULL
supabase.rpc('s24_domain_arg', { d: null })
// @ts-expect-error a domain over a NOT NULL domain is NOT NULL
supabase.rpc('s24_domain_chain_arg', { d: null })
supabase.rpc('s24_base_arg', { t: null })
`
  it('is refused for an argument whose domain excludes it, and for a domain over one', async () => {
    expect(await rejected(DOMAIN)).toEqual([])
  }, 180_000)

  const TRANSPORT = `
// GET and HEAD encode the arguments in the query string: String(null) is the text 'null', not NULL
supabase.rpc('s24_base_arg', { t: 'x' }, { get: true })
supabase.rpc('s24_base_arg', { t: 'x' }, { head: true })
supabase.rpc('s24_base_arg', { t: null }, { get: false })
// @ts-expect-error a GET call cannot send NULL
supabase.rpc('s24_base_arg', { t: null }, { get: true })
// @ts-expect-error a HEAD call cannot send NULL
supabase.rpc('s24_base_arg', { t: null }, { head: true })
`
  it('is refused for a GET or HEAD call, which cannot send one', async () => {
    expect(await rejected(TRANSPORT)).toEqual([])
  }, 180_000)
})

describe('a STRICT function and a NULL argument', () => {
  const APP = `
// a result declared never NULL holds only for a call that cannot send NULL: the argument takes none
const declared = supabase.rpc('s24_strict_double', { n: 1 })
export type DeclaredData = Expect<Equal<Data<typeof declared>, number>>
export type DeclaredReturns = Expect<Equal<Fns['s24_strict_double']['Returns'], number>>
export type DeclaredArgs = Expect<Equal<Fns['s24_strict_double']['Args'], { n: number }>>
// @ts-expect-error the declared result is never NULL, so the call cannot send one
supabase.rpc('s24_strict_double', { n: null })
// the same function with no declaration takes NULL and answers with it
const triple = supabase.rpc('s24_strict_triple', { n: null })
export type TripleData = Expect<Equal<Data<typeof triple>, number | null>>
export type TripleArgs = Expect<Equal<Fns['s24_strict_triple']['Args'], { n: number | null }>>
// a set returned by a STRICT function is empty for NULL: no row is a NULL one, and its type is what it was
const rows = supabase.rpc('s24_strict_rows', { n: null })
export type RowsData = Expect<Equal<Data<typeof rows>, (number | null)[]>>
export type RowsArgs = Expect<Equal<Fns['s24_strict_rows']['Args'], { n: number | null }>>
`
  it('keeps a declared result NULL-free by taking no NULL, and answers a NULL with one otherwise', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('an argument whose type holds NULL itself', () => {
  // `inet` is printed `unknown` and a JSON argument is `JsonIn`, which holds `null`: what excludes the NULL of the
  // argument has to take it out of the type. The nested null of a JSON document is a value, not that NULL.
  const APP = `
export type StrictIp = Expect<Equal<Fns['s33_strict_ip']['Args'], { p: NonNullable<unknown> }>>
export type StrictJson = Expect<Equal<Fns['s33_strict_json']['Args'], { j: NonNullable<JsonIn> }>>
export type DomainIp = Expect<Equal<Fns['s33_domain_ip']['Args'], { p: NonNullable<unknown> }>>
export type DomainJson = Expect<Equal<Fns['s33_domain_json']['Args'], { j: NonNullable<JsonIn> }>>
supabase.rpc('s33_strict_ip', { p: '10.0.0.1' })
supabase.rpc('s33_strict_json', { j: { a: null } })
supabase.rpc('s33_strict_json', { j: [null, 1] })
supabase.rpc('s33_domain_ip', { p: '10.0.0.1' })
supabase.rpc('s33_domain_json', { j: { a: [null] } })
// @ts-expect-error the declared result is never NULL, so the call cannot send one
supabase.rpc('s33_strict_ip', { p: null })
// @ts-expect-error the declared result is never NULL, so the call cannot send one
supabase.rpc('s33_strict_json', { j: null })
// @ts-expect-error the domain is NOT NULL
supabase.rpc('s33_domain_ip', { p: null })
// @ts-expect-error the domain is NOT NULL
supabase.rpc('s33_domain_json', { j: null })
// controls: the same arguments without either take it
export type PlainIp = Expect<Equal<Fns['s33_plain_ip']['Args'], { p: unknown }>>
export type PlainJson = Expect<Equal<Fns['s33_plain_json']['Args'], { j: JsonIn }>>
supabase.rpc('s33_plain_ip', { p: null })
supabase.rpc('s33_plain_json', { j: null })
supabase.rpc('s33_plain_json', { j: { a: null } })
`
  it('takes no top-level NULL once the declaration or the domain excludes it', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})

describe('a STRICT function and an argument that defaults to NULL', () => {
  // Leaving the argument out calls the function with NULL, which it answers with NULL: a result declared never NULL needs
  // the argument sent, so it is required, and takes no NULL. An argument whose default is a value stays optional.
  const APP = `
export type NullDefault = Expect<Equal<Fns['s34_strict_null_default']['Args'], { n: number }>>
export type NullDefaultReturns = Expect<Equal<Fns['s34_strict_null_default']['Returns'], number>>
supabase.rpc('s34_strict_null_default', { n: 2 })
// @ts-expect-error leaving it out sends NULL
supabase.rpc('s34_strict_null_default', {})
// @ts-expect-error leaving it out sends NULL
supabase.rpc('s34_strict_null_default')
// @ts-expect-error the declared result is never NULL, so the call cannot send one
supabase.rpc('s34_strict_null_default', { n: null })
// the NULL of a user type is one too; the default that is a value and the argument without one are as they were
export type Mixed = Expect<
  Equal<
    Fns['s34_strict_mixed']['Args'],
    { a: number; b: number; c?: number; d: SupabaseDatabase['public']['Enums']['s34_color'] }
  >
>
supabase.rpc('s34_strict_mixed', { a: 1, b: 2, d: 'green' })
supabase.rpc('s34_strict_mixed', { a: 1, b: 2, c: 4, d: 'red' })
// @ts-expect-error b and d default to NULL
supabase.rpc('s34_strict_mixed', { a: 1 })
// @ts-expect-error d defaults to NULL
supabase.rpc('s34_strict_mixed', { a: 1, b: 2 })
// control: a default that is a value stays optional
export type ValueDefault = Expect<Equal<Fns['s34_strict_value_default']['Args'], { n?: number }>>
supabase.rpc('s34_strict_value_default')
supabase.rpc('s34_strict_value_default', { n: 1 })
// @ts-expect-error the declared result is never NULL, so the call cannot send one
supabase.rpc('s34_strict_value_default', { n: null })
`
  it('is sent, and takes no NULL, once the result is declared never NULL', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  const OPEN = `
// without the declaration the argument may be left out, a call that does answers NULL: so does the result
export type OpenArgs = Expect<Equal<Fns['s34_strict_open_default']['Args'], { n?: number | null }>>
export type OpenReturns = Expect<Equal<Fns['s34_strict_open_default']['Returns'], number | null>>
const omitted = supabase.rpc('s34_strict_open_default')
export type OmittedData = Expect<Equal<Data<typeof omitted>, number | null>>
// a function that is not STRICT runs with the NULL: nothing changes
export type PlainArgs = Expect<Equal<Fns['s34_plain_null_default']['Args'], { n?: number | null }>>
supabase.rpc('s34_plain_null_default')
supabase.rpc('s34_plain_null_default', { n: null })
`
  it('keeps the argument optional, and the result NULL, where nothing is declared or the function is not STRICT', async () => {
    expect(await rejected(OPEN)).toEqual([])
  }, 180_000)
})

describe('a STRICT function declared never NULL and a call that leaves out an argument that defaults to NULL', () => {
  // The typed call of the function sends the argument (above). Two paths do not: a computed field, which the select
  // supplies the row alone for, and a `{}` an unnamed jsonb overload admits next to the named one, which PostgREST gives
  // to the named overload all the same. Both send NULL, so both answer NULL, whatever the declaration says.
  const APP = `
const tag = supabase.from('s15_orgs').select('id, s36_org_tag')
export type TagData = Expect<Equal<Data<typeof tag>, { id: number; s36_org_tag: string | null }[]>>
const omitted = supabase.rpc('s36_strict_body', {})
export type OmittedData = Expect<Equal<Data<typeof omitted>, number | null>>
// the arguments of the named overload do reach it, and the key sets it does not take are the body's
const sent = supabase.rpc('s36_strict_body', { n: 2 })
export type SentData = Expect<Equal<Data<typeof sent>, number>>
const body = supabase.rpc('s36_strict_body', { a: 1 })
export type BodyData = Expect<Equal<Data<typeof body>, number>>
export type NamedArgs = Expect<Equal<Extract<Fns['s36_strict_body'], { Returns: number }>['Args'], { n: number } | { '': JsonIn }>>
`
  it('keeps the NULL of a computed field and of the named overload a body call is given to', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)

  const CONTROLS = `
// a default that is a value, and a function that is not STRICT, answer what the declaration says
const value = supabase.from('s15_orgs').select('id, s36_org_value')
export type ValueData = Expect<Equal<Data<typeof value>, { id: number; s36_org_value: string }[]>>
const plain = supabase.from('s15_orgs').select('id, s36_org_plain')
export type PlainData = Expect<Equal<Data<typeof plain>, { id: number; s36_org_plain: string }[]>>
// the call that sends the argument is the one the declaration is about
export type TagPrefix = Expect<Equal<Fns['s36_org_tag']['Args']['prefix'], string>>
`
  it('leaves a default that is a value, or a function that is not STRICT, as declared', async () => {
    expect(await rejected(CONTROLS)).toEqual([])
  }, 180_000)

  // migration 41: the arguments have no names, so the select leaves out the second one by its position
  const UNNAMED = `
const tag = supabase.from('s15_orgs').select('id, s41_org_tag, s41_org_value')
export type UnnamedData = Expect<Equal<Data<typeof tag>, { id: number; s41_org_tag: string | null; s41_org_value: string }[]>>
`
  it('keeps the NULL of a computed field whose arguments have no names, and a default that is a value', async () => {
    expect(await rejected(UNNAMED)).toEqual([])
  }, 180_000)
})

describe('the type of an argument spelled without a schema', () => {
  // A bare name is a `pg_catalog` type: a domain in `public` that is named like one is another type. It excludes NULL
  // for the arguments declared over it, not for the builtin of the same name.
  const withDomainNamedText = (): AcquiredSchema => ({
    ...acquired,
    supplementary: {
      ...acquired.supplementary,
      types: [
        ...acquired.supplementary.types,
        { schema: 'public', name: 'text', kind: 'd', base: 'text', notNull: true },
      ],
    },
  })
  const APP = `
export type BaseArgs = Expect<Equal<Fns['s24_base_arg']['Args'], { t: string | null }>>
supabase.rpc('s24_base_arg', { t: null })
supabase.rpc('s24_base_arg', { t: 'x' })
// control: a domain by its qualified name still excludes it
export type DomainArgs = Expect<Equal<Fns['s24_domain_arg']['Args'], { d: string }>>
// @ts-expect-error the domain is NOT NULL
supabase.rpc('s24_domain_arg', { d: null })
`
  it('keeps NULL for a builtin whose name a public domain shares', async () => {
    expect(await rejected(APP, withDomainNamedText())).toEqual([])
  }, 180_000)

  // a bare name is a `pg_catalog` type in every other respect too: the base of a domain, the kind of a type
  const withDomainNamedInteger = (): AcquiredSchema => ({
    ...acquired,
    supplementary: {
      ...acquired.supplementary,
      types: [
        ...acquired.supplementary.types,
        { schema: 'public', name: 'int4', kind: 'd', base: 'text', notNull: false },
      ],
    },
  })
  const INTEGER = `
export type DefaultArgs = Expect<Equal<Fns['s24_default_arg']['Args'], { a: number | null; b?: number | null }>>
// control: a domain of the schema, spelled with it, is read through to its base type
export type AmountArgs = Expect<Equal<Fns['s34_domain_amount']['Args'], { a: number | null }>>
`
  it('reads a builtin as itself whatever a public domain is named, and a public domain as the domain', async () => {
    expect(await rejected(INTEGER, withDomainNamedInteger())).toEqual([])
  }, 180_000)
})
