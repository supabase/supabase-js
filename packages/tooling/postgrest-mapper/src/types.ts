import type { ModuleGraph } from './modules'

/** A file to scan. `fileName` picks the dialect (`.ts`, `.tsx`, `.js`, `.jsx`, …) and labels locations. */
export interface SourceFile {
  fileName: string
  sourceText: string
}

export interface ScanOptions {
  /**
   * The schemas the API exposes (`db-schemas`). When given, a chain without a resolvable `.schema()` is reported
   * with this list instead of `'exposed'`. The scanner never reads the schema cache: which of these schemas
   * actually has the relation is for the planning step to decide.
   */
  exposedSchemas?: readonly string[]
  /**
   * The schema of a chain that never calls `.schema()` (the client's `db.schema`). A chain whose `.schema()` argument
   * does not resolve is not in it: it could be in any exposed schema.
   */
  defaultSchema?: string
  /**
   * The modules the scanned files import, resolved. Without it the scan resolves relative imports among the scanned
   * files only; the generator passes a graph that also followed `paths`, package `exports` and `imports`.
   */
  modules?: ModuleGraph
}

/** Where a call was found. `start` / `end` are UTF-16 offsets into the file's source text, as in TypeScript. */
export interface SourceLocation {
  fileName: string
  start: number
  end: number
  /** 1-based, of `start` */
  line: number
  /** 1-based, in UTF-16 code units, of `start` */
  column: number
}

/**
 * The schemas a chain is planned in. `'exposed'` means "every exposed schema (`db-schemas`) that has the relation":
 * the call has no resolvable `.schema()` and no `exposedSchemas` option was given. Otherwise the sorted list of
 * schema names: the resolved `.schema()` values, or `exposedSchemas`.
 */
export type SchemaScope = 'exposed' | string[]

/** The methods the runtime can send for an rpc call. */
export type RpcMethod = 'GET' | 'HEAD' | 'POST'

/** A relation read (`r`) or a mutation's representation (`w`). */
export interface RelationTarget {
  kind: 'r' | 'w'
  schemas: SchemaScope
  relation: string
}

/**
 * One planned shape of an rpc call: the function, the keys of its `args` that the request may carry (sorted; `[]` for
 * no arguments, a key whose value is `undefined` is not one: the SDK drops it from the request) or `null` when `args`
 * isn't an object literal, and the one method it is planned with. `maybe` (absent when empty; sorted) lists the `keys`
 * that may be absent as well, because the scanner does not see their value (a parameter, a call, a `let`) and it may be
 * `undefined`: the request carries every `keys` entry that is not in `maybe`, and any subset of the rest. A key written
 * with a value that cannot be `undefined` (an array, an object, a literal) is sent whether or not the scanner proves
 * the value, a member read out of an object literal that nothing else reads is sent where it is written as a literal
 * (`opts.p` of `{ p: 1 }`) and is a `maybe` key where it is not (a parameter, a member of a parameter), a function (a
 * method too: the serialization drops it) is a `maybe` key, and a key written as `undefined` is absent (the strict
 * consumer types it so), whatever holds the object: what holds a value never changes what the key is planned as, it only
 * adds the warning. They are the keys the object literal is written with: where something may change
 * the object, a value or a computed key of it before the request sends it (or its keys cannot be recovered), the
 * scanner warns (`escaped-builder`) and the keys stay a plan, not a proof of what is sent.
 */
export interface FunctionTarget {
  kind: 'f'
  schemas: SchemaScope
  function: string
  keys: string[] | null
  maybe?: string[]
  /** The planning treatments of the keys (`Sent.prior`) */
  prior?: KeyTreatment[]
  method: RpcMethod
}

/** A planning treatment of the keys of an rpc call: the keys it sends, fixed or varying, and those of them that vary */
export interface KeyTreatment {
  keys: string[]
  maybe: string[]
}

export type PlanTarget = RelationTarget | FunctionTarget

/**
 * `.select(q)` on a chain: plan `select` for `target`. `select` is the raw cooked string (what TypeScript infers
 * as the literal type), not whitespace-normalised: the type side keys on it as is, so whitespace variants are
 * separate requests, and the planned request must use the runtime's normalisation (the planning step's job).
 * `'*'` is the default select; it is recorded (every rpc call has one, which is what dispatches the call) but a bare
 * `*` on a relation needs no plan.
 */
export interface SelectRequest {
  target: PlanTarget
  select: string
  locations: SourceLocation[]
}

/**
 * A filter or modifier call on a chain whose select is `select` at that point of the chain (`'*'` before any
 * `.select()`, as the builder's state says).
 * - `via: 'column'`: `operand` is the cooked column of a filter (`channels.id`, `metadata->theme`, a plain column too:
 *   the scanner doesn't know the relation's columns, planning skips plain ones);
 * - `via: 'order'`: `operand` is the cooked column of an `.order()` (`channels(id)`, `metadata->theme`, a plain column
 *   too). It is a request of its own: an order column has another grammar than a filter column and is planned as an
 *   `order` parameter. With `table`, the call carried a single literal `{ referencedTable: t }` (or `foreignTable`):
 *   the column belongs to the embed `t` (a dotted path for a nested embed) and is planned as `t.order`. On an rpc or a
 *   mutation builder an embed's column is recorded only against an explicit select: before `.select()` the builder's
 *   select is `*`, which holds no embed;
 * - `via: 'referencedTable'`: the call carried `{ referencedTable: t }` and `operand` is `@t`. The column of such a
 *   `.filter()` belongs to the embed `t`, so it isn't recorded; nor is that of an `.order()` unless `t` is the only
 *   table the option can name (see `via: 'order'`).
 */
export interface OperandRequest {
  target: PlanTarget
  select: string
  operand: string
  via: 'column' | 'order' | 'referencedTable'
  /** the embed an `via: 'order'` column belongs to, when the call names exactly one */
  table?: string
  locations: SourceLocation[]
}

/**
 * A resolved select the scanner couldn't connect to a relation or function (a builder passed across functions,
 * `from()` with a non-literal argument), paired with a relation or function the same file names. The planning step
 * plans every pair, at most 64 per file (`FALLBACK_PAIR_LIMIT`). Bare `*` selects are never paired.
 */
export interface FallbackPair {
  select: string
  target:
    | { kind: 'relation'; name: string; kinds: ('r' | 'w')[] }
    | { kind: 'function'; name: string }
  schemas: SchemaScope
  /** the unconnected `.select()` calls */
  locations: SourceLocation[]
}

/**
 * How the scanner classified a call it found. The first five fail the CLI (`FAILING_COVERAGE`) unless the project
 * dispositions them; the others are reported.
 *
 * What the scanner takes for proof of a value, its presence, its absence, its stability or its harmlessness is a closed
 * list (`classify`): (a) a primitive literal (string, number, boolean, `null`, `undefined`), written in place or
 * through unannotated, unexported, same-file `const` aliases, read any number of times; (b) a plain object literal,
 * written in place or through such aliases that the use is the only read of; (c) one direct member of such an object,
 * written as a primitive literal. Beside the request semantics it knows (a literal method wins, a flag a `const` object
 * holds widens to `boolean`, an empty `match`, a literal embedded operand, a `referencedTable` option), that is all:
 * every other shape is planned conservatively, from the candidates the scanner still collects, and warns where it can
 * matter (a documented precision loss), quietly where nothing suggests that it differs from what is written.
 *
 * - `unresolved-select` / `-relation` / `-function` / `-operand`: a call on a PostgREST builder whose select,
 *   `.from()` name, `.rpc()` name, or filter / order column (or `referencedTable`) does not resolve to a finite set of
 *   strings, so nothing is planned for it;
 * - `discarded-widening`: an operation changes a builder in place but not its type, and the result is dropped (an
 *   expression statement, a sequence, `&&`, `? :`, `void`) or the builder is used afterwards: a dotted filter key on an
 *   embed, an embedded `limit` / `range` / `order`, a response modifier (`maybeSingle`, `csv`, ...), a reselection,
 *   any filter, `limit`, `range` or `order` of an rpc call (which may remove the one row of a call that answers with
 *   one), a `match` that sends a property (a property that is `undefined` is not sent: an empty match changes nothing;
 *   one whose every property may be `undefined` is a finding only where every key set gives it, whatever its keys are named).
 *   HEAD has no body, and the grading exempts exactly this: the filter, `limit`, `range`, `order` and `match` findings
 *   of an rpc call that sends HEAD alone (`head: true` written in its options, widened by the types or not, or a select
 *   with a literal `head: true` on a call that sends GET; POST stays POST there, and a `head` that is not a literal keeps
 *   the grading of the other methods; a `get: true` written as a literal, widened or not, proves the GET, so a select's
 *   head turns every planned method into HEAD), which the generator drops, so are the filters of an embed on such a
 *   call, every response modifier but `explain` of an rpc call proven to send HEAD, by its own options or by a select
 *   with a head on its proven GET (the SDK reads no body), and every change but a reselection or an `explain` of a
 *   relation read whose select has a literal `head: true`, which the scanner does not report. Any other finding of a HEAD
 *   request (an `explain` or a reselection: `explain` replaces `Accept`, so the plan response has no `Content-Range` and a
 *   count is `null`, as a reselection may change its `count`; an embed filter or a modifier of an rpc call whose method
 *   is not proven, where a select sets the head) is graded as before. The change
 *   belongs to the request, not to a variable: a later use of any
 *   `const` that holds the request is reported when the change comes before it on every path, as far as the syntax shows
 *   (an alias made before or after the change; a change in a branch the use is not in is an `escaped-builder` warning: an
 *   alternative of `? :` or `if`, the right of a logical operator, a `case`, the block of a `try` for a use in its `catch` or
 *   `finally` or after it, an argument or computed key after a `?.`, a default value, a loop or a function),
 *   and so are two inputs of a
 *   `Promise.all` / `allSettled` / `race` / `any` array literal when one changes the request the other consumes, and a
 *   change that runs while an earlier use holds the request (an `await` or an argument evaluated after the receiver).
 *   Only changes and uses in positions the scanner reads count (the allowlist of `escaped-builder`): a conflict
 *   between uses that sit in a logical, conditional or sequence alternative is an `escaped-builder` warning, never this
 *   kind, and so is a change that runs only under a condition while the request is held;
 * - `unresolved-schema`: a `.schema()` argument that does not resolve; the chain is planned in every exposed schema;
 * - `unconnected-select`: a select on a builder the scanner could not trace to a relation or function;
 * - `speculative-select`: an unconnected select that was paired with the relations and functions of its file;
 * - `escaped-builder`: a builder with a known relation or function is in a position outside the allowlist the scanner
 *   traces (see the README), so what is done with it is not seen: returned, passed, stored, exported (`export
 *   default q`, `export = q`), an operand of a conditional, logical or sequence expression whose value is used, a
 *   computed member, a default value, a nested array, a combinator whose promise is kept, a closure or loop other than
 *   the declaring one, another file, a `let`, annotated or destructured binding, a `setHeader` of a header the
 *   response depends on (`Accept`, `Prefer`, `Range`, the profile headers) or of a name that is not a constant string,
 *   or a combinator returned from a `try` whose `finally` runs after it. It is also reported for a use after a change
 *   made in a branch the use is not in, and for a request held while code runs that may suspend (`await`, `yield`) or
 *   call a method on the same request that is not a reported change, whose effect the scanner does not follow: the
 *   warning is at the builder, whether or not a `discarded-widening` of the same window is reported. A warned request
 *   is not traced further: nothing is reported about it, an unresolved select or operand included, once the warned code
 *   has taken effect (the end of a call, the start of anything else: `q.match(filters).limit(1)` after `console.log(filters)`
 *   orders the argument before the `limit`), a direct discard included. Everything is graded after the whole file is
 *   read, so a warning decided late counts, and a finding whose effect comes before the warning stands. It is also
 *   reported at the argument of
 *   an `rpc()` call whose argument object may change before the request sends it (a `const` read elsewhere, exported,
 *   another file's, annotated, a spread), at a value or a computed key of it that is read through a member of an object
 *   that something else reads (and so may have changed since it was written; a parameter or an alias of such an object
 *   included), at the name of an `rpc()` function and at the column of `eq`, `in`, `is` or `not` that is read that way
 *   (the consumer narrows on the column), and at a spread in the place of the
 *   arguments or the options: the call is planned for the keys the literal names. The same holds for the options of an
 *   `rpc()` call or a `select` (a `head` or `count` that is not a literal, an options object, a value or a computed
 *   name of it that may have changed), and for evidence that may differ from what is written where an embed it names
 *   would matter: a `match` object that may have changed, a filter column or a computed `match` key that is not a
 *   constant string (where any select of the request, at any point of its chain or later uses, has an embed or does
 *   not resolve), a `referencedTable` value that is not a constant string or a spread that may hold it, a spread in the place of the
 *   column of a filter (whichever select the request has), and an options object that may change. A destructuring pattern whose default reads a request its initializer also touches is a
 *   warning at the default. A call whose answer depends on a key the scanner does not see (a parameter) is a warning
 *   too, when only some of the key sets it may send answer with a set (`discarded-widening` is a finding only when
 *   every one of them gives it); the generator decides it, and it ends what is traced of its request like any other
 *   (`CoverageEntry.request`).
 */
export type CoverageKind =
  | 'unresolved-select'
  | 'unresolved-relation'
  | 'unresolved-function'
  | 'unresolved-operand'
  | 'discarded-widening'
  | 'unresolved-schema'
  | 'unconnected-select'
  | 'speculative-select'
  | 'escaped-builder'

export const FAILING_COVERAGE: ReadonlySet<CoverageKind> = new Set<CoverageKind>([
  'unresolved-select',
  'unresolved-relation',
  'unresolved-function',
  'unresolved-operand',
  'discarded-widening',
])

export interface CoverageEntry {
  kind: CoverageKind
  location: SourceLocation
  /** why it is not planned, or what it is */
  reason: string
  /**
   * The calls of the rpc root (schema, function, literal key set, method), on a `discarded-widening` that only a call
   * answering with one row can suffer: a root filter, `limit`, `range` or `order` of a held rpc builder. The scanner
   * cannot tell what a function returns, so the generator drops the finding when every one of these calls is planned and
   * answers with a set. Calls of the same function name written elsewhere (another overload, another schema) say
   * nothing about it.
   */
  rpc?: FunctionTarget[]
  /**
   * The request a finding is about (an id that no other request of the scan shares) and where it takes effect on it (the
   * end of a call, the start of anything else), on a finding of a failing kind that a request holds: an unresolved
   * select or operand, the expansion budget's included, as well as a discard. The generator turns a finding into a
   * warning when only some key sets of the call give it (`judgeCoverage`), and a request that warned is not traced
   * further: a finding of the request that takes effect after the warning is no finding.
   */
  request?: { id: string; at: number }
  /**
   * Only some key sets of the call give the finding: a `match` whose every property may be `undefined`, which then
   * sends nothing and changes nothing. With `rpc`, a function that answers with one row is then a warning, like one
   * that answers with a set for some key sets (`judgeCoverage`).
   */
  partial?: true
}

export interface FileScan {
  fileName: string
  /** the parser reported errors; the scan used whatever it recovered */
  parseErrors: number
  /** more fallback pairs existed than `FALLBACK_PAIR_LIMIT`; the rest were dropped */
  fallbackTruncated: boolean
}

/**
 * Everything to plan. Arrays are deduplicated and sorted (by lookup key, then `locations` by file and offset), so the
 * result doesn't depend on the order of the files.
 */
export interface ScanResult {
  selects: SelectRequest[]
  operands: OperandRequest[]
  fallbacks: FallbackPair[]
  /** every classified call, by file and offset; one entry per kind and place */
  coverage: CoverageEntry[]
  files: FileScan[]
}
