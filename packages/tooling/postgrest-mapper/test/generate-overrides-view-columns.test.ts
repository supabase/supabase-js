import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

// `s18_subscriptions.tier` is the expression `metadata ->> 'tier'`: the catalog says nullable text,
// and only the claim can say otherwise
const DECLARED = `export type Overrides = {
  columns: {
    'public.s18_subscriptions.tier': { read: { nullable: false, value: 'free' | 'pro' }, reason: 'every plan names a tier' },
  }
}
`

const SOURCE = `
supabase.from('s18_subscriptions').select('id, tier, note')
supabase.from('s18_accounts').select('id, s18_orgs(id, s18_subscriptions(id, tier, note))')
supabase.from('s18_subscriptions').select('id, s18_orgs(id, s18_subscriptions(tier))')
supabase.from('s18_orgs').select('id, s18_subscriptions!inner(tier, note)')
supabase.from('s18_invoices').select('id, s18_subscriptions(tier, note)')
supabase.from('s18_invoices').select('id, ...s18_subscriptions(tier, note)')
supabase.from('s18_invoices').select('id, ...s18_subscriptions!inner(tier, note)')
supabase.from('s18_orgs').select('id, s18_orgs_subscriptions(id, tier, note)')
supabase.from('s18_orgs').select('id, s18_orgs_latest(id, tier, note)')
supabase.from('s18_orgs').select('id, ...s18_orgs_latest(tier, note)')
supabase.from('s18_accounts').select('id, s18_orgs(id, s18_orgs_subscriptions(tier, note))')
supabase.from('s18_orgs').select('id, s18_orgs_bypassing_view(tier, note)')
supabase.from('s18_orgs').select('id, s18_orgs_unmatched(tier, note)')
supabase.rpc('s18_all_subscriptions').select('id, tier, note')
supabase.from('s18_accounts').select('id, s18_orgs(id, s18_subscriptions(tier))').eq('s18_orgs.s18_subscriptions.tier', 'pro')
supabase.from('s18_orgs').select('id, s18_orgs_subscriptions(tier)').eq('s18_orgs_subscriptions.tier', 'pro')
`

let generated: GenerateDeclarationsResult
beforeAll(async () => {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: DECLARED })
  try {
    generated = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}, 180_000)

/** The overrides module a claim is referenced from, shortened to `OV` */
const shortened = (text: string): string =>
  text.replaceAll(/import\('[^']*supabase\.overrides\.js'\)/g, 'OV')

/** The entry printed for `key`, from `'key': {` to its closing brace */
function entryOf(key: string): string {
  const start = generated.text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return shortened(generated.text.slice(start, generated.text.indexOf('\n    }', start)))
}

const CLAIM = "OV.Overrides['columns']['public.s18_subscriptions.tier']['read']['value']"
const CATALOG_TIER = 'string | null'
const NOTE = 'string | null'

/** What the first `tier` of the `row:` of `key` is typed as, and what the first `note` is */
function tierAndNote(key: string): { tier: string | undefined; note: string | undefined } {
  const row = /row: (.*)\n/.exec(entryOf(key))?.[1]
  expect(row).toBeDefined()
  return {
    tier: /\btier: ([^;}]+?)\s*[;}]/.exec(row!)?.[1],
    note: /\bnote: ([^;}]+?)\s*[;}]/.exec(row!)?.[1],
  }
}

describe('a claim on a view column reaches every select position that reads the column', () => {
  it('generates without diagnostics', () => {
    expect(generated.diagnostics).toEqual([])
  })

  it('applies the value and the non-null to a direct read', () => {
    expect(tierAndNote('r|public|s18_subscriptions|id, tier, note')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
  })

  it('applies it to a column nested two embeds deep, and keeps an undeclared sibling as the catalog has it', () => {
    expect(
      tierAndNote('r|public|s18_accounts|id, s18_orgs(id, s18_subscriptions(id, tier, note))')
    ).toEqual({ tier: CLAIM, note: NOTE })
    expect(
      tierAndNote('r|public|s18_subscriptions|id, s18_orgs(id, s18_subscriptions(tier))').tier
    ).toBe(CLAIM)
  })

  it('applies it to an inner embed and to a to-one embed', () => {
    expect(tierAndNote('r|public|s18_orgs|id, s18_subscriptions!inner(tier, note)')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
    expect(tierAndNote('r|public|s18_invoices|id, s18_subscriptions(tier, note)')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
  })

  it('applies it to the rows of a computed relationship that reads the view, many and to-one, at any depth', () => {
    expect(tierAndNote('r|public|s18_orgs|id, s18_orgs_subscriptions(id, tier, note)')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
    expect(tierAndNote('r|public|s18_orgs|id, s18_orgs_latest(id, tier, note)')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
    expect(
      tierAndNote('r|public|s18_accounts|id, s18_orgs(id, s18_orgs_subscriptions(tier, note))').tier
    ).toBe(CLAIM)
  })

  it('applies it to the rows of an RPC that returns the view', () => {
    expect(tierAndNote('f|public|s18_all_subscriptions|id, tier, note')).toEqual({
      tier: CLAIM,
      note: NOTE,
    })
  })

  it('applies it to the operand of a filter on the nested path', () => {
    expect(
      entryOf(
        'r|public|s18_accounts|id, s18_orgs(id, s18_subscriptions(tier))|s18_orgs.s18_subscriptions.tier'
      )
    ).toContain(`type: ${CLAIM};`)
  })

  it('applies it to the operand of a filter on the rows of a computed relationship', () => {
    expect(
      entryOf('r|public|s18_orgs|id, s18_orgs_subscriptions(tier)|s18_orgs_subscriptions.tier')
    ).toContain(`type: ${CLAIM};`)
  })

  it('applies it to the Returns of a function that reads the view, with the null it keeps where the body adds one', () => {
    const returns = (name: string) => {
      const schema = generated.text.indexOf('\n    public: {\n      Tables: {')
      const start = generated.text.indexOf(
        `\n        ${name}: `,
        generated.text.indexOf('\n      Functions: {', schema)
      )
      expect(start).toBeGreaterThan(0)
      return shortened(generated.text.slice(start, generated.text.indexOf('SetofOptions', start)))
    }
    expect(returns('s18_all_subscriptions')).toContain(`tier: ${CLAIM}`)
    expect(returns('s18_all_subscriptions')).not.toContain(`${CLAIM} | null`)
    expect(returns('s18_orgs_bypassing_view')).toContain('tier: string | null')
  })

  it('applies it to an inner spread, whose rows are matched', () => {
    expect(
      tierAndNote('r|public|s18_invoices|id, ...s18_subscriptions!inner(tier, note)').tier
    ).toBe(CLAIM)
  })
})

describe('what the query itself adds is never removed by a claim', () => {
  it('keeps the null of a left spread whose parent has no match, for a foreign key and for a computed relationship', () => {
    expect(tierAndNote('r|public|s18_invoices|id, ...s18_subscriptions(tier, note)').tier).toBe(
      `${CLAIM} | null`
    )
    expect(tierAndNote('r|public|s18_orgs|id, ...s18_orgs_latest(tier, note)').tier).toBe(
      `${CLAIM} | null`
    )
  })

  it('keeps the null of a body that left-joins the view and matches no row', () => {
    expect(tierAndNote('r|public|s18_orgs|id, s18_orgs_unmatched(tier, note)').tier).toBe(
      `${CLAIM} | null`
    )
  })

  it('gives no claim to a body that reads the table below the view: its rows need not satisfy the view', () => {
    expect(tierAndNote('r|public|s18_orgs|id, s18_orgs_bypassing_view(tier, note)').tier).toBe(
      CATALOG_TIER
    )
  })
})
