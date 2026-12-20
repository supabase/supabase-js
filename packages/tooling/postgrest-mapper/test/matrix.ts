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
  /** An alternative is an object or an array, no string: the string facts other than `cands` do not apply to it */
  container: boolean
  /** An alternative is a serialization hook (`toJSON` returning `undefined`): the key that holds it is dropped */
  hook: boolean
  /**
   * The value is a property only a spread through a binding writes: an absence is kept for presence (the write is no
   * proof), never for the strings (`Alternative.unproven`, conf69 F2)
   */
  unproven: boolean
  /**
   * The calls (by callee) whose value resolves to no string independently: each keeps an `unresolved` gap located at
   * it, whatever else a template holds (scope4 §4 trap 4, conf69 F8)
   */
  calls: string[]
  /**
   * A name the value genuinely selects names no export (`namespace missing`): an `unsupported` gap at the member, with no
   * key and no binding, which no warning explains: the reader's unresolved failure is kept (scope4 §4 trap 4, conf71 F9)
   */
  missing: boolean
  /**
   * The serialized presence of the value is established, read from the way it is written (`presence`): a primitive
   * literal, an alias of one, a container, a template, an export or a direct member the grammar proves, or a member of a
   * held object written so (the historical answer of a held literal member, conf71 §3: scanner-r34a, scanner-r38v,
   * generate-coverage-r45v). Anything else may be absent from the body: a conditional, a name, a parameter, a default, an
   * alias of a direct member, the element of a held array, a value a spread or a computed key writes (conf71 F10,
   * encoded by the shape, never read back from the implementation's `maybe`)
   */
  present: boolean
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
  container: false,
  hook: false,
  unproven: false,
  calls: [],
  missing: false,
  present: false,
}

export const incomplete = (f: Facts): boolean =>
  f.absent || f.lost || f.key || f.external || f.unresolved || f.missing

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
    facts: { ...b.facts, proof: false, string: false, present: false, ...facts },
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
    facts: { ...NONE, cands: ['c0'], proof: true, present: true },
  },
  unresolved: {
    module: [],
    body: [],
    params: [],
    libs: {},
    expr: 'pick()',
    inBody: false,
    facts: { ...NONE, unresolved: true, failing: true, calls: ['pick'] },
  },
}

const leaf = (expr: string, facts: Partial<Facts>): Built => ({
  module: [],
  body: [],
  params: [],
  libs: {},
  expr,
  inBody: false,
  facts: { ...NONE, ...facts },
})

/**
 * The leaves the engine matrix adds (conf69 §3, F1, F4): a canonical index, which a written array reads; a container,
 * which the grammar proves (plain data written in place); a hook-bearing object, which the serialization drops.
 */
export const ENGINE_LEAVES: Record<string, Built> = {
  ...LEAVES,
  index: leaf("'0'", { cands: ['0'], proof: true, present: true }),
  container: leaf('{ n: 1 }', { container: true, proof: true, present: true }),
  hook: leaf('{ toJSON() { return undefined } }', { container: true, hook: true }),
}

/** Whether a string is a canonical array index (`'0'`, not `'00'` or `'q1'`): an element a written array holds. */
const isIndex = (c: string): boolean => String(Number(c)) === c && Number.isInteger(Number(c))

export type Shape = (b: Built, n: number) => Built | undefined

/**
 * The source shapes. A shape that does not apply to its inner value returns `undefined` (a parameter default of a body
 * declaration, a declared set or a namespace key of `undefined`).
 */
export const SHAPES: Record<string, Shape> = {
  // the grammar proves a direct member (b) where it is read only: the alias of one is no proof
  alias: (b, n) => {
    const proof = b.facts.proof && !b.expr.endsWith(']')
    return wrap(b, [`const a${n} = ${b.expr}`], `a${n}`, {
      proof,
      string: b.facts.string,
      // an alias of a value is sent as the value is (`presence`: an alias of a literal is one), unless the proof it loses
      // is what established it: the member an alias of a direct member reads may be either
      present: b.facts.present && (proof || !b.facts.proof),
    })
  },
  declared: (b, n) => {
    if (b.facts.absent || b.facts.container) return undefined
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
      params: [...b.params, `k${n}: ${b.facts.container ? 'object' : 'string'} = ${b.expr}`],
      expr: `k${n}`,
      inBody: true,
      facts: { ...b.facts, external: true, proof: false, present: false },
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
    if (b.facts.absent || b.facts.container) return undefined
    const cands = b.facts.cands.map((c) => `x${c}`)
    const kept = b.facts.kept.map((c) => `x${c}`)
    return wrap(b, [], `\`x\${${b.expr}}\``, {
      cands,
      kept,
      unresolved: b.facts.unresolved,
      string: true,
      unproven: false,
      present: true,
    })
  },
  namespace: (b, n) => {
    if (b.facts.absent || b.facts.container) return undefined
    if (![...b.facts.cands, ...b.facts.kept].every((c) => /^[A-Za-z_$][\w$]*$/.test(c)))
      return undefined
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
        // conf67 F2: an incomplete key into a loaded namespace may select a value the program writes. Precision loss
        // (conf69 F9, conf67 F5, scope4 §1 object construction): a kept pre-spread name (`spread present`) names no
        // export, a value the program may write that is dropped: `lost`, and no alternative that resolves to no string
        lost: b.facts.lost || partial || b.facts.kept.length > 0,
        key: partial,
        several: b.facts.cands.length > 1,
        unresolved: b.facts.cands.length + b.facts.kept.length === 0,
        // an export the grammar follows (`followConst`, a proven key) is sent as it is written
        present: b.facts.proof,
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
  // a member of a held object the scanner reads is sent as it is written there: the held source warns (conf71 §3)
  'held object': (b, n) =>
    wrap(b, [`const h${n} = { p: ${b.expr} }`, `touch(h${n})`], `h${n}.p`, {
      held: true,
      present: b.facts.present,
    }),
  // precision loss: the element of a held array is not read as written (the presence rule follows a property, not an
  // index), so it may be either
  'held array': (b, n) =>
    wrap(b, [`const h${n} = [${b.expr}] as const`, `touch(h${n})`], `h${n}[0]`, { held: true }),
  unsourced: (b, n) =>
    wrap(b, [`let u${n} = ${b.expr}`, `u${n} = pick()`], `u${n}`, { lost: true }),
}

/** A computed key read out of a written literal (`array key`, `object key`): what it selects, by construction. */
const keyed = (b: Built, cands: string[]): Partial<Facts> => {
  const partial = incomplete(b.facts)
  return {
    ...NONE,
    cands,
    held: b.facts.held,
    // precision loss (`project`): what else an incomplete key names out of a literal is dropped, a value the program
    // writes there (`lost`, located at the key); the names it is found to hold are read all the same (conf69 F4)
    lost: b.facts.lost || partial,
    key: partial,
  }
}

/**
 * The shapes the engine matrix adds (conf69 F1, F2, F4, F8): the member of a default a held object chose, a property only
 * a spread writes, the value as the computed key of a written array and of a written object, and the value beside an
 * independently unresolved one in a template, both orders.
 */
export const ENGINE_SHAPES: Record<string, Shape> = {
  ...SHAPES,
  // conf69 F1: the default is a container whose member is read; its absence chose the value all the same
  'held default member': (b, n) => {
    if (b.facts.absent) return undefined
    return wrap(
      b,
      [
        `const t${n}: { p?: { v: unknown } } = {}`,
        `touch(t${n})`,
        `const { p: e${n} = { v: ${b.expr} } } = t${n}`,
      ],
      `e${n}.v`,
      { held: true }
    )
  },
  // conf69 F2: the spread alone writes the property (no proof: a spread through a binding is no definite write). Precision
  // loss (scope4 §1 object construction): the absence is kept for presence, never as an unresolved string
  'spread only': (b, n) =>
    wrap(b, [`const src${n} = { p: ${b.expr} }`, `const s${n} = { ...src${n} }`], `s${n}.p`, {
      unproven: true,
    }),
  // conf71 F2: a computed key found to name the property alone writes it, copied by a spread: no proof (a computed key is
  // no definite write), so its absence is unproven, as that of a spread that writes it (precision loss, `spread only`)
  'computed spread': (b, n) =>
    wrap(
      b,
      [
        `const y${n} = 'p'`,
        `const src${n} = { [y${n}]: ${b.expr} }`,
        `const s${n} = { ...src${n} }`,
      ],
      `s${n}.p`,
      { unproven: true }
    ),
  // conf71 F9: a computed key found to name the property alone, over a written value: no proof, so the value before it is
  // kept beside it (precision loss, as `spread present`: `o${n}` may be planned beside the value the key writes)
  'computed present': (b, n) =>
    wrap(b, [`const y${n} = 'p'`, `const s${n} = { p: 'o${n}', [y${n}]: ${b.expr} }`], `s${n}.p`, {
      kept: [...b.facts.kept, `o${n}`],
    }),
  // r73 (conf71 F9): the spread source is itself a computed-key object: the value before the spread is kept beside what
  // the key writes, as for `spread present` (precision loss: `o${n}` may be planned beside it), whatever absence the
  // source leaves unproven
  'spread present computed': (b, n) =>
    wrap(
      b,
      [
        `const y${n} = 'p'`,
        `const src${n} = { [y${n}]: ${b.expr} }`,
        `const s${n} = { p: 'o${n}', ...src${n} }`,
      ],
      `s${n}.p`,
      { kept: [...b.facts.kept, `o${n}`] }
    ),
  // r73 (conf71 F9): the spread source is a spread-only object (it writes the property by a spread alone), kept the same way
  'spread present spread-only': (b, n) =>
    wrap(
      b,
      [
        `const w${n} = { p: ${b.expr} }`,
        `const src${n} = { ...w${n} }`,
        `const s${n} = { p: 'o${n}', ...src${n} }`,
      ],
      `s${n}.p`,
      { kept: [...b.facts.kept, `o${n}`] }
    ),
  // r73: the element of an array that something else holds and nothing written fills (`push`): it reads `undefined`, and
  // what holds the array may put a container there. Container leaves only: its warning is that of the held evidence
  'held element': (b, n) => {
    if (!b.facts.container) return undefined
    return wrap(b, [`const he${n}: unknown[] = []`, `he${n}.push(${b.expr})`], `he${n}[0]`, {
      ...NONE,
      container: true,
      absent: true,
      held: true,
    })
  },
  // r73: the same of a member read at a literal key out of an object that something else holds
  'held member element': (b, n) => {
    if (!b.facts.container) return undefined
    return wrap(
      b,
      [`const hm${n}: Record<string, unknown> = {}`, `hm${n}['p'] = ${b.expr}`],
      `hm${n}['p']`,
      { ...NONE, container: true, absent: true, held: true }
    )
  },
  // conf71 F9: a namespace key whose last candidate names no export: a genuinely selected name that does not resolve,
  // which keeps the reader's failure beside the names that do (and beside a kept name, which is a located loss)
  'namespace missing': (b, n) => {
    if (b.facts.absent || b.facts.container || b.facts.cands.length === 0) return undefined
    if (![...b.facts.cands, ...b.facts.kept].every((c) => /^[A-Za-z_$][\w$]*$/.test(c)))
      return undefined
    const shown = b.facts.cands.slice(0, -1)
    const written = shown.map((c) => `export const ${c} = 'n${c}'`)
    const partial = incomplete(b.facts)
    return wrap(
      b,
      [],
      `nm${n}[${b.expr}]`,
      {
        ...NONE,
        cands: shown.map((c) => `n${c}`),
        held: b.facts.held,
        lost: b.facts.lost || partial || b.facts.kept.length > 0,
        key: partial,
        several: shown.length > 1,
        missing: true,
        failing: true,
      },
      {
        module: [`import * as nm${n} from './nm${n}'`, ...b.module],
        libs: { [`nm${n}.ts`]: written.length > 0 ? written : ['export {}'] },
      }
    )
  },
  // conf69 F4: the value is the index a written tuple is read at
  'array key': (b, n) => {
    const names = [...b.facts.cands, ...b.facts.kept]
    if (b.facts.absent || b.facts.container || !names.every(isIndex)) return undefined
    const size = Math.max(0, ...names.map(Number)) + 1
    const elements = Array.from({ length: size }, (_, i) => `'r${i}'`)
    return wrap(
      b,
      [`const r${n} = [${elements.join(', ')}] as const`],
      `r${n}[${b.expr}]`,
      keyed(
        b,
        b.facts.cands.map((c) => `r${c}`)
      ),
      {}
    )
  },
  // the value is the key a written object is read at; a kept name names a property of its own
  'object key': (b, n) => {
    if (b.facts.absent || b.facts.container) return undefined
    const names = [...b.facts.cands, ...b.facts.kept]
    const props = names.length > 0 ? names.map((c) => `'${c}': 'r${c}'`) : ["other: 'r'"]
    return wrap(b, [`const r${n} = { ${props.join(', ')} }`], `r${n}[${b.expr}]`, {
      ...keyed(
        b,
        b.facts.cands.map((c) => `r${c}`)
      ),
      kept: b.facts.kept.map((c) => `r${c}`),
      // the grammar's direct member (b): a property of a written object read at a literal key, sent as written there
      proof: /^'[^']*'$/.test(b.expr),
      present: /^'[^']*'$/.test(b.expr),
    })
  },
  // conf69 F8: a template of several substitutions, one independently unresolved, in both orders
  'template pair': (b) => pair(b, (e) => `\`\${${e}},\${other()}\``),
  'pair template': (b) => pair(b, (e) => `\`\${other()},\${${e}}\``),
}

/** `b` beside `other()` in a template: no string is made, and every cause of both is kept. */
function pair(b: Built, template: (expr: string) => string): Built | undefined {
  if (b.facts.absent || b.facts.container) return undefined
  return wrap(b, [], template(b.expr), {
    cands: [],
    kept: [],
    unresolved: true,
    failing: true,
    calls: [...b.facts.calls, 'other'],
    string: true,
    unproven: false,
    present: true,
  })
}

export const PRELUDE = [
  'declare const flag: boolean',
  'declare function touch(x: unknown): void',
  'declare function pick(): string',
  'declare function other(): string',
  'declare const base: { a: number }',
]

export interface Case {
  name: string
  built: Built
}

/** Every shape composed with every other at depth 2 over each leaf (the reader matrix reads the round-68 set). */
export function cases(
  leaves: Record<string, Built> = LEAVES,
  shapes: Record<string, Shape> = SHAPES
): Case[] {
  const out: Case[] = []
  for (const [leaf, base] of Object.entries(leaves)) {
    for (const [inner, s1] of Object.entries(shapes)) {
      const one = s1(base, 1)
      if (!one) continue
      out.push({ name: `${inner}(${leaf})`, built: one })
      for (const [outer, s2] of Object.entries(shapes)) {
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
  /** An alternative is the empty object, which sends no key (conf69 F3: the reader matrix's `conditional empty`) */
  empty?: boolean
  /**
   * An alternative is no object the program writes (an opaque value, a caller's default, `undefined`): keys of its own
   * the scanner does not see, whatever holds or loses the object (the reader matrix's `match`)
   */
  opaque?: boolean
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

export type ObjectShape = (b: BuiltObject, n: number) => BuiltObject | undefined

export const OBJECT_SHAPES: Record<string, ObjectShape> = {
  alias: (b, n) => wrapObject(b, [`const w${n} = ${b.expr}`], `w${n}`, {}),
  conditional: (b, n) =>
    wrapObject(b, [], `(flag ? ${b.expr} : { a: ${n} })`, {
      cands: [...new Set([...b.facts.cands, 'a'])],
      sure: b.facts.sure.filter((k) => k === 'a'),
    }),
  // conf67 F4: an alternative that is no object literal establishes nothing
  'conditional opaque': (b) =>
    wrapObject(b, [], `(flag ? ${b.expr} : base)`, { sure: [], open: true, opaque: true }),
  default: (b, n) =>
    b.inBody
      ? undefined
      : {
          ...b,
          params: [...b.params, `w${n}: object = ${b.expr}`],
          expr: `w${n}`,
          inBody: true,
          facts: { ...b.facts, sure: [], open: true, opaque: true },
        },
  // precision loss (conf67 §6): no key a spread writes is established
  spread: (b) => wrapObject(b, [], `{ ...${b.expr} }`, { sure: [], open: true }),
  held: (b, n) =>
    wrapObject(b, [`const h${n} = ${b.expr}`, `touch(h${n})`], `h${n}`, { sure: [], held: true }),
  // the object assigned is dropped, and may be any object: its coverage is kept (conf69 F10)
  unsourced: (b, n) =>
    wrapObject(b, [`let u${n} = ${b.expr}`, `u${n} = base`], `u${n}`, {
      sure: [],
      lost: true,
      open: true,
    }),
  'optional nullish': (b) =>
    wrapObject(b, [], `(flag ? ${b.expr} : undefined)`, { sure: [], open: true, opaque: true }),
}

export function objectCases(
  shapes: Record<string, ObjectShape> = OBJECT_SHAPES
): { name: string; built: BuiltObject }[] {
  const out: { name: string; built: BuiltObject }[] = []
  for (const [inner, s1] of Object.entries(shapes)) {
    const one = s1(OBJECT, 1)
    if (!one) continue
    out.push({ name: `${inner}(object)`, built: one })
    for (const [outer, s2] of Object.entries(shapes)) {
      const two = s2(one, 2)
      if (two) out.push({ name: `${outer}(${inner}(object))`, built: two })
    }
  }
  return out
}
