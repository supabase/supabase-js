import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 58 (explain).
// - F8: the presence of an explain `format` needs the same evidence as its absence (a container whose keys are all
//   written): a computed key that a widened member names, or one that arrives through a spread, is a string index signature
//   in the consumer's type that a spread with an explicit property drops, so the consumer types text where the SDK reads
//   the format.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const explain = (setup: string[], options = 'opts') =>
  scan(
    [
      'declare const supabase: any',
      ...setup,
      'async function load() {',
      `  return await supabase.from('users').select('username').explain(${options}).throwOnError()`,
      '}',
    ].join('\n')
  )

describe('F8: a present explain format that a computed key names', () => {
  it('warns at a format that a spread hides behind an explicit property (the witness)', () => {
    const setup = [
      "const field = { name: 'format' }",
      "const inner = { [field.name]: 'json' } as const",
      'const opts = { analyze: true, ...inner }',
    ]
    const r = explain(setup)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3 + setup.length])
  })

  it.each([
    [
      'a computed key a widened member names',
      ["const field = { name: 'format' }", "const opts = { [field.name]: 'json' } as const"],
    ],
    ['a computed key a constant names', ["const key = 'format'", "const opts = { [key]: 'json' }"]],
  ])('warns at %s', (_what, setup) => {
    expect(escaped(explain(setup))).toHaveLength(1)
  })

  it.each([
    ['a written format', ["const opts = { analyze: true, format: 'json' as const }"]],
    ['an inline computed format', ["const opts = { analyze: true, ['format']: 'json' as const }"]],
    [
      'a spread of a written container',
      ["const inner = { format: 'json' as const }", 'const opts = { analyze: true, ...inner }'],
    ],
  ])('stays quiet for %s (control)', (_what, setup) => {
    expect(escaped(explain(setup))).toEqual([])
  })
})
