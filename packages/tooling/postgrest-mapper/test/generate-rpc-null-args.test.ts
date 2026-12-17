import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// What an rpc argument takes. NULL is a value PostgreSQL accepts for an argument unless the argument's type is a domain
// that excludes it, and one the call sends is not one it leaves out: omission selects the default, an explicit NULL is
// the argument. A GET or HEAD call encodes its arguments in the query string, where no NULL exists, so those calls take
// none. A STRICT function answers a NULL argument with NULL: a result declared never NULL holds only for a call that
// cannot send one. The objects are those of migration 24 (`s24_*`) and migration 33 (`s33_*`).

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
})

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
