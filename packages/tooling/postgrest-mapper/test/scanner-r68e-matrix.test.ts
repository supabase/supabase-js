import type { Node } from '../src/ast'
import {
  argumentKeys,
  classify,
  discover,
  discoverStrings,
  isUndefinedLiteral,
  objectKeys,
} from '../src/resolve'
import { probeOf } from './helpers'
import {
  ENGINE_LEAVES,
  ENGINE_SHAPES,
  incomplete,
  objectCases,
  PRELUDE,
  cases,
  type Built,
  type BuiltObject,
  type Facts,
} from './matrix'

// Round 68, the engine slice: the composition matrix of the shared discovery operations (choice, projection,
// construction, binding expansion). Every supported source shape is composed with every other at depth 2 over a leaf
// value, and the resolve-level readers (`discover`, `discoverStrings` with `alternativeStrings` for templates,
// `classify`, `argumentKeys`, `objectKeys`) are checked against the scope4 invariants: every recoverable candidate is
// found; held or lost local evidence is kept at a located cause; external opacity alone stays quiet; an independently
// unresolved value stays unresolved; no proof comes from discovery alone.
// Round 70 (conf69 F1, F2, F4, F8-F10, F13): container and hook-bearing leaves, the member of a held default, a property
// only a spread writes, computed keys into written arrays and objects, templates of several substitutions, the finite
// rpc interval asserted on its own, and no row exempt: a precision loss is a fact of the row (`./matrix`).
// Round 72 (conf71 F2, F9, F10): a computed key that writes the property alone and over a written value, a namespace key
// that genuinely selects a missing export, and the serialized presence of each value encoded by its shape.
// Round 73 (the close-out of round 72): a name kept before a spread of a computed-key or spread-only object, and the
// element or member of a held container read as written.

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

const ALL = cases(ENGINE_LEAVES, ENGINE_SHAPES)

/** Whether `node` is a call of `callee` (`other()`), the cause an `unresolved` gap is located at. */
const isCall = (node: Node, callee: string): boolean =>
  node.type === 'CallExpression' && (node.callee as Node).name === callee

/**
 * A name that is no export, read at the namespace member (`exported`) of a `namespace missing` shape (its `nm` import):
 * no key and no binding explains it.
 */
const isMissingExport = (g: { node: Node; key?: unknown; binding?: unknown }): boolean =>
  g.node.type === 'MemberExpression' &&
  g.key === undefined &&
  g.binding === undefined &&
  ((g.node.object as Node).name ?? '').startsWith('nm')

/** Whether discovery leaves a value the program shows incomplete: a container is no string, which says nothing. */
const discoveryIncomplete = (f: Facts): boolean => f.lost || f.key || f.external || f.unresolved

/** The invariants a value's discovery keeps (`Facts`), as the violations found. */
function stringViolations(b: Built): string[] {
  const { node, scope, access } = probeOf(source(b, (e) => `probe(${e})`))
  const f = b.facts
  const found = discover(node, scope)
  const strings = discoverStrings(node, scope)
  const grade = classify(node, scope, access, found).kind
  const out: string[] = []
  const missing = [...f.cands, ...f.kept].filter((c) => !strings.values.includes(c))
  if (missing.length > 0) out.push(`candidates ${missing.join(',')} not recovered`)
  // the strings are the candidates, and those a stated precision loss keeps beside them (`kept`): nothing else
  const extra = strings.values.filter((v) => !f.cands.includes(v) && !f.kept.includes(v))
  if (extra.length > 0) out.push(`strings ${extra.join(',')} invented`)
  const absent = found.alternatives.some((a) => a.absent || isUndefinedLiteral(a.node, a.scope))
  if (f.absent && !absent) out.push('undefined not a candidate')
  if (!f.absent && !f.unproven && absent) out.push('undefined a candidate')
  const unproven = found.alternatives.some((a) => a.unproven === true)
  if (f.unproven && !unproven) out.push('absence of an unproven write not kept')
  if (!f.unproven && unproven) out.push('absence unproven')
  if (f.held && grade !== 'changed') out.push(`held source graded ${grade}`)
  // a selected name that names no export (conf71 F9): the `unsupported` gap at the namespace member, which no key and no
  // binding explains; it is the loss of no value the program writes
  const unsupported = strings.gaps.filter((g) => g.kind === 'unsupported')
  const dropped = unsupported.filter((g) => !isMissingExport(g))
  if (f.missing && unsupported.length === dropped.length) out.push('missing export not located')
  if (!f.missing && unsupported.length > dropped.length) out.push('export missing')
  if (f.lost && !(strings.lost && dropped.length > 0))
    out.push('lost value not kept as a located loss')
  if (!f.lost && (dropped.length > 0 || (strings.lost && !f.missing))) out.push('value lost')
  if (f.key && !strings.gaps.some((g) => g.key !== undefined))
    out.push('incomplete key not located')
  if (f.unresolved && !f.container && !strings.gaps.some((g) => g.kind === 'unresolved'))
    out.push('unresolved alternative not located')
  for (const callee of f.calls) {
    if (!strings.gaps.some((g) => g.kind === 'unresolved' && isCall(g.node, callee)))
      out.push(`unresolved ${callee}() not located`)
  }
  if (!f.held && !f.lost && (grade === 'changed' || (strings.lost && !f.missing)))
    out.push(`quiet value graded ${grade}${strings.lost ? ', lost' : ''}`)
  if (f.container) {
    // a container is no string: what discovery finds of it is complete where nothing the program shows is dropped
    if (discoveryIncomplete(f) && found.complete) out.push('incomplete value found complete')
    if (!discoveryIncomplete(f) && !found.complete) out.push('complete value found incomplete')
  } else {
    if (incomplete(f) && strings.complete) out.push('incomplete value found complete')
    if (!incomplete(f) && !strings.complete) out.push('complete value found incomplete')
  }
  if (grade === 'literal' && !f.proof) out.push('proof from discovery alone')
  if (f.proof && grade !== 'literal') out.push(`proven value graded ${grade}`)
  return out
}

/**
 * The rpc arguments a value composes: as a value (`{ a: 1, extra: V }`) and as a computed key (`{ a: 1, [V]: 2 }`), read by
 * `argumentKeys`, and the same objects spread (`objectKeys`). The finite interval is asserted on its own, whatever
 * unknown coverage is kept beside it (conf69 F10).
 */
function argumentViolations(b: Built): string[] {
  const out: string[] = []
  const f = b.facts
  {
    const { node, scope, access } = probeOf(source(b, (e) => `probe({ a: 1, extra: ${e} })`))
    const sent = argumentKeys(node, scope, access)
    if (sent.keys === null) out.push('value: keys unknown')
    else {
      if (sent.keys.join(',') !== 'a,extra') out.push(`value: keys ${sent.keys.join(',')}`)
      if (sent.maybe.includes('a')) out.push('value: written key a unestablished')
      if ((f.absent || f.unproven) && !sent.maybe.includes('extra'))
        out.push('value: undefined value established')
      // a hook drops the key from the body; a lost value may be one (`callable`), where it is no template
      if ((f.hook || (f.lost && !f.string)) && !sent.maybe.includes('extra'))
        out.push('value: hook or lost value established')
      // the serialized presence the value is written with, encoded per shape (`Facts.present`) and never read back
      // from `maybe` (conf71 F10)
      if (f.present && sent.maybe.includes('extra')) out.push('value: present value unestablished')
      if (!f.present && !sent.maybe.includes('extra'))
        out.push('value: value that may be absent established')
      if (sent.open) out.push('value: open beside written keys')
      // what every property is written to send: sure where no key may be absent
      const sends = f.present ? 'sure' : 'maybe'
      if (sent.sends !== sends) out.push(`value: sends ${sent.sends} (${sends} expected)`)
    }
    // a template is sent as a string whatever it holds: its key is there, and no hook replaces it (`argumentKeys`); a
    // name that is no export is no value the scanner sees, which may be a hook (`callable`)
    const warns = f.hook || ((f.held || f.lost || f.missing) && !f.string)
    if (warns && !sent.unstable) out.push('value: held, lost or hook value stable')
    if (!warns && sent.unstable) out.push('value: quiet value unstable')
  }
  if (!f.absent && !f.container) {
    const { node, scope, access } = probeOf(source(b, (e) => `probe({ a: 1, [${e}]: 2 })`))
    const sent = argumentKeys(node, scope, access)
    if (sent.keys === null) out.push('key: keys unknown beside a written key')
    else {
      const missing = f.cands.filter((c) => !sent.keys!.includes(c))
      if (missing.length > 0) out.push(`key: candidates ${missing.join(',')} lost`)
      if (!sent.keys.includes('a')) out.push('key: written key a lost')
      const extra = sent.keys.filter(
        (k) => k !== 'a' && !f.cands.includes(k) && !f.kept.includes(k)
      )
      if (extra.length > 0) out.push(`key: keys ${extra.join(',')} invented`)
      if (sent.maybe.includes('a')) out.push('key: written key a unestablished')
      const established = [...f.cands, ...f.kept].filter((c) => !sent.maybe.includes(c))
      if (!f.proof && established.length > 0)
        out.push(`key: ${established.join(',')} established from discovery alone`)
      if (f.proof && established.length !== f.cands.length)
        out.push('key: proven key unestablished')
      if (incomplete(f) && !(sent.open && (sent.guessed || sent.unstable)))
        out.push('key: incomplete key neither open nor located')
    }
    if (f.held && !sent.unstable) out.push('key: held key stable')
    const spread = probeOf(source(b, (e) => `probe({ ...{ [${e}]: 2 } })`))
    const keys = objectKeys(spread.node, spread.scope)
    const lostKeys = f.cands.filter((c) => !keys.keys.includes(c))
    if (lostKeys.length > 0) out.push(`spread: candidates ${lostKeys.join(',')} lost`)
    const invented = keys.keys.filter((k) => !f.cands.includes(k) && !f.kept.includes(k))
    if (invented.length > 0) out.push(`spread: keys ${invented.join(',')} invented`)
    if (incomplete(f) && keys.complete) out.push('spread: incomplete key found complete')
    if (!incomplete(f) && !keys.complete) out.push('spread: complete key found incomplete')
  }
  return out
}

const OBJECTS = objectCases()

/**
 * The rpc argument object invariants (`argumentKeys`), as the violations found: the finite interval (its candidates, the
 * keys established and no other) is asserted whatever unknown coverage is kept beside it (`open`, conf69 F10).
 */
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
  if (sent.keys === null) return ['finite interval replaced by unknown keys']
  const missing = f.cands.filter((k) => !sent.keys!.includes(k))
  if (missing.length > 0) out.push(`candidates ${missing.join(',')} lost`)
  const extra = sent.keys.filter((k) => !f.cands.includes(k))
  if (extra.length > 0) out.push(`keys ${extra.join(',')} invented`)
  const established = sent.keys.filter((k) => !sent.maybe.includes(k))
  const unproven = established.filter((k) => !f.sure.includes(k))
  if (unproven.length > 0) out.push(`${unproven.join(',')} established without proof`)
  const unestablished = f.sure.filter((k) => !established.includes(k))
  if (unestablished.length > 0) out.push(`${unestablished.join(',')} proven but unestablished`)
  const warns = f.held || f.lost || f.open
  if (warns && !sent.unstable) out.push('held, lost or open object stable')
  if (!warns && sent.unstable) out.push('quiet object unstable')
  if (f.open && !sent.open) out.push('unknown alternative not open')
  if (!f.open && sent.open) out.push('open without an unknown alternative')
  return out
}

describe('the composition matrix of discovery (resolve level)', () => {
  it('composes every shape at depth 2', () => {
    expect(ALL.length).toBeGreaterThan(1000)
    expect(OBJECTS.length).toBeGreaterThan(50)
  })

  it.each(OBJECTS.map((c) => [c.name, c] as const))(
    'keeps the rpc argument object invariants: %s',
    (_, c) => {
      expect(objectViolations(c.built)).toEqual([])
    }
  )

  describe.each(ALL.map((c) => [c.name, c] as const))('%s', (_, c) => {
    it('keeps the string invariants', () => {
      expect(stringViolations(c.built)).toEqual([])
    })

    it('keeps the argument invariants', () => {
      expect(argumentViolations(c.built)).toEqual([])
    })
  })

  // conf69 F13: the lower bound of twenty thousand object alternatives is no quadratic membership test
  it('reads a loop over twenty thousand distinct object literals', () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => `{ a: ${i} }`).join(', ')
    const { node, scope, access } = probeOf({
      'app.ts': `for (const row of [${rows}]) probe(row)`,
    })
    const sent = argumentKeys(node, scope, access)
    expect(sent.keys).toEqual(['a'])
    expect(sent.maybe).toEqual(['a'])
    expect(sent.unstable).toBeUndefined()
  })
})
