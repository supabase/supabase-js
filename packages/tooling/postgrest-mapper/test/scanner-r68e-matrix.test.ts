import {
  argumentKeys,
  classify,
  discover,
  discoverStrings,
  isUndefinedLiteral,
  objectKeys,
} from '../src/resolve'
import { probeOf } from './helpers'

// Round 68, the engine slice: the composition matrix of the shared discovery operations (choice, projection,
// construction, binding expansion). Every supported source shape is composed with every other at depth 2 over a leaf
// value, and the resolve-level readers (`discover`, `discoverStrings` with `alternativeStrings` for templates,
// `classify`, `argumentKeys`, `objectKeys`) are checked against the scope4 invariants: every recoverable candidate is
// found; held or lost local evidence is kept at a located cause; external opacity alone stays quiet; an independently
// unresolved value stays unresolved; no proof comes from discovery alone.

/** What a composed value is, by construction: the facts the invariants are read against. */
interface Facts {
  /** The strings discovery can recover */
  cands: string[]
  /** `undefined` is a candidate */
  absent: boolean
  /** A local object or array it is read out of is held */
  held: boolean
  /** A value the program writes is dropped */
  lost: boolean
  /** A computed key that may name more than it finds selected it */
  key: boolean
  /** A value nothing in the program shows contributes (a caller's default) */
  external: boolean
  /** An alternative resolves to no string */
  unresolved: boolean
  /** The frozen grammar proves it (`literal`) */
  proof: boolean
  /** It is written as a template, which is sent as a string whatever it holds (no hook, never `undefined`) */
  string: boolean
}

interface Built {
  module: string[]
  body: string[]
  params: string[]
  libs: Record<string, string[]>
  expr: string
  /** The expression reads a parameter: what wraps it is declared in the host function */
  inBody: boolean
  facts: Facts
}

const NONE: Facts = {
  cands: [],
  absent: false,
  held: false,
  lost: false,
  key: false,
  external: false,
  unresolved: false,
  proof: false,
  string: false,
}

const incomplete = (f: Facts): boolean => f.absent || f.lost || f.key || f.external || f.unresolved

/** `b` with `lines` declared where its expression can be read, and the new expression and facts. */
function wrap(
  b: Built,
  lines: string[],
  expr: string,
  facts: Partial<Facts>,
  extra: Partial<Built> = {}
): Built {
  return {
    ...b,
    module: b.inBody ? b.module : [...b.module, ...lines],
    body: b.inBody ? [...b.body, ...lines] : b.body,
    ...extra,
    libs: { ...b.libs, ...extra.libs },
    expr,
    facts: { ...b.facts, proof: false, string: false, ...facts },
  }
}

const LEAVES: Record<string, Built> = {
  literal: {
    module: [],
    body: [],
    params: [],
    libs: {},
    expr: "'c0'",
    inBody: false,
    facts: { ...NONE, cands: ['c0'], proof: true },
  },
  unresolved: {
    module: [],
    body: [],
    params: [],
    libs: {},
    expr: 'pick()',
    inBody: false,
    facts: { ...NONE, unresolved: true },
  },
}

type Shape = (b: Built, n: number) => Built | undefined

/**
 * The source shapes. A shape that does not apply to its inner value returns `undefined` (a parameter default of a body
 * declaration, a declared set or a namespace key of `undefined`).
 */
const SHAPES: Record<string, Shape> = {
  alias: (b, n) =>
    wrap(b, [`const a${n} = ${b.expr}`], `a${n}`, { proof: b.facts.proof, string: b.facts.string }),
  declared: (b, n) => {
    if (b.facts.absent) return undefined
    const set = [...b.facts.cands, `d${n}`]
    const type = set.map((c) => `'${c}'`).join(' | ')
    // the type bounds the value; the initializer is evidence of what holds it only
    return wrap(b, [`const d${n}: ${type} = ${b.expr}`], `d${n}`, {
      ...NONE,
      cands: set,
      held: b.facts.held,
    })
  },
  default: (b, n) => {
    if (b.inBody || b.facts.absent) return undefined
    return {
      ...b,
      params: [...b.params, `k${n}: string = ${b.expr}`],
      expr: `k${n}`,
      inBody: true,
      facts: { ...b.facts, external: true, proof: false },
    }
  },
  conditional: (b, n) =>
    wrap(b, [], `(flag ? ${b.expr} : 'q${n}')`, { cands: [...b.facts.cands, `q${n}`] }),
  'spread present': (b, n) =>
    // precision loss (scope4 §1 object construction, conf67 F5): a spread through a binding is no definite write, so
    // `o${n}` may be planned beside the value it writes
    wrap(
      b,
      [`const src${n} = { p: ${b.expr} }`, `const s${n} = { p: 'o${n}', ...src${n} }`],
      `s${n}.p`,
      {}
    ),
  'spread absent': (b, n) =>
    wrap(
      b,
      [`const src${n} = { other: 1 }`, `const s${n} = { p: ${b.expr}, ...src${n} }`],
      `s${n}.p`,
      {}
    ),
  'optional absent': (b, n) =>
    wrap(b, [`const o${n} = flag ? { p: ${b.expr} } : {}`], `o${n}.p`, { absent: true }),
  'optional nullish': (b, n) =>
    wrap(b, [`const o${n} = flag ? { p: ${b.expr} } : undefined`], `o${n}?.p`, {
      absent: true,
    }),
  template: (b) => {
    if (b.facts.absent) return undefined
    const cands = b.facts.cands.map((c) => `x${c}`)
    return wrap(b, [], `\`x\${${b.expr}}\``, {
      cands,
      unresolved: b.facts.unresolved,
      string: true,
    })
  },
  namespace: (b, n) => {
    if (b.facts.absent) return undefined
    const file = `ns${n}.ts`
    const exports = b.facts.cands.map((c) => `export const ${c} = 'n${c}'`)
    const partial = incomplete(b.facts)
    return wrap(
      b,
      [],
      `ns${n}[${b.expr}]`,
      {
        ...NONE,
        cands: b.facts.cands.map((c) => `n${c}`),
        held: b.facts.held,
        // conf67 F2: an incomplete key into a loaded namespace may select a value the program writes
        lost: b.facts.lost || partial,
        key: partial,
        unresolved: b.facts.cands.length === 0,
      },
      {
        module: [`import * as ns${n} from './ns${n}'`, ...b.module],
        libs: { [file]: exports.length > 0 ? exports : ['export {}'] },
      }
    )
  },
  // the default replaces a property a held object is written without: its absence chose the value (conf67 F1)
  'held default': (b, n) => {
    if (b.facts.absent) return undefined
    return wrap(
      b,
      [
        `const t${n}: { p?: unknown } = {}`,
        `touch(t${n})`,
        `const { p: e${n} = ${b.expr} } = t${n}`,
      ],
      `e${n}`,
      { held: true }
    )
  },
  'held object': (b, n) =>
    wrap(b, [`const h${n} = { p: ${b.expr} }`, `touch(h${n})`], `h${n}.p`, { held: true }),
  'held array': (b, n) =>
    wrap(b, [`const h${n} = [${b.expr}] as const`, `touch(h${n})`], `h${n}[0]`, { held: true }),
  unsourced: (b, n) =>
    wrap(b, [`let u${n} = ${b.expr}`, `u${n} = pick()`], `u${n}`, { lost: true }),
}

const PRELUDE = [
  'declare const flag: boolean',
  'declare function touch(x: unknown): void',
  'declare function pick(): string',
  'declare const base: { a: number }',
]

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

interface Case {
  name: string
  built: Built
}

function cases(): Case[] {
  const out: Case[] = []
  for (const [leaf, base] of Object.entries(LEAVES)) {
    for (const [inner, s1] of Object.entries(SHAPES)) {
      const one = s1(base, 1)
      if (!one) continue
      out.push({ name: `${inner}(${leaf})`, built: one })
      for (const [outer, s2] of Object.entries(SHAPES)) {
        const two = s2(one, 2)
        if (two) out.push({ name: `${outer}(${inner}(${leaf}))`, built: two })
      }
    }
  }
  return out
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

/** What an rpc argument object composed of whole-object shapes is, by construction (`argumentKeys`). */
interface ObjectFacts {
  /** The keys some alternative writes */
  cands: string[]
  /** The keys every alternative is proven to write: none other may be established */
  sure: string[]
  held: boolean
  lost: boolean
  /** An alternative may be any object (the coverage of an unknown argument is kept: `open`) */
  open: boolean
}

interface BuiltObject {
  module: string[]
  body: string[]
  params: string[]
  expr: string
  inBody: boolean
  facts: ObjectFacts
}

const OBJECT: BuiltObject = {
  module: [],
  body: [],
  params: [],
  expr: '{ a: 1, extra: 2 }',
  inBody: false,
  facts: { cands: ['a', 'extra'], sure: ['a', 'extra'], held: false, lost: false, open: false },
}

function wrapObject(
  b: BuiltObject,
  lines: string[],
  expr: string,
  facts: Partial<ObjectFacts>
): BuiltObject {
  return {
    ...b,
    module: b.inBody ? b.module : [...b.module, ...lines],
    body: b.inBody ? [...b.body, ...lines] : b.body,
    expr,
    facts: { ...b.facts, ...facts },
  }
}

const OBJECT_SHAPES: Record<string, (b: BuiltObject, n: number) => BuiltObject | undefined> = {
  alias: (b, n) => wrapObject(b, [`const w${n} = ${b.expr}`], `w${n}`, {}),
  conditional: (b, n) =>
    wrapObject(b, [], `(flag ? ${b.expr} : { a: ${n} })`, {
      cands: [...new Set([...b.facts.cands, 'a'])],
      sure: b.facts.sure.filter((k) => k === 'a'),
    }),
  // conf67 F4: an alternative that is no object literal establishes nothing
  'conditional opaque': (b) =>
    wrapObject(b, [], `(flag ? ${b.expr} : base)`, { sure: [], open: true }),
  default: (b, n) =>
    b.inBody
      ? undefined
      : {
          ...b,
          params: [...b.params, `w${n}: object = ${b.expr}`],
          expr: `w${n}`,
          inBody: true,
          facts: { ...b.facts, sure: [], open: true },
        },
  // precision loss (conf67 §6): no key a spread writes is established
  spread: (b) => wrapObject(b, [], `{ ...${b.expr} }`, { sure: [], open: true }),
  held: (b, n) =>
    wrapObject(b, [`const h${n} = ${b.expr}`, `touch(h${n})`], `h${n}`, { sure: [], held: true }),
  unsourced: (b, n) =>
    wrapObject(b, [`let u${n} = ${b.expr}`, `u${n} = base`], `u${n}`, { sure: [], lost: true }),
  'optional nullish': (b) =>
    wrapObject(b, [], `(flag ? ${b.expr} : undefined)`, { sure: [], open: true }),
}

function objectCases(): { name: string; built: BuiltObject }[] {
  const out: { name: string; built: BuiltObject }[] = []
  for (const [inner, s1] of Object.entries(OBJECT_SHAPES)) {
    const one = s1(OBJECT, 1)
    if (!one) continue
    out.push({ name: `${inner}(object)`, built: one })
    for (const [outer, s2] of Object.entries(OBJECT_SHAPES)) {
      const two = s2(one, 2)
      if (two) out.push({ name: `${outer}(${inner}(object))`, built: two })
    }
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
