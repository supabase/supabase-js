import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildRoutineDescriptors,
  generateDeclarations,
  readSnapshot,
  schemaFromSnapshot,
  type AcquiredSchema,
  type RoutineDescriptor,
} from '../src'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

// the committed schema of the postgrest-js tests: scalar SQL functions whose result the tracer proves never NULL, and
// the shapes it leaves nullable (migration 00000000000010_routine_proofs.sql)
const SNAPSHOT = join(__dirname, '../../../core/postgrest-js/test/postgrest-schema.json')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// the data of a call and the `Returns` of the routine come from one descriptor: they agree, null or not
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Fns = SupabaseDatabase['public']['Functions']

const count = supabase.rpc('proof_count_messages', { search_username: 'x' })
export type Count = Expect<Equal<Data<typeof count>, number>>
export type CountIs = Expect<Equal<Fns['proof_count_messages']['Returns'], number>>
const exists = supabase.rpc('proof_has_messages')
export type Exists = Expect<Equal<Data<typeof exists>, boolean>>
export type ExistsIs = Expect<Equal<Fns['proof_has_messages']['Returns'], boolean>>
const coalesce = supabase.rpc('proof_coalesce_default', { n: 1 })
export type Coalesce = Expect<Equal<Data<typeof coalesce>, number>>
export type CoalesceIs = Expect<Equal<Fns['proof_coalesce_default']['Returns'], number>>
const label = supabase.rpc('proof_size_label', { n: 1 })
export type Label = Expect<Equal<Data<typeof label>, string>>
export type LabelIs = Expect<Equal<Fns['proof_size_label']['Returns'], string>>
const distinct = supabase.rpc('proof_is_not_three', { n: 1 })
export type Distinct = Expect<Equal<Data<typeof distinct>, boolean>>
export type DistinctIs = Expect<Equal<Fns['proof_is_not_three']['Returns'], boolean>>
const ids = supabase.rpc('proof_message_ids')
export type Ids = Expect<Equal<Data<typeof ids>, number[]>>
export type IdsIs = Expect<Equal<Fns['proof_message_ids']['Returns'], number[]>>

const strict = supabase.rpc('proof_strict_count', { n: 1 })
export type Strict = Expect<Equal<Data<typeof strict>, number | null>>
export type StrictIs = Expect<Equal<Fns['proof_strict_count']['Returns'], number | null>>
const plpgsql = supabase.rpc('proof_plpgsql_count')
export type Plpgsql = Expect<Equal<Data<typeof plpgsql>, number | null>>
export type PlpgsqlIs = Expect<Equal<Fns['proof_plpgsql_count']['Returns'], number | null>>
const grouped = supabase.rpc('proof_grouped_count')
export type Grouped = Expect<Equal<Data<typeof grouped>, number | null>>
export type GroupedIs = Expect<Equal<Fns['proof_grouped_count']['Returns'], number | null>>
const having = supabase.rpc('proof_having_count')
export type Having = Expect<Equal<Data<typeof having>, number | null>>
export type HavingIs = Expect<Equal<Fns['proof_having_count']['Returns'], number | null>>
const limited = supabase.rpc('proof_limited_count')
export type Limited = Expect<Equal<Data<typeof limited>, number | null>>
export type LimitedIs = Expect<Equal<Fns['proof_limited_count']['Returns'], number | null>>
const flag = supabase.rpc('proof_exists_and_flag', { flag: true })
export type Flag = Expect<Equal<Data<typeof flag>, boolean | null>>
export type FlagIs = Expect<Equal<Fns['proof_exists_and_flag']['Returns'], boolean | null>>
const texts = supabase.rpc('proof_message_texts')
export type Texts = Expect<Equal<Data<typeof texts>, (string | null)[]>>
export type TextsIs = Expect<Equal<Fns['proof_message_texts']['Returns'], (string | null)[]>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

describe('a scalar result the tracer proves never NULL', () => {
  it('is printed without null, in the Functions entry and the planned call, and the proof is kept with its basis', async () => {
    // the plan context goes to a cache file, which keeps what generation proved next to what it planned
    const cacheDir = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-proofs-'))
    const p = await createTempProject(acquired, { 'src/app.ts': APP })
    let text: string
    try {
      const result = await generateDeclarations({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public', unplanned: 'error' },
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: () => cacheDir },
      })
      expect(result.diagnostics).toEqual([])
      text = result.text
      const files = readdirSync(cacheDir)
      expect(files).toHaveLength(1)
      const stored = JSON.parse(readFileSync(join(cacheDir, files[0]!), 'utf8')) as {
        context: { routineProofs: [string, { nonNull: boolean; basis: string }][] }
      }

      // what generation proved is what the descriptors say, overload by overload
      const routines = buildRoutineDescriptors(
        acquired.supplementary,
        new Map(stored.context.routineProofs)
      )
      const only = (name: string): RoutineDescriptor => {
        const found = routines.get(`public.${name}`) ?? []
        expect(found).toHaveLength(1)
        return found[0]!
      }
      const verdict = (name: string) => {
        const r = only(name)
        return { nonNull: r.proof?.nonNull, nullable: r.result.nullable }
      }
      const proven = { nonNull: true, nullable: false }
      const unproven = { nonNull: false, nullable: true }
      expect(verdict('proof_count_messages')).toEqual(proven)
      expect(verdict('proof_has_messages')).toEqual(proven)
      expect(verdict('proof_coalesce_default')).toEqual(proven)
      expect(verdict('proof_size_label')).toEqual(proven)
      expect(verdict('proof_is_not_three')).toEqual(proven)
      expect(verdict('proof_message_ids')).toEqual(proven)
      expect(verdict('proof_strict_count')).toEqual(unproven)
      expect(verdict('proof_grouped_count')).toEqual(unproven)
      expect(verdict('proof_having_count')).toEqual(unproven)
      expect(verdict('proof_limited_count')).toEqual(unproven)
      expect(verdict('proof_exists_and_flag')).toEqual(unproven)
      expect(verdict('proof_message_texts')).toEqual(unproven)
      // another language than sql is not traced: no proof was tried, and the result keeps its null
      expect(only('proof_plpgsql_count').proof).toBeUndefined()
      expect(only('proof_plpgsql_count').result.nullable).toBe(true)

      const basis = (name: string) => only(name).proof?.basis
      expect(basis('proof_count_messages')).toBe(
        'count() never returns NULL; an ungrouped aggregate query returns exactly one row, even over no input'
      )
      expect(basis('proof_has_messages')).toBe(
        'EXISTS is true or false; a query without FROM or WHERE returns exactly one row'
      )
      expect(basis('proof_coalesce_default')).toMatch(/^COALESCE has a non-null argument; /)
      expect(basis('proof_size_label')).toMatch(
        /^every CASE branch, the ELSE included, is non-null; /
      )
      expect(basis('proof_is_not_three')).toMatch(/^IS \[NOT\] DISTINCT FROM is true or false; /)
      expect(basis('proof_message_ids')).toMatch(/every element is the value of a returned row$/)
      expect(basis('proof_strict_count')).toMatch(/^STRICT function/)
      expect(basis('proof_grouped_count')).toMatch(/can return no row/)
      expect(basis('proof_having_count')).toMatch(/can return no row/)
      expect(basis('proof_limited_count')).toMatch(/can return no row/)
      expect(basis('proof_exists_and_flag')).toBe('function parameter')
      expect(basis('proof_message_texts')).toBe('nullable column')
    } finally {
      p.remove()
      rmSync(cacheDir, { recursive: true, force: true })
    }

    // the printed declarations: the same verdicts, and no call is an error
    expect(text).toMatch(
      /proof_count_messages: \{\n\s+Args: \{\n\s+search_username: string \| null\n\s+\}\n\s+Returns: number\n/
    )
    expect(text).toMatch(
      /proof_strict_count: \{\n\s+Args: \{\n\s+n: number \| null\n\s+\}\n\s+Returns: number \| null\n/
    )
    expect(text).not.toMatch(/error: "/)
    expect(text).not.toMatch(/^\s+required:/m)

    const checked = typecheckConsumer({
      files: { 'db.d.ts': text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)

  it('keeps every overload without a proof nullable, whatever the planner reports', () => {
    // descriptors built without the proofs of a run: the conservative reading generation started from
    const routines = buildRoutineDescriptors(acquired.supplementary)
    const found = routines.get('public.proof_count_messages') ?? []
    expect(found).toHaveLength(1)
    expect(found[0]!.proof).toBeUndefined()
    expect(found[0]!.result.nullable).toBe(true)
  })
})
