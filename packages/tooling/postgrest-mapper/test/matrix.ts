// The source shapes of the round-68 composition matrices (scanner-r68e-matrix, scanner-r68r-matrix): every supported
// source shape composed with every other at depth 2 over a leaf value, with the facts each composed value has by
// construction. Both matrices read the same shapes (codex/d1-freeze.md: the acceptance criterion of scanner discovery).

/** What a composed value is, by construction: the facts the invariants are read against. */
export interface Facts {
  /** The strings discovery can recover */
  cands: string[]
  /** The strings a stated precision loss may plan beside them (a value a spread may overwrite, `spread present`) */
  kept: string[]
  /** `undefined` is a candidate */
  absent: boolean
  /** A local object or array it is read out of is held */
  held: boolean
  /** A value the program writes is dropped */
  lost: boolean
  /** A computed key that may name more than it finds selected it */
  key: boolean
  /** A namespace key that names several exports selected it */
  several: boolean
  /** A value nothing in the program shows contributes (a caller's default) */
  external: boolean
  /** An alternative resolves to no string */
  unresolved: boolean
  /**
   * An alternative resolves to no string independently of any other cause (no incomplete key or declared set accounts
   * for it): the reader's unresolved failure is kept (scope4 §4 trap 4)
   */
  failing: boolean
  /** The frozen grammar proves it (`literal`) */
  proof: boolean
  /** It is written as a template, which is sent as a string whatever it holds (no hook, never `undefined`) */
  string: boolean
}

export interface Built {
  module: string[]
  body: string[]
  params: string[]
  libs: Record<string, string[]>
  expr: string
  /** The expression reads a parameter: what wraps it is declared in the host function */
  inBody: boolean
  facts: Facts
}

export const NONE: Facts = {
  cands: [],
  kept: [],
  absent: false,
  held: false,
  lost: false,
  key: false,
  several: false,
  external: false,
  unresolved: false,
  failing: false,
  proof: false,
  string: false,
}

export const incomplete = (f: Facts): boolean =>
  f.absent || f.lost || f.key || f.external || f.unresolved

/** `b` with `lines` declared where its expression can be read, and the new expression and facts. */
export function wrap(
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

export const LEAVES: Record<string, Built> = {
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
    facts: { ...NONE, unresolved: true, failing: true },
  },
}

export type Shape = (b: Built, n: number) => Built | undefined

/**
 * The source shapes. A shape that does not apply to its inner value returns `undefined` (a parameter default of a body
 * declaration, a declared set or a namespace key of `undefined`).
 */
export const SHAPES: Record<string, Shape> = {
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
      { kept: [...b.facts.kept, `o${n}`] }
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
    const kept = b.facts.kept.map((c) => `x${c}`)
    return wrap(b, [], `\`x\${${b.expr}}\``, {
      cands,
      kept,
      unresolved: b.facts.unresolved,
      string: true,
    })
  },
  namespace: (b, n) => {
    if (b.facts.absent) return undefined
    const file = `ns${n}.ts`
    const written = b.facts.cands.map((c) => `export const ${c} = 'n${c}'`)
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
        several: b.facts.cands.length > 1,
        unresolved: b.facts.cands.length === 0,
      },
      {
        module: [`import * as ns${n} from './ns${n}'`, ...b.module],
        libs: { [file]: written.length > 0 ? written : ['export {}'] },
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

export const PRELUDE = [
  'declare const flag: boolean',
  'declare function touch(x: unknown): void',
  'declare function pick(): string',
  'declare const base: { a: number }',
]

export interface Case {
  name: string
  built: Built
}

export function cases(): Case[] {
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

/** What an rpc argument object composed of whole-object shapes is, by construction (`argumentKeys`). */
export interface ObjectFacts {
  /** The keys some alternative writes */
  cands: string[]
  /** The keys every alternative is proven to write: none other may be established */
  sure: string[]
  held: boolean
  lost: boolean
  /** An alternative may be any object (the coverage of an unknown argument is kept: `open`) */
  open: boolean
}

export interface BuiltObject {
  module: string[]
  body: string[]
  params: string[]
  expr: string
  inBody: boolean
  facts: ObjectFacts
}

export const OBJECT: BuiltObject = {
  module: [],
  body: [],
  params: [],
  expr: '{ a: 1, extra: 2 }',
  inBody: false,
  facts: { cands: ['a', 'extra'], sure: ['a', 'extra'], held: false, lost: false, open: false },
}

export function wrapObject(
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

export const OBJECT_SHAPES: Record<string, (b: BuiltObject, n: number) => BuiltObject | undefined> =
  {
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

export function objectCases(): { name: string; built: BuiltObject }[] {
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
