import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

// The catalogs spell a `pg_catalog` type without its schema, a catalog relation's row type among them (`pg_class`). The
// mapper reads no catalog relation as a printable one, so such a result is an unknown type, not a composite it can
// look up: it prints as the opaque record it always did and generation goes on. The functions are those of migration
// 37 (`s37_*`).

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

async function generate(source: string): Promise<string> {
  const p = await createTempProject(acquired, { 'src/app.ts': source })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
    return result.text
  } finally {
    p.remove()
  }
}

describe('a function that returns a row of a catalog relation', () => {
  it('generates the schema, with the row as an opaque record', async () => {
    const text = await generate(`
declare const supabase: import('@supabase/postgrest-js').PostgrestClient
supabase.rpc('s37_class_rows')
supabase.rpc('s37_class_row')
`)
    expect(text).toMatch(/s37_class_rows: \{[^}]*Returns: Record<string, unknown>\[\]/)
    expect(text).toMatch(/s37_class_row: \{[^}]*Returns: Record<string, unknown>/)
    // control: the rest of the schema is printed
    expect(text).toContain('s24_base_arg')
  }, 180_000)
})
