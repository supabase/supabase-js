import type { ShapeField } from '@supabase/postgrest-planner'
import { expectClean, printed, column, table } from './support/printer'

/**
 * A type an exposed relation or function names but that lives in a schema the database does not expose (an enum of
 * `private`, the array of it, a domain over it) resolves to its real type, through the private dictionary of the
 * module, and the schema itself stays out of `SupabaseDatabase`. The catalog is built by hand, printed like a
 * generation prints it, and the module is type-checked as a consumer sees it.
 */

const fn = (name: string, argType: string, returnType: string) => ({
  schema: 'public',
  name,
  signature: `public.${name}(${argType})`,
  argTypes: [argType],
  volatility: 'v',
  returns: { kind: 'scalar' as const, setof: false, type: returnType },
  outColumns: null,
  language: 'sql',
  source: null,
  argNames: ['v'],
  argModes: ['in' as const],
  nullDefaults: [false],
  strict: false,
  defaults: 0,
  searchPath: null,
})

const plain = (name: string, pgType: string): ShapeField => ({
  name,
  pgType,
  nullable: false,
  provenance: { kind: 'plain', source: { schema: 'public', relation: 'audit', column: name } },
})

const db = printed(
  {
    referencedEnums: [{ schema: 'private', name: 'action', labels: ['insert', 'delete'] }],
    referencedTypes: [
      { schema: 'private', name: '_action', kind: 'b', element: 'private.action' },
      { schema: 'private', name: 'event', kind: 'd', base: 'private.action' },
      { schema: 'private', name: 'actions', kind: 'd', base: 'private.action[]' },
    ],
    relations: [
      table('public', 'audit', [
        column('id', 'integer', 1),
        column('kind', 'private.action', 2),
        column('kinds', 'private.action[]', 3),
        column('event', 'private.event', 4),
      ]),
    ],
    functions: [
      fn('record_all', 'private.action[]', 'private.event'),
      fn('record_many', 'private.actions', 'integer'),
    ],
  },
  [
    [
      'public.audit',
      [
        plain('id', 'integer'),
        plain('kind', 'private.action'),
        plain('kinds', 'private.action[]'),
        plain('event', 'private.event'),
      ],
    ],
  ],
  ['public']
)

describe('types of a schema the database does not expose', () => {
  test('are declared in a private dictionary, not as a schema of the database', () => {
    expect(db).toContain('interface SupabasePrivateTypes {')
    expect(db).toContain("action: 'insert' | 'delete'")
    expect(db).not.toMatch(/\bprivate:\s*{\s*Tables/)
    expect(db).not.toMatch(/interface SupabaseDatabase \{[^}]*\bprivate:/s)
  })

  test('resolve to the real type in a column, an array argument, a domain and a result', () => {
    expectClean(
      db,
      `
import type { Equal, Expect } from './helpers'
type P = SupabaseDatabase['public']
type Action = 'insert' | 'delete'
export type Dictionary = Expect<Equal<SupabasePrivateTypes['private']['action'], Action>>
export type Kind = Expect<Equal<P['Tables']['audit']['Row']['kind'], Action>>
export type Kinds = Expect<Equal<P['Tables']['audit']['Row']['kinds'], Action[]>>
export type Domain = Expect<Equal<P['Tables']['audit']['Row']['event'], Action>>
export type ArrayArg = Expect<Equal<P['Functions']['record_all']['Args'], { v: Action[] | null }>>
export type DomainArg = Expect<Equal<P['Functions']['record_many']['Args'], { v: Action[] | null }>>
export type Returned = Expect<Equal<P['Functions']['record_all']['Returns'], Action | null>>
// @ts-expect-error the schema is no member of the database
export type NoSchema = SupabaseDatabase['private']
`
    )
  })
})

describe('a catalog without a type of an unexposed schema', () => {
  test('prints no private dictionary', () => {
    const plainDb = printed({}, [], ['public'])
    expect(plainDb).not.toContain('SupabasePrivateTypes')
  })
})
