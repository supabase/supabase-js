import {
  argumentKeys,
  classify,
  discover,
  discoverStrings,
  isUndefinedLiteral,
  objectKeys,
} from '../src/resolve'
import { probeOf } from './helpers'
import { incomplete, objectCases, PRELUDE, cases, type Built, type BuiltObject } from './matrix'

// Round 68, the engine slice: the composition matrix of the shared discovery operations (choice, projection,
// construction, binding expansion). Every supported source shape is composed with every other at depth 2 over a leaf
// value, and the resolve-level readers (`discover`, `discoverStrings` with `alternativeStrings` for templates,
// `classify`, `argumentKeys`, `objectKeys`) are checked against the scope4 invariants: every recoverable candidate is
// found; held or lost local evidence is kept at a located cause; external opacity alone stays quiet; an independently
// unresolved value stays unresolved; no proof comes from discovery alone.

function source(b: Built, use: (expr: string) => string): Record<string, string> {
  const probe = use(b.expr)
  const app = b.inBody
    ? [
        ...PRELUDE,
        ...b.module,
        `export function host(${b.params.join(', ')}) {`,
        ...b.body,
        probe,
        '}',
      ]
    : [...PRELUDE, ...b.module, probe]
  return {
    'app.ts': app.join('\n'),
    ...Object.fromEntries(Object.entries(b.libs).map(([f, lines]) => [f, lines.join('\n')])),
  }
}

const ALL = cases()

/**
 * The cases whose result the design accepts as a precision loss beside the invariants, each with its citation. Any other
 * failure is a defect of a shared operation.
 */
const ACCEPTED: Record<string, string> = {
  // scope4 §1 object construction, conf67 F5 direction ("keep earlier candidates wherever the spread's presence is
  // unproven"): the kept candidate `o<n>` names no export of the namespace, a lost value that warns (conservative)
  'namespace(spread present(literal))': 'conf67 F5 / scope4 §1: kept pre-spread candidate is lost',
  'namespace(spread present(unresolved))':
    'conf67 F5 / scope4 §1: kept pre-spread candidate is lost',
}

/** The invariants a value's discovery keeps (`Facts`), as the violations found. */
function stringViolations(b: Built): string[] {
  const { node, scope, access } = probeOf(source(b, (e) => `probe(${e})`))
  const f = b.facts
  const found = discover(node, scope)
  const strings = discoverStrings(node, scope)
  const grade = classify(node, scope, access, found).kind
  const out: string[] = []
  const missing = f.cands.filter((c) => !strings.values.includes(c))
  if (missing.length > 0) out.push(`candidates ${missing.join(',')} not recovered`)
  if (f.absent && !found.alternatives.some((a) => a.absent || isUndefinedLiteral(a.node, a.scope)))
    out.push('undefined not a candidate')
  if (f.held && grade !== 'changed') out.push(`held source graded ${grade}`)
  if (f.lost && !(strings.lost && strings.gaps.some((g) => g.kind === 'unsupported')))
    out.push('lost value not kept as a located loss')
  if (f.key && !strings.gaps.some((g) => g.key !== undefined))
    out.push('incomplete key not located')
  if (f.unresolved && !strings.gaps.some((g) => g.kind === 'unresolved'))
    out.push('unresolved alternative not located')
  if (!f.held && !f.lost && (grade === 'changed' || strings.lost))
    out.push(`quiet value graded ${grade}${strings.lost ? ', lost' : ''}`)
  if (incomplete(f) && strings.complete) out.push('incomplete value found complete')
  if (!incomplete(f) && !strings.complete) out.push('complete value found incomplete')
  if (grade === 'literal' && !f.proof) out.push('proof from discovery alone')
  if (f.proof && grade !== 'literal') out.push(`proven value graded ${grade}`)
  return out
}

/**
 * The rpc arguments a value composes: as a value (`{ a: 1, extra: V }`) and as a computed key (`{ a: 1, [V]: 2 }`), read by
 * `argumentKeys`, and the same objects spread (`objectKeys`).
 */
function argumentViolations(b: Built): string[] {
  const out: string[] = []
  const f = b.facts
  {
    const { node, scope, access } = probeOf(source(b, (e) => `probe({ a: 1, extra: ${e} })`))
    const sent = argumentKeys(node, scope, access)
    if (!sent.keys?.includes('extra') || !sent.keys.includes('a')) out.push('value: keys lost')
    else {
      if (sent.maybe.includes('a')) out.push('value: written key a unestablished')
      if (f.absent && !sent.maybe.includes('extra')) out.push('value: undefined value established')
    }
    // a template is sent as a string whatever it holds: its key is there, and no hook replaces it (`argumentKeys`)
    if ((f.held || f.lost) && !f.string && !sent.unstable)
      out.push('value: held or lost value stable')
  }
  if (!f.absent) {
    const { node, scope, access } = probeOf(source(b, (e) => `probe({ a: 1, [${e}]: 2 })`))
    const sent = argumentKeys(node, scope, access)
    if (sent.keys === null) out.push('key: keys unknown beside a written key')
    else {
      const missing = f.cands.filter((c) => !sent.keys!.includes(c))
      if (missing.length > 0) out.push(`key: candidates ${missing.join(',')} lost`)
      if (!sent.keys.includes('a')) out.push('key: written key a lost')
      const established = f.cands.filter((c) => !sent.maybe.includes(c))
      if (!f.proof && established.length > 0)
        out.push(`key: ${established.join(',')} established from discovery alone`)
      if (incomplete(f) && !(sent.open && (sent.guessed || sent.unstable)))
        out.push('key: incomplete key neither open nor located')
    }
    if (f.held && !sent.unstable) out.push('key: held key stable')
    const spread = probeOf(source(b, (e) => `probe({ ...{ [${e}]: 2 } })`))
    const keys = objectKeys(spread.node, spread.scope)
    const lostKeys = f.cands.filter((c) => !keys.keys.includes(c))
    if (lostKeys.length > 0) out.push(`spread: candidates ${lostKeys.join(',')} lost`)
    if (incomplete(f) && keys.complete) out.push('spread: incomplete key found complete')
  }
  return out
}

const OBJECTS = objectCases()

/** The rpc argument object invariants (`argumentKeys`), as the violations found. */
function objectViolations(b: BuiltObject): string[] {
  const app = b.inBody
    ? [
        ...PRELUDE,
        ...b.module,
        `export function host(${b.params.join(', ')}) {`,
        ...b.body,
        `probe(${b.expr})`,
        '}',
      ]
    : [...PRELUDE, ...b.module, `probe(${b.expr})`]
  const { node, scope, access } = probeOf({ 'app.ts': app.join('\n') })
  const f = b.facts
  const sent = argumentKeys(node, scope, access)
  const out: string[] = []
  if (sent.keys === null) return f.open ? [] : ['keys unknown']
  const missing = f.cands.filter((k) => !sent.keys!.includes(k))
  if (missing.length > 0) out.push(`candidates ${missing.join(',')} lost`)
  const established = sent.keys.filter((k) => !sent.maybe.includes(k) && !f.sure.includes(k))
  if (established.length > 0) out.push(`${established.join(',')} established without proof`)
  if ((f.held || f.lost) && !sent.unstable) out.push('held or lost object stable')
  if (f.open && !sent.open) out.push('unknown alternative not open')
  return out
}

describe('the composition matrix of discovery (resolve level)', () => {
  it('composes every shape at depth 2', () => {
    expect(ALL.length).toBeGreaterThan(300)
    expect(OBJECTS.length).toBeGreaterThan(50)
  })

  it.each(OBJECTS.map((c) => [c.name, c] as const))(
    'keeps the rpc argument object invariants: %s',
    (name, c) => {
      const v = objectViolations(c.built)
      if (ACCEPTED[name]) return
      expect(v).toEqual([])
    }
  )

  describe.each(ALL.map((c) => [c.name, c] as const))('%s', (name, c) => {
    it('keeps the string invariants', () => {
      const v = stringViolations(c.built)
      if (ACCEPTED[name]) return
      expect(v).toEqual([])
    })

    it('keeps the argument invariants', () => {
      const v = argumentViolations(c.built)
      if (ACCEPTED[name]) return
      expect(v).toEqual([])
    })
  })
})
