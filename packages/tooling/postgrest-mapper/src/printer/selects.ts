import type {
  ColumnFilter,
  FieldProvenance,
  PlannerError,
  QualifiedName,
  ResultShape,
  ShapeEmbed,
  ShapeField,
} from '@supabase/postgrest-planner'
import { columnKey, relationKey, type ColumnRef } from '../keys'
import { triggerTraceKey, writeTraceKey } from './column-facts'
import { jsonExpr, jsonValueType } from './json-path'
import { memberName, quote, quoteDouble } from './literal'
import {
  computedRoutine,
  computedRowsOf,
  declarableBy,
  presents,
  rowNulls,
  type FunctionRows,
} from './function-rows'
import { classifyType, isJsonType, normalizeType, rememberDomain, tsTypeOf } from './pg-types'
import { NO_FLOOR, under, type Application, type RoutineColumn } from './overrides'
import { leavesOutNullDefault, resultRowType } from './routines'
import { foreignKeyKey, type SelectsContext } from './selects-context'
import type { TracedColumn } from '../tracer'

/** A planned key: the result shape the planner gave for it. */
export interface PlannedEntry {
  key: string
  /** `PlanSuccess.shape` */
  shape: ResultShape
  /** `PlanSuccess.degraded` */
  degraded?: readonly string[]
}

/** A key the planner rejected, or one the printer could not type: the consumer rejects the builder with `error`. */
export interface ErrorEntry {
  key: string
  error: string
}

/**
 * An entry printed elsewhere: the extension point of the RPC slice (`calls` entries). `body` is the text between the
 * braces of the entry, indented for a member of `interface SupabaseSelects` (6 spaces).
 */
export interface RawEntry {
  key: string
  body: string
}

export type SelectsEntry = PlannedEntry | ErrorEntry | RawEntry

/** `PGRST200: Could not find ...`, plus the planner's hint: what the consumer shows for a rejected select. */
export function plannerErrorMessage(failure: PlannerError): string {
  const { code, message, hint } = failure.error
  const text =
    typeof message === 'string' && message !== '' ? message : 'the planner rejected the request'
  const head = typeof code === 'string' && code !== '' ? `${code}: ${text}` : text
  const tip = typeof hint === 'string' && hint !== '' ? ` Hint: ${hint}` : ''
  return `${head}${tip}`
}

// ---------------------------------------------------------------------------------------------------------------
// Type text helpers
// ---------------------------------------------------------------------------------------------------------------

/** Whether `ty` has a `|` or `&` outside brackets and strings, so a suffix like `[]` needs parentheses. */
function isCompound(ty: string): boolean {
  let depth = 0
  let inString: string | null = null
  for (let i = 0; i < ty.length; i++) {
    const c = ty[i]!
    if (inString) {
      if (c === '\\') i++
      else if (c === inString) inString = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') inString = c
    else if (c === '<' || c === '(' || c === '[' || c === '{') depth++
    else if (c === '>' || c === ')' || c === ']' || c === '}') depth--
    else if (depth === 0 && (c === '|' || c === '&')) return true
  }
  return false
}

const array = (ty: string): string => `${isCompound(ty) ? `(${ty})` : ty}[]`
export const orNull = (ty: string): string =>
  /(^|\s)null$/.test(ty) && isCompound(ty) ? ty : `${ty} | null`

/** What a spread does to the values it merges into its parent. */
type SpreadOp = 'array' | 'null'

function applyOps(ty: string, ops: readonly SpreadOp[]): string {
  let out = ty
  for (let i = ops.length - 1; i >= 0; i--) out = ops[i] === 'array' ? array(out) : orNull(out)
  return out
}

interface Member {
  name: string
  type: string
  /** The stored column the member's value is, for a root field that is one */
  column?: string
  /** The embeds the member's value comes from, with the ones nested in them: they stand or fall with the member */
  embeds: EmbedInfo[]
  /** What the declarations changed in the member, by the path from the object it is a member of */
  applied: Application[]
}

/**
 * A row, or an object an embed nests, as `PgrstObject<{ ... }>` (declared once per module, `printModule`): the
 * consumer reads a planned row as it is instead of re-mapping it.
 */
const inlineObject = (members: Member[]): string =>
  `PgrstObject<${
    members.length === 0
      ? '{}'
      : `{ ${members.map((m) => `${memberName(m.name)}: ${m.type}`).join('; ')} }`
  }>`

/**
 * The same name twice keeps the later value in the earlier position, as a JSON object would, but where a spread is one
 * of the two and the other is an embed or a spread: a referenced operation (`limit`, `order`, a filter on `referencedTable`) moves the embed it names to
 * the front of them, which the request that the builder makes the select a part of can do and the printer cannot see, so
 * the value is the one of either (precision lost: the one written last is the usual winner). The columns come first
 * whatever else a select has, so one is replaced by any of them. `depth` is the number of embeds the object is nested
 * in: the outputs of an embed are paths from the root row, so `o[depth]` of an output is the key of the member of this
 * object it belongs to. An embed lists no output of a member the row replaced, nor of one that can win.
 */
function uniqueMembers(members: Member[], depth: number): Member[] {
  const byName = new Map<string, Member>()
  for (const m of members) {
    const earlier = byName.get(m.name)
    byName.set(
      m.name,
      earlier &&
        earlier.embeds.length > 0 &&
        m.embeds.length > 0 &&
        (earlier.embeds[0]!.spread || m.embeds[0]!.spread)
        ? eitherOf(earlier, m)
        : m
    )
  }
  const survivors = [...byName.values()]
  const holders = new Map<EmbedInfo, Set<string>>()
  for (const m of survivors) {
    for (const info of m.embeds) {
      const names = holders.get(info) ?? new Set<string>()
      holders.set(info, names.add(m.name))
    }
  }
  const kept = new Map<EmbedInfo, EmbedInfo>()
  for (const [info, names] of holders) {
    const outputs = info.outputs.filter((o) => o[depth] === undefined || names.has(o[depth]!))
    kept.set(info, outputs.length === info.outputs.length ? info : { ...info, outputs })
  }
  return survivors.map((m) => ({ ...m, embeds: m.embeds.map((info) => kept.get(info)!) }))
}

/**
 * The member that is the value of either of two of embeds or spreads: each of them keeps its outputs and declarations.
 * Its embeds are all `contested`: a proof about the embed of one winner (or one below it) must not narrow the field of
 * the other that has the same path (precision lost: no existence proof narrows a value anywhere under the name).
 */
function eitherOf(a: Member, b: Member): Member {
  return {
    ...b,
    type: a.type === b.type ? a.type : `${a.type} | ${b.type}`,
    embeds: [...new Set([...a.embeds, ...b.embeds])].map((info) => ({
      ...info,
      contested: true as const,
    })),
    applied: [...a.applied, ...b.applied],
  }
}

/** The column of the rows of a function a field reads, by name: `undefined` for a field that reads none */
function rowColumnName(prov: FieldProvenance): string | undefined {
  return prov.kind === 'plain'
    ? prov.source.column
    : prov.kind === 'outColumn'
      ? prov.column
      : prov.kind === 'compositeAttribute'
        ? prov.attribute
        : undefined
}

/**
 * The key an embed is printed under in `embeds`. A `shadow` has a key no embed can have, one per path: it starts with
 * NUL, which no alias holds (PostgREST lets a quoted alias hold quotes, so a quote does not tell them apart).
 */
const embedKey = (embed: EmbedInfo): string =>
  embed.shadow ? `\0${embed.path.join('\0')}` : embed.path.join('.')
/** The identity of a path: its segments, which the dots of the key do not tell apart */
const pathId = (path: readonly string[]): string => path.join('\0')

/**
 * Every embed of a shape, at any depth, as an embed that outputs nothing: an `!inner` join is in the request whatever
 * becomes of its output (an empty embed or spread, a spread whose members a later field replaced, a descendant of
 * either), and a filter that removes its rows removes those of the embed above it, which the consumer finds by walking
 * the joins up from the one the filter names. Any embed is a candidate for a name the request resolves (`referencedTable`,
 * a legacy relation name), and the request may move it first: the consumer must see the ones that output nothing.
 */
function joinsOf(shape: ResultShape, parents: readonly string[][]): EmbedInfo[] {
  return shape.embeds.flatMap((embed) => {
    const rels = [...parents, [embed.name]]
    return [
      {
        path: embed.path,
        rels,
        outputs: [],
        join: embed.join,
        cardinality: embed.cardinality,
        ...(embed.spread ? { spread: true as const } : {}),
      },
      ...joinsOf(embed.shape, rels),
    ]
  })
}

const sameSegments = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((segment, i) => segment === b[i])

/**
 * The `!inner` joins of a shape whose key another embed prints too with other segments, and the paths of the embeds
 * above them. The key joins the segments of a path with dots, so a quoted alias that holds some (`"a.b":x(...)` and
 * `a(...b!inner())`) is the key of the join below `a`, and `mergeEmbeds` refuses the two. A join that outputs nothing has
 * no entry of its key then (a `shadow`; the alias has it), so the consumer cannot find that a filter on it removes the rows
 * above it: those to-one embeds are nullable (precision lost: nullable even where nothing removes them).
 */
function clashingJoins(shape: ResultShape): { joins: Set<string>; shielded: Set<string> } {
  const walk = (s: ResultShape): ShapeEmbed[] => s.embeds.flatMap((e) => [e, ...walk(e.shape)])
  const embeds = walk(shape)
  const joins = new Set<string>()
  const shielded = new Set<string>()
  for (const join of embeds) {
    const key = join.path.join('.')
    if (
      join.join !== 'inner' ||
      !embeds.some((e) => e.path.join('.') === key && !sameSegments(e.path, join.path))
    )
      continue
    joins.add(pathId(join.path))
    for (let i = 1; i < join.path.length; i++) shielded.add(pathId(join.path.slice(0, i)))
  }
  return { joins, shielded }
}

/**
 * The keys that paths of other segments print: a quoted alias that holds a dot (`"friend.messages":x`) is the key of the
 * embed `messages` below `friend`. The consumer finds the facts of a field by the key of its path, so a proof about the
 * embed would narrow the column (precision lost: nothing is narrowed at or below the key). A spread's fields are the
 * parent's, and an embed that outputs nothing has no field.
 */
function clashingKeys(shape: ResultShape): Set<string> {
  const seen = new Map<string, readonly string[]>()
  const clashes = new Set<string>()
  const note = (path: readonly string[]): void => {
    const key = path.join('.')
    const earlier = seen.get(key)
    if (earlier === undefined) seen.set(key, path)
    else if (!sameSegments(earlier, path)) clashes.add(key)
  }
  const visit = (s: ResultShape, prefix: readonly string[]): void => {
    for (const field of s.fields) note([...prefix, field.name])
    for (const embed of s.embeds) {
      if (embed.empty) continue
      const path = [...prefix, embed.key ?? embed.alias ?? embed.name]
      if (!embed.spread) note(path)
      visit(embed.shape, embed.spread ? prefix : path)
    }
  }
  visit(shape, [])
  return clashes
}

/** A spread with an output at its own key: the consumer cannot tell the output from the embed itself */
const reachesKey = (embed: EmbedInfo): boolean =>
  embed.spread === true && embed.outputs.some((o) => sameSegments(o, embed.path))

/**
 * One entry per printed key: embeds that share one (the same relation spread twice, a spread and an embed of the
 * relation) merge into an entry that lists the outputs of both. The merged join and cardinality are the widest of the
 * two (`left`, `one`): a fact the consumer applies to a `left` / `one` entry only widens the type. The key joins the
 * segments of a path with dots, so a quoted alias that holds one (`"messages.channels"`) prints the key of a nested
 * embed: embeds that split one key differently are not the same embed, and the entry is refused.
 */
function mergeEmbeds(embeds: readonly EmbedInfo[]): EmbedInfo[] {
  const byKey = new Map<string, EmbedInfo>()
  for (const embed of embeds) {
    const earlier = byKey.get(embedKey(embed))
    if (!earlier) {
      byKey.set(embedKey(embed), embed)
      continue
    }
    if (
      earlier.path.length !== embed.path.length ||
      earlier.path.some((s, i) => s !== embed.path[i])
    )
      throw new EntryError(`\`${embedKey(embed)}\`: its path is split differently by another embed`)
    const seen = new Set(earlier.outputs.map((o) => JSON.stringify(o)))
    byKey.set(embedKey(embed), {
      path: embed.path,
      rels: embed.path.map((_, i) => [...new Set([...earlier.rels[i]!, ...embed.rels[i]!])]),
      outputs: [...earlier.outputs, ...embed.outputs.filter((o) => !seen.has(JSON.stringify(o)))],
      join: earlier.join === 'inner' && embed.join === 'inner' ? 'inner' : 'left',
      cardinality: earlier.cardinality === 'many' && embed.cardinality === 'many' ? 'many' : 'one',
      ...((earlier.spread && embed.spread) || reachesKey(earlier) || reachesKey(embed)
        ? { spread: true as const }
        : {}),
      ...(earlier.contested || embed.contested ? { contested: true as const } : {}),
    })
  }
  return [...byKey.values()]
}

// ---------------------------------------------------------------------------------------------------------------
// One entry
// ---------------------------------------------------------------------------------------------------------------

/** Raised while typing a shape: becomes an `{ error }` entry. */
export class EntryError extends Error {}

/**
 * The planner's reason for a computed field that is a set-returning function (`baseExpr` in `ResultShape.hs`):
 * `function <schema>.<name> returns a set`, the name as stored, so it may hold spaces.
 */
export const SET_FUNCTION_REASON = /^function .+ returns a set$/s

/** The reason of an aggregate (`count`, `n.count()`) that a user aggregate of the search path may answer instead */
const AGGREGATE_REASON =
  /^a function named .+ of the search path may be called instead of the builtin aggregate$/s

/**
 * Whether a field is, through what wraps it (a cast after the aggregate, a path, a representation), a call the planner
 * left unresolved because an aggregate of the search path may answer it instead of the builtin: a function that returns
 * a set can return no row, and PostgreSQL applies what wraps it to the rows of the set.
 */
const mayReturnSet = (field: ShapeField): boolean => {
  let prov: FieldProvenance | null = field.provenance
  while (prov && 'of' in prov) prov = prov.of
  return prov?.kind === 'unresolved' && AGGREGATE_REASON.test(prov.reason)
}

/**
 * Whether the select of the node of `shape` can return no row: a field that `mayReturnSet`, or one hoisted out of a
 * spread below it (PostgREST applies the aggregate of a spread in the select of the nearest ancestor that is no spread,
 * so the field is the ancestor's).
 */
const selectMayBeEmpty = (shape: ResultShape): boolean =>
  shape.fields.some(mayReturnSet) || shape.embeds.some((e) => e.spread && selectMayBeEmpty(e.shape))

/**
 * Whether the query can remove the row of a to-one embed: its own select can return no row, or an `!inner` descendant
 * loses its row (an empty select drops the row it joins to) and takes the row above it along. What the query removes is
 * no stored row for a key, a trace or a declaration to prove (precision lost: nullable wherever the planner cannot rule
 * out a set-returning aggregate, and `filtered` so that no declaration removes the null).
 */
const losesRow = (embed: ShapeEmbed): boolean =>
  selectMayBeEmpty(embed.shape) || embed.shape.embeds.some((e) => e.join === 'inner' && losesRow(e))

export interface EmbedInfo {
  path: string[]
  /**
   * The relation each path segment embeds, as the request wrote it: the segment is an alias or the relation itself.
   * A reference to an embed (`referencedTable`) may use either name, so the consumer needs both. A merged entry lists
   * every relation its embeds use at a segment.
   */
  rels: string[][]
  outputs: string[][]
  join: 'inner' | 'left'
  cardinality: 'one' | 'many'
  /**
   * The embed is a spread: its outputs are fields, never the embed itself, which the consumer cannot tell by comparing
   * the path of an output with the key (`...channels(channels:slug)` outputs at the very path of its key, and a quoted
   * alias with dots outputs at the key of a nested spread). A merged entry is one when every embed it holds is, or when
   * a spread it holds has such an output.
   */
  spread?: true
  /**
   * Another owner can claim an output of the embed, or a path below one, under the same key: a competing winner of the
   * name (`eitherOf`), or a path of other segments (`clashingKeys`). A proof about the embed would narrow the other's
   * value, so it is printed as a spread: there the consumer's existence proof only cancels the widening.
   */
  contested?: true
  /**
   * An embed that outputs nothing, whose key another embed's path prints (`"a.b":users()` and `a(b(...))`): it has no
   * key of its own, but the request can bind a name to it (it moves the first embed that answers to the name first), so
   * it is kept as a candidate only, under a key nothing can write (`embedKey`), with the relation names of its path
   * (`rels`) printed whatever they are: the consumer finds it by its segments. Precision lost: a name that it and
   * another embed answer to proves no embed present and no order harmless.
   */
  shadow?: true
}

export interface PrintedShape {
  row: string
  sources: { name: string; type: string }[]
  embeds: EmbedInfo[]
  /** What the declarations changed in the members the row has, by path: none of a member a later one replaced */
  applied: Application[]
}

export const tuple = (items: readonly string[]): string => `[${items.map(quote).join(', ')}]`

/**
 * The base column a (view) column passes through from, and its traced nullability. With `triggered` it is the column of
 * the row an INSTEAD OF trigger returns: the view traced over that row when a trigger below it takes the statement
 * (`triggerTraceKey`), else the column itself, NULL.
 */
export function columnKeyOf(
  context: SelectsContext,
  source: ColumnRef,
  triggered = false
): { column: ColumnRef; nullable?: boolean } {
  const key = relationKey(source.schema, source.relation)
  const traces = context.traces.get(triggered ? triggerTraceKey(key) : key)
  if (triggered && !traces) return { column: source, nullable: true }
  const traced = traces?.get(source.column)
  if (!traced) return { column: source }
  return { column: traced.source ?? source, nullable: traced.nullable }
}

/**
 * The type of a column: its JSON Schema derived type when it has one, else the type mapping of its Postgres type.
 * `bypassSchema` is for the rows of a function and the response of an interception (an INSTEAD OF trigger, an INSTEAD
 * rule), which can hold values the table's CHECK constraints would refuse.
 */
export function derivedType(
  context: SelectsContext,
  column: ColumnRef,
  pgType: string | null,
  bypassSchema = false
): string {
  return (
    (bypassSchema ? undefined : context.jsonSchemas.get(columnKey(column))) ??
    (pgType === null ? 'unknown' : tsTypeOf(pgType, context.types))
  )
}

/** How the manifest says a to-one embed is proven present: by the planner, or by a trace of the printer */
const FK_PROVEN = 'foreign key: NOT NULL key columns and a validated constraint'
const VIEW_TRACE =
  'view trace: the key passes through a column of a base table whose key is validated'
const FUNCTION_TRACE =
  'function rows: the key columns are stored ones of the table that declares the key'

class ShapePrinter {
  constructor(
    private readonly context: SelectsContext,
    private readonly degraded: readonly string[],
    /** The trace of the function the root rows come from (an RPC) */
    private readonly rootRows?: FunctionRows,
    /**
     * The schema of the request. Upstream resolves the embeds of a node by (this schema, the node's relation name),
     * whatever schema the relation is in, so a node of another schema is one the trace does not speak for.
     */
    private readonly requestSchema?: string,
    /** The root rows are those of a function (an RPC): whether or not its trace is known */
    private readonly functionRoot = false,
    /** The root rows are the ones an INSTEAD OF trigger returns: the view's query proves nothing of them */
    private readonly triggerRoot = false
  ) {}

  /** The paths of the embeds above a join that outputs nothing under a key another embed has (`clashingJoins`) */
  private shielded = new Set<string>()

  print(shape: ResultShape): PrintedShape {
    const { joins, shielded } = clashingJoins(shape)
    this.shielded = shielded
    // collisions first: provenance belongs to the member that wins the name, not to one it replaced
    const members = uniqueMembers(
      this.members(shape, [], true, 0, this.rootRows, this.functionRoot, []),
      0
    )
    const sources = members.flatMap((m) =>
      m.column === undefined ? [] : [{ name: m.name, type: quote(m.column) }]
    )
    // the embed of a member a later one replaced is not in the row, so it is not in the metadata either, but an `!inner`
    // join is in the request whatever it outputs, and a filter that removes its rows removes those of its parent
    const shown = [...new Set(members.flatMap((m) => m.embeds))]
    const seen = new Set(shown.map((e) => pathId(e.path)))
    // a join that clashes has no entry of its own unless an embed of its very path has. A left join has none when an
    // embed has its path (it is that one); when another path has its key (the entries would merge, `mergeEmbeds`) it is
    // a `shadow`: no entry of its key, but still a candidate for the names it answers to. So is an `!inner` join that
    // `clashingJoins` found (its filters' effect on the rows above is `shielded`; the names it answers to are not)
    const every = joinsOf(shape, [])
    const invisible = every.flatMap((j) =>
      j.join === 'inner'
        ? !joins.has(pathId(j.path)) || seen.has(pathId(j.path))
          ? [j]
          : [{ ...j, shadow: true as const }]
        : seen.has(pathId(j.path))
          ? []
          : [
              [...shown, ...every].some(
                (e) => embedKey(e) === embedKey(j) && !sameSegments(e.path, j.path)
              )
                ? { ...j, shadow: true as const }
                : j,
            ]
    )
    const clashes = [...clashingKeys(shape)]
    const embeds = mergeEmbeds([...shown, ...invisible]).map((e) =>
      e.outputs.some((o) => clashes.some((c) => `${o.join('.')}.`.startsWith(`${c}.`)))
        ? { ...e, contested: true as const }
        : e
    )
    return {
      row: inlineObject(members),
      sources,
      embeds,
      applied: members.flatMap((m) => m.applied),
    }
  }

  /**
   * The members a shape adds to the object it is part of; `ops` are the spreads between it and that object. `rows` is
   * what the trace proved about the function the rows of this very node come from (the RPC at the root, a computed
   * relationship below): a node of a table or a foreign key embed has none, whatever encloses it. `ofFunction` is whether
   * they come from a function at all, which `rows` cannot say for a body nothing is known of.
   */
  private members(
    shape: ResultShape,
    ops: readonly SpreadOp[],
    root: boolean,
    depth: number,
    rows: FunctionRows | undefined,
    ofFunction: boolean,
    parents: readonly string[][]
  ): Member[] {
    const members: Member[] = []
    // the star lists the columns of one name in order, and the response presents the last (`presents`): its position
    const lastOf = new Map<string, number>()
    for (const [i, field] of shape.fields.entries()) {
      const name = rowColumnName(field.provenance)
      if (name !== undefined) lastOf.set(name, i)
    }
    for (const [i, field] of shape.fields.entries()) {
      const name = rowColumnName(field.provenance)
      const last = name !== undefined && lastOf.get(name) === i
      const leaf = this.context.overrides.capture(() =>
        this.leaf(field, rows, false, root && this.triggerRoot, last)
      )
      const member: Member = {
        name: field.name,
        type: applyOps(leaf.value, ops),
        embeds: [],
        applied: under([field.name], leaf.applied),
      }
      const column = root ? this.sourceColumn(field) : undefined
      if (column !== undefined) member.column = column
      members.push(member)
    }
    for (const embed of shape.embeds) {
      const info: EmbedInfo = {
        path: embed.path,
        rels: [...parents, [embed.name]],
        outputs: embed.outputs,
        join: embed.join,
        cardinality: embed.cardinality,
        ...(embed.spread ? { spread: true as const } : {}),
      }
      // an embed that outputs nothing is no member's: a left join of it changes no row, and every embed is in `joinsOf`
      if (embed.empty) continue
      // an aggregate that a function of the search path may answer can return no row, and removes the row of the join,
      // however deep below the embed (`losesRow`): decided before any proof or declaration is applied to it
      const sets = embed.cardinality === 'one' && losesRow(embed)
      const checked: ShapeEmbed = sets ? { ...embed, nullable: true, reason: 'filtered' } : embed
      const declared = this.declared(checked, shape.relation, rows, ofFunction)
      const intercepted = root && this.triggerRoot
      const planned = this.embedNullable(checked, shape.relation, rows, intercepted)
      const present =
        embed.cardinality === 'one' && this.shielded.has(pathId(embed.path))
          ? { value: true, applied: [] }
          : this.context.overrides.capture(() =>
              this.context.overrides.embedPresent(shape.relation, declared, planned, intercepted)
            )
      const nullable = present.value
      // upstream finds the computed relationships of a node by (request schema, relation name): the overload the
      // trace matches by the node's relation is that one only when the node is in the request schema
      const embedRows =
        shape.relation.schema === this.requestSchema
          ? computedRowsOf(this.context, embed, shape.relation)
          : undefined
      if (embed.spread) {
        const op: SpreadOp | undefined =
          embed.cardinality === 'many' ? 'array' : nullable ? 'null' : undefined
        for (const member of this.members(
          embed.shape,
          op ? [...ops, op] : ops,
          false,
          depth,
          embedRows,
          embed.relationship?.kind === 'computed',
          info.rels
        )) {
          // the declaration about the spread embed is in the row as long as one of the members it merges is
          members.push({
            ...member,
            embeds: [info, ...member.embeds],
            applied: [...under([member.name], present.applied), ...member.applied],
          })
        }
        continue
      }
      const value = this.embed(embed, nullable, depth + 1, embedRows, info.rels)
      const name = embed.key ?? embed.alias ?? embed.name
      members.push({
        name,
        type: applyOps(value.type, ops),
        embeds: [info, ...value.embeds],
        applied: under([name], [...present.applied, ...value.applied]),
      })
    }
    return members
  }

  /** The value of a plain embed: an object, an array of them, nullable per the planner; and the embeds inside it. */
  private embed(
    embed: ShapeEmbed,
    nullable: boolean,
    depth: number,
    rows: FunctionRows | undefined,
    parents: readonly string[][]
  ): { type: string; embeds: EmbedInfo[]; applied: Application[] } {
    const members = uniqueMembers(
      this.members(
        embed.shape,
        [],
        false,
        depth,
        rows,
        embed.relationship?.kind === 'computed',
        parents
      ),
      depth
    )
    const object = inlineObject(members)
    const embeds = members.flatMap((m) => m.embeds)
    const applied = members.flatMap((m) => m.applied)
    if (embed.cardinality === 'many') {
      return { type: nullable ? orNull(array(object)) : array(object), embeds, applied }
    }
    return { type: nullable ? orNull(object) : object, embeds, applied }
  }

  /**
   * Whether a to-one embed of the rows of a function (the root of an RPC, a computed relationship; `rows`) can be null.
   * The planner makes it so for the rows of a function, whatever the
   * key proves (`function-rows`): the function can return a row the key does not hold for. A set returned by a
   * `STABLE` or `IMMUTABLE` function runs on the snapshot of the statement, so when the trace proves every key column
   * is a stored one of the table that declares the key (design v5 section 4.3), the parent row exists. Upstream proves
   * the key on the relation of the request's schema that has the name of the table the function returns, so a table of
   * another schema is not the one the trace speaks of: the embed stays nullable.
   *
   * `intercepted`: the embed hangs from the root of the response of an interception, which replaces the stored row.
   * PostgREST joins on the key the response holds, and what proves the stored key (a NOT NULL column and a validated
   * constraint) proves nothing of it: the embed can be NULL, and no proof is recorded. What an embed reads below the
   * root is an ordinary row, which proves its own keys. (The embeds of a write to a view are `write`, NULL already.)
   */
  private embedNullable(
    embed: ShapeEmbed,
    parent: QualifiedName,
    rows: FunctionRows | undefined,
    intercepted = false
  ): boolean {
    const overrides = this.context.overrides
    if (intercepted && embed.reason === 'fk-proven') return true
    if (embed.reason === 'fk-proven') overrides.provedEmbed(parent, embed, FK_PROVEN)
    if (embed.reason === 'view-origin-traceable') {
      const proven = this.viewKeyProven(embed, parent)
      if (proven) overrides.provedEmbed(parent, embed, VIEW_TRACE)
      return !proven
    }
    if (
      !rows?.snapshot ||
      !embed.nullable ||
      embed.reason !== 'function-rows' ||
      !embed.fkProven ||
      embed.cardinality !== 'one' ||
      embed.join !== 'left' ||
      hasInner(embed.shape)
    ) {
      return embed.nullable
    }
    const key = this.storedKey(embed, rows)
    const proven = key !== undefined && !key.nullable
    if (proven) overrides.provedEmbed(parent, embed, FUNCTION_TRACE)
    return !proven
  }

  /**
   * The key column of a to-one embed in the traced rows of a function, when the rows are those of the table that holds
   * the key and the trace says the column is that table's stored column, unchanged: the rows of `SETOF table` of a body
   * that passes the column through. Whether it can be null is the verdict's.
   */
  private storedKey(embed: ShapeEmbed, rows: FunctionRows | undefined): TracedColumn | undefined {
    const relationship = embed.relationship
    if (
      !rows?.setof ||
      !rows.table ||
      rows.table.schema !== this.requestSchema ||
      relationship?.fkSide !== 'origin' ||
      // the columns of a composite key must come from one stored row, which the trace does not say
      relationship.columns.length !== 1
    ) {
      return undefined
    }
    const { from } = relationship.columns[0]!
    const traced = rows.columns.get(from)
    const origin = traced?.source
    return traced !== undefined &&
      origin !== undefined &&
      origin.schema === rows.table.schema &&
      origin.relation === rows.table.name &&
      origin.column === from
      ? traced
      : undefined
  }

  /**
   * The embed as a declaration about its relationship sees it. The planner names one reason for the null of an embed
   * and `nested-inner`, which a declaration removes, hides `function-rows` where both hold: the rows of a function are
   * rows of the table the relationship is about only where the trace of its body says the key is the stored column
   * with no NULL the query adds (an outer join, a set operation). Without that the relationship says nothing of the
   * rows, and the null of `function-rows` is not the declaration's to remove. Nor is it where the function is
   * `VOLATILE`: each of its statements takes a snapshot of its own, so it can return a row the joins of the calling
   * statement, which keep theirs, cannot see (the row it inserts), and the nested `!inner` join then drops the parent.
   */
  private declared(
    embed: ShapeEmbed,
    parent: QualifiedName,
    rows: FunctionRows | undefined,
    ofFunction: boolean
  ): ShapeEmbed {
    // a function that writes: the joins of the statement read the snapshot it started with, a `VOLATILE` computed
    // relationship takes one of its own that has the write, so the row a declaration says is there can be gone from it
    // (precision lost: no declaration restores an embed that depends on such a relationship, whether the writing
    // function is the one that returns the rows or encloses them; a stable one with no trace of its body counts too)
    if (
      this.functionRoot &&
      this.rootRows?.snapshot !== true &&
      this.takesOwnSnapshot(embed, parent)
    )
      return { ...embed, reason: 'function-rows' }
    if (!ofFunction || embed.reason !== 'nested-inner') return embed
    const key = this.storedKey(embed, rows)
    return rows?.snapshot === true &&
      key !== undefined &&
      (!key.nullable || key.storedNull === true)
      ? embed
      : { ...embed, reason: 'function-rows' }
  }

  /** Whether the embed, or an `!inner` join below it, is a computed relationship that is not known to read the snapshot */
  private takesOwnSnapshot(embed: ShapeEmbed, parent: QualifiedName): boolean {
    if (
      embed.relationship?.kind === 'computed' &&
      (parent.schema !== this.requestSchema ||
        computedRowsOf(this.context, embed, parent)?.snapshot !== true)
    )
      return true
    return embed.shape.embeds.some(
      (e) => e.join === 'inner' && this.takesOwnSnapshot(e, embed.shape.relation)
    )
  }

  /**
   * Whether the key of a to-one embed off a plain view (`view-origin-traceable`: the planner cannot tell a view's
   * column is NOT NULL) proves the row of the table it targets. A view extends the foreign key of its base table
   * (the relationship carries the base constraint's name), so it holds when the trace proves the key column non-null
   * and a pass-through of a column of a base table, and that table's key is validated and held by every row a scan of
   * the table returns (a table with children by ordinary inheritance returns rows its key never checked). The planner decides
   * whether the request may restore a key at all (it answers `view-origin-traceable` only then: not under a `pg_catalog` in
   * `db-extra-search-path` or a hoisted `search_path`), and left out the
   * cases the embed's own row can go away (a filter, `!inner`); a spread merges its fields into the parent, where
   * they are already widened. Anything the trace does not say stays nullable.
   */
  private viewKeyProven(embed: ShapeEmbed, parent: QualifiedName): boolean {
    const relationship = embed.relationship
    if (
      embed.spread ||
      embed.join !== 'left' ||
      embed.cardinality !== 'one' ||
      embed.target.kind !== 'table' ||
      relationship === null ||
      relationship.fkSide !== 'origin' ||
      relationship.constraint === null ||
      // the columns of a composite key can come from different rows of the base table (a self join), which the
      // trace does not say: the key proves the row only when it is one column
      relationship.columns.length !== 1
    ) {
      return false
    }
    const [pair] = relationship.columns
    const traced = this.context.traces.get(relationKey(parent.schema, parent.name))?.get(pair!.from)
    const base = traced?.source
    if (
      traced === undefined ||
      traced.nullable ||
      base === undefined ||
      this.context.inheritanceParents.has(relationKey(base.schema, base.relation))
    ) {
      return false
    }
    // the key of the base table that proves a match (`provesMatch`), for the base column the view column is, and the
    // column of the target the relationship pairs it with (the view column's own name may be another)
    const key = this.context.provenForeignKeys.get(
      foreignKeyKey(base.schema, base.relation, relationship.constraint)
    )
    return (
      key !== undefined &&
      key.columns?.length === 1 &&
      key.columns[0] === base.column &&
      key.referencedColumns?.length === 1 &&
      key.referencedColumns[0] === pair!.to
    )
  }

  /** The stored column a root field is the value of, so a filter fact on the column applies to it */
  private sourceColumn(field: ShapeField): string | undefined {
    const prov = field.provenance
    // a JSON path is the expression it reads, not a column (its text starts with a NUL, which no column name can)
    if (prov.kind === 'jsonPath') {
      return prov.of.kind === 'plain' && prov.of.functionRows !== true && prov.path.length > 0
        ? jsonExpr(prov.of.source.column, prov.path)
        : undefined
    }
    const column =
      prov.kind === 'plain'
        ? prov.source.column
        : prov.kind === 'outColumn'
          ? prov.column
          : prov.kind === 'compositeAttribute'
            ? prov.attribute
            : undefined
    if (column === undefined || field.pgType === null) return undefined
    const c = classifyType(field.pgType, this.context.types)
    if (c.kind === 'composite' || c.kind === 'relation') return undefined
    if (c.kind === 'builtin' && (c.name === 'json' || c.name === 'jsonb')) return undefined
    return column
  }

  // -------------------------------------------------------------------------------------------------------------
  // Leaves
  // -------------------------------------------------------------------------------------------------------------

  /**
   * The type of a field. `valueOnly` is the value alone, without the NULL the field can be (what a filter compares
   * against): the same resolution, so a filter on a column sees what a select of it returns. `triggered` is a field of
   * the response of an interception, which replaces the stored row: whatever the stored column proves (a NOT NULL, a JSON
   * Schema CHECK) is not proved of the value the interception answers with.
   */
  private leaf(
    field: ShapeField,
    rows: FunctionRows | undefined,
    valueOnly = false,
    triggered = false,
    last = false
  ): string {
    const prov = field.provenance
    if (prov.kind === 'unresolved') {
      // A user aggregate of the search path can answer the call instead of the builtin: the select is valid and the
      // value is opaque (precision loss: not the bigint the builtin returns)
      if (AGGREGATE_REASON.test(prov.reason)) return 'unknown'
      // Without a catalog the planner cannot tell a computed field from a missing column: stay honest, not wrong. An
      // item known to return a set is not one of them: another item's note does not make it unknown (the enclosing
      // embed's row removal is the planner's to report)
      if (
        !SET_FUNCTION_REASON.test(prov.reason) &&
        this.degraded.some((d) => d.startsWith('computed-field:'))
      )
        return 'unknown'
      throw new EntryError(`\`${field.name}\`: ${prov.reason}`)
    }
    this.learnDomain(field)
    if (prov.kind === 'plain' && prov.functionRows !== true) {
      const k = this.rowColumn(prov.source, triggered)
      const column = this.derived(k.column, field.pgType, triggered)
      return this.context.overrides.type(
        prov.source,
        'read',
        column,
        !valueOnly && (k.nullable ?? field.nullable),
        valueOnly
      )
    }
    if (prov.kind === 'plain' || prov.kind === 'outColumn' || prov.kind === 'compositeAttribute') {
      const value = this.functionColumn(prov, field.pgType, field.nullable, rows, valueOnly, last)
      if (value !== undefined) return value
    }
    if (prov.kind === 'computed') {
      // a value alone has no NULL for a declaration to remove: only one that declares the value is applied to it
      const declared = this.computed(prov, field.nullable && !valueOnly)
      if (declared) return declared.nullable && !valueOnly ? orNull(declared.value) : declared.value
    }
    if (prov.kind === 'jsonPath') {
      const path = this.jsonPath(prov, rows, triggered)
      if (path !== undefined) return path
    }
    if (
      prov.kind === 'aggregate' &&
      (prov.function === 'min' || prov.function === 'max') &&
      prov.of
    ) {
      // the aggregated value itself (design v5 §5.3): what is known about the column and its path applies to it, the
      // planner's nullability stays outside
      const of = prov.of
      if (of.kind === 'plain' && of.functionRows !== true) {
        const k = this.rowColumn(of.source, triggered)
        const column = this.derived(k.column, field.pgType, triggered)
        // the value is the column's, whether it is null is the planner's to say
        return this.context.overrides.type(of.source, 'read', column, field.nullable, true)
      }
      if (of.kind === 'plain' || of.kind === 'outColumn' || of.kind === 'compositeAttribute') {
        const value = this.functionColumn(of, field.pgType, field.nullable, rows, true)
        if (value !== undefined) return `${value}${field.nullable ? ' | null' : ''}`
      }
      if (of.kind === 'computed') {
        const declared = this.computed(of, false)
        if (declared) return `${declared.value}${field.nullable ? ' | null' : ''}`
      }
      if (of.kind === 'jsonPath') {
        // the path of the aggregated value, walked: the null of an aggregate with no input is not the path's to remove
        const path = this.jsonPath(of, rows, triggered)
        if (path !== undefined) return field.nullable ? orNull(path) : path
      }
    }
    // cast, count, sum, avg, computed, representation, constant: the value is computed, nothing of the column's type is left
    const ty = field.pgType === null ? 'unknown' : tsTypeOf(field.pgType, this.context.types)
    // the planner proved a cast of a stored column by the column: a response that replaces the row has the cast of what it
    // answers with, so it is NULL where the column of the response is
    const nullable = field.nullable || (triggered && this.castsNullable(prov))
    return nullable && !valueOnly ? orNull(ty) : ty
  }

  /**
   * Whether a cast reads, through any number of casts, a column of the response of an interception that can be NULL: the
   * operand of the cast is that column as the response has it (`rowColumn`), whatever the stored column proves. Only a
   * cast is computed from the value of one column alone: an aggregate other than `count()` is NULL over no rows whatever
   * its input is, a path or a representation is read as nullable by the planner, and `count()` reads no value.
   */
  private castsNullable(prov: FieldProvenance): boolean {
    let operand = prov
    while (operand.kind === 'cast') operand = operand.of
    return (
      operand !== prov &&
      operand.kind === 'plain' &&
      operand.functionRows !== true &&
      this.rowColumn(operand.source, true).nullable === true
    )
  }

  /**
   * The value a filter on `filter` compares against: what a select of the same column returns, without its NULL. The
   * rows are those of the node of the shape the filter is under (`filter.embed`). `undefined` for a JSON path nothing is
   * known of.
   */
  operand(filter: ColumnFilter, shape: ResultShape | null): string | undefined {
    const rows = this.rowsAt(shape, filter.embed)
    const field: ShapeField = {
      name: filter.column,
      pgType: filter.pgType,
      nullable: filter.nullable,
      ...(filter.baseType === undefined ? {} : { baseType: filter.baseType }),
      provenance: filter.provenance,
      ...(filter.reason === undefined ? {} : { reason: filter.reason }),
    }
    this.learnDomain(field)
    if (filter.jsonPath.length === 0) return this.leaf(field, rows, true)
    return this.jsonPath({ kind: 'jsonPath', of: filter.provenance, path: filter.jsonPath }, rows)
  }

  /** The trace of the function the rows of the node at `path` of `shape` come from: the root's, or a computed relationship's */
  private rowsAt(shape: ResultShape | null, path: readonly string[]): FunctionRows | undefined {
    let rows = this.rootRows
    let node = shape
    for (let i = 1; i <= path.length; i++) {
      const embed = node?.embeds.find((e) => e.path.join('\0') === path.slice(0, i).join('\0'))
      if (!node || !embed) return undefined
      // upstream finds the computed relationships of a node by (request schema, relation name)
      rows =
        node.relation.schema === this.requestSchema
          ? computedRowsOf(this.context, embed, node.relation)
          : undefined
      node = embed.shape
    }
    return rows
  }

  /**
   * The value of a column of the rows of a function (the root of an RPC, a computed relationship): what the trace of its
   * body proves of the column, with what the file declares of it, by the stored column the trace found and by the
   * function. `undefined` for an `OUT` column or composite attribute that nothing is known of. `nullable` is the planner's,
   * and `valueOnly` leaves the NULL out: what an aggregate or a JSON path reads is the value, its NULL is another's to say.
   */
  private functionColumn(
    prov: Extract<FieldProvenance, { kind: 'plain' | 'outColumn' | 'compositeAttribute' }>,
    pgType: string | null,
    nullable: boolean,
    rows: FunctionRows | undefined,
    valueOnly = false,
    last = false
  ): string | undefined {
    const name = rowColumnName(prov)!
    // the rows of a function are not the table's: a declaration about the table's column reaches them only where the
    // trace of the body found the column is the stored one unchanged
    // a name that several columns of the rows have reaches a proof or a declaration only as the column the response
    // presents: any other is what the planner says of it
    const presented = presents(rows, name, pgType, last)
    const routine = presented ? this.routineColumn(name, rows) : undefined
    const traced = presented ? this.traced(name, rows) : undefined
    const origin = traced?.source
    if (prov.kind === 'plain') {
      // a function can return rows its table's constraints would refuse: no JSON Schema type, always nullable,
      // unless the trace of its body proves the column
      const k = this.columnOf(prov.source, origin)
      const bypass = origin === undefined || !this.isJson(pgType)
      const column = this.derived(k.column, pgType, bypass)
      if (!traced) return this.context.overrides.rowType([], column, !valueOnly, NO_FLOOR, routine)
      const refs = declarableBy(prov.source, traced)
      return this.tracedColumn(refs, traced, rows, column, routine, valueOnly)
    }
    const ty = pgType === null ? 'unknown' : tsTypeOf(pgType, this.context.types)
    if (traced) {
      // the rows of a function the trace of its body covers: a traced stored column keeps its identity
      const column = origin ? this.derived(origin, pgType, !this.isJson(pgType)) : ty
      return this.tracedColumn(origin ? [origin] : [], traced, rows, column, routine, valueOnly)
    }
    // a function the body of which was not traced: its rows are the planner's, but the file can declare columns
    return routine ? this.rowOf(ty, !valueOnly && nullable, routine) : undefined
  }

  /**
   * A scalar function read as a field of a table (`select('title, excerpt')`): the result the file declares of it, its
   * value and whether it can be NULL, `undefined` when it declares nothing that reaches it. `nullable` is the planner's.
   */
  private computed(
    prov: Extract<FieldProvenance, { kind: 'computed' }>,
    nullable: boolean
  ): { value: string; nullable: boolean } | undefined {
    const routine = computedRoutine(this.context, prov.function, prov.relation)
    if (!routine || routine.result.kind === 'table') return undefined
    const row = resultRowType(routine.result, this.context.types)
    // the select supplies the row, the first argument, and leaves out every other: one that defaults to NULL is sent as
    // NULL (arguments are told apart by position, as an unnamed one has no name)
    const sendsNull = leavesOutNullDefault(routine, (_, i) => i === 0)
    return this.context.overrides.returned(routine.signature.id, row, nullable, sendsNull)
  }

  /** What the trace of the function body says about its output column, when the rows of the field's node have a trace. */
  private traced(column: string, rows: FunctionRows | undefined): TracedColumn | undefined {
    return rows?.traced ? (rows.columns.get(column) ?? { nullable: true }) : undefined
  }

  /** The verdict of the trace for an `OUT` column or composite attribute of the rows of a function, when there is one */
  private tracedOf(
    prov: FieldProvenance,
    rows: FunctionRows | undefined
  ): TracedColumn | undefined {
    return prov.kind === 'outColumn'
      ? this.traced(prov.column, rows)
      : prov.kind === 'compositeAttribute'
        ? this.traced(prov.attribute, rows)
        : undefined
  }

  /**
   * A column of the rows of a function the trace of its body has a verdict on: what the overrides file declares of the
   * first of the columns `refs` it is tied to that has a declaration holds for it, and what it declares of the field of
   * the function. The column's own NULL goes when the file declares it never NULL and the trace found every NULL of it
   * is the stored column's own (`storedNull`); what the query makes (an outer join, a NULL constant, a null single
   * composite), and the NULL of an expression of a view's column, stays (`rowNulls`). `valueOnly` leaves the NULL out.
   */
  private tracedColumn(
    refs: readonly ColumnRef[],
    traced: TracedColumn,
    rows: FunctionRows | undefined,
    column: string,
    routine: RoutineColumn | undefined,
    valueOnly: boolean
  ): string {
    const { nullable, floor } = rowNulls(this.context.overrides, refs, traced, rows)
    return this.context.overrides.rowType(refs, column, !valueOnly && nullable, floor, routine)
  }

  /** A computed column of the rows of a function, or one the trace could not tie to a stored column. */
  private rowOf(ty: string, nullable: boolean, routine: RoutineColumn | undefined): string {
    return (
      this.context.overrides.declaredRow([], ty, nullable, NO_FLOOR, routine) ??
      (nullable ? orNull(ty) : ty)
    )
  }

  /** The column of the overload that has the rows, for what the file declares of it. */
  private routineColumn(column: string, rows: FunctionRows | undefined): RoutineColumn | undefined {
    return rows?.routine === undefined ? undefined : { routine: rows.routine, column }
  }

  private isJson(pgType: string | null): boolean {
    return pgType !== null && isJsonType(pgType, this.context.types)
  }

  private learnDomain(field: ShapeField): void {
    if (field.pgType && field.baseType && field.baseType !== field.pgType) {
      rememberDomain(this.context.domains, field.pgType, field.baseType)
    }
  }

  /** The key of a column: the stored column the trace of a function body found, else what the view traces say. */
  private columnOf(
    source: ColumnRef,
    stored?: ColumnRef
  ): {
    column: ColumnRef
    nullable?: boolean
  } {
    if (stored) return { column: stored }
    return columnKeyOf(this.context, source)
  }

  /**
   * The column a plain field of the root is typed by. The row an INSTEAD OF trigger returns is not the view's query: it is
   * the column's own type, NULL, but for what a view above the trigger enforces itself (`columnKeyOf`).
   */
  private rowColumn(
    source: ColumnRef,
    triggered: boolean
  ): { column: ColumnRef; nullable?: boolean } {
    return triggered ? columnKeyOf(this.context, source, true) : this.columnOf(source)
  }

  private derived(column: ColumnRef, pgType: string | null, bypassSchema = false): string {
    return derivedType(this.context, column, pgType, bypassSchema)
  }

  /** `data->a->>b`: the indexed value, typed against the column's own (possibly JSON Schema derived) type */
  private jsonPath(
    prov: Extract<FieldProvenance, { kind: 'jsonPath' }>,
    rows: FunctionRows | undefined,
    triggered = false
  ): string | undefined {
    if (prov.path.length === 0) return undefined
    const base = prov.of
    const walk = (walked: string): string =>
      jsonValueType(this.context.importFrom, walked, prov.path)
    if (base.kind === 'computed') {
      // the planner reads a computed field as nullable
      const declared = this.computed(base, true)
      return declared && walk(declared.nullable ? orNull(declared.value) : declared.value)
    }
    if (base.kind !== 'plain' && base.kind !== 'outColumn' && base.kind !== 'compositeAttribute') {
      return undefined
    }
    if (base.kind !== 'plain' || base.functionRows === true) {
      // a column of the rows of a function, as the row has it: the stored column the trace found, and what the file
      // declares of it. Without the trace the type of an `OUT` column or composite attribute is unknown, so only a value
      // the file declares for it can be walked
      const name =
        base.kind === 'plain'
          ? base.source.column
          : base.kind === 'outColumn'
            ? base.column
            : base.attribute
      // the type of a column is not known here to tell the column the response presents from another of its name
      if (rows?.shared.has(name)) return undefined
      const source = base.kind === 'plain' ? base.source : this.traced(name, rows)?.source
      let pgType: string | null = null
      if (source) {
        const star = this.context.plans.get(relationKey(source.schema, source.relation))
        pgType = star?.find((f) => f.name === source.column)?.pgType ?? 'jsonb'
      } else {
        const routine = this.routineColumn(name, rows)
        if (!routine || !this.context.overrides.declaresRowValue(routine)) return undefined
      }
      const walked = this.functionColumn(base, pgType, true, rows)
      return walked === undefined ? undefined : walk(walked)
    }
    const star = this.context.plans.get(relationKey(base.source.schema, base.source.relation))
    const column = star?.find((f) => f.name === base.source.column)
    const k = this.rowColumn(base.source, triggered)
    const columnType = this.derived(k.column, column?.pgType ?? 'jsonb', triggered)
    // a path through a column that can be NULL is NULL: the value the path walks starts from the column as the row has it
    const nullable = k.nullable ?? column?.nullable ?? true
    // the path walks the shape the overrides file declares for the column, when it declares one
    return walk(this.context.overrides.type(base.source, 'read', columnType, nullable))
  }
}

/**
 * The value type a filter on a column compares against (design v5 section 4.2): resolved as a select of the column is,
 * through the traces, the declared claims of the column or of the function whose rows it is, and the JSON path walked.
 * `undefined` for a JSON path nothing is known of.
 */
export function operandValueOf(
  context: SelectsContext,
  filter: ColumnFilter,
  shape: ResultShape | null,
  degraded: readonly string[],
  rows: FunctionRows | undefined,
  requestSchema: string | undefined,
  functionRoot: boolean
): string | undefined {
  return new ShapePrinter(context, degraded, rows, requestSchema, functionRoot).operand(
    filter,
    shape
  )
}

/** The row, sources and embeds of a shape. Throws `EntryError` for a shape that cannot be typed. */
export function printResultShape(
  context: SelectsContext,
  shape: ResultShape,
  degraded: readonly string[] = [],
  rows?: FunctionRows,
  /** The schema of the request: that of the root relation, except for an RPC, whose function is in it */
  requestSchema: string = shape.relation.schema,
  /** The rows are those of a function (an RPC), traced or not */
  functionRoot = false,
  /** The rows are the ones an INSTEAD OF trigger returns */
  triggerRoot = false
): PrintedShape {
  return new ShapePrinter(context, degraded, rows, requestSchema, functionRoot, triggerRoot).print(
    shape
  )
}

/** Whether a `!inner` embed is anywhere under the shape: it can drop the row the embed hangs from. */
function hasInner(shape: ResultShape): boolean {
  return shape.embeds.some((e) => e.join === 'inner' || hasInner(e.shape))
}

/** `{ id: 'id'; ... }`: the `sources` of an entry, `{}` for none. */
export function printSources(sources: readonly { name: string; type: string }[]): string {
  return sources.length === 0
    ? '{}'
    : `{ ${sources.map((s) => `${memberName(s.name)}: ${s.type}`).join('; ')} }`
}

/**
 * `rels: [...]; ` for an embed that a relation name differing from its key reaches, else nothing. A `shadow` always
 * has them: its key is no name, so the consumer finds it by its segments only.
 */
function printRels(embed: EmbedInfo): string {
  const differs = embed.rels.some((names, i) => names.length !== 1 || names[0] !== embed.path[i])
  if (!differs && !embed.shadow) return ''
  return `rels: [${embed.rels.map((names) => names.map(quote).join(' | ')).join(', ')}]; `
}

/** The `embeds` of an entry, `{}` for none; `indent` is the indentation of the line the object opens on plus 2. */
export function printEmbeds(embeds: readonly EmbedInfo[], indent: string): string {
  if (embeds.length === 0) return '{}'
  const lines = embeds.map(
    (e) =>
      `${indent}  ${memberName(embedKey(e))}: { path: ${tuple(e.path)}; ${printRels(e)}outputs: [${e.outputs.map(tuple).join(', ')}]; ${e.spread || e.contested ? 'spread: true; ' : ''}join: ${quote(e.join)}; cardinality: ${quote(e.cardinality)} }`
  )
  return `{\n${lines.join('\n')}\n${indent}}`
}

// ---------------------------------------------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------------------------------------------

function printEntry(key: string, body: string): string {
  return `    ${quote(key)}: {\n${body}\n    }`
}

function printPlanned(context: SelectsContext, entry: PlannedEntry): string | EntryError {
  let printed: PrintedShape
  try {
    const { schema, name } = entry.shape.relation
    // the row a write to a view answers with: one its own query need not accept, so what is declared of what it reads is not
    // claimed of it (an embed of the same view in the response is read through its query, and is left unclaimed too)
    // and the row of a statement an INSTEAD OF trigger takes (`t|`) is the trigger's, of which the query proves nothing
    // at all, whether the trigger is the view's own or one of a view below it: the statements it does not take are `w|`
    // and keep what the query proves
    const triggered = entry.key.startsWith('t|')
    const key = relationKey(schema, name)
    const written = triggered || (entry.key.startsWith('w|') && context.unenforcedViews.has(key))
    // the view of a statement PostgreSQL carries out is the one its write answers with (`writeTraceKey`): an embed of
    // another view in the response is read through its query
    const answer = entry.key.startsWith('w|') ? context.traces.get(writeTraceKey(key)) : undefined
    const printing = answer
      ? { ...context, traces: new Map([...context.traces, [key, answer]]) }
      : context
    const print = () =>
      printResultShape(
        printing,
        entry.shape,
        entry.degraded ?? [],
        undefined,
        schema,
        false,
        triggered
      )
    printed = context.overrides.within(
      `select ${entry.key}`,
      () => {
        const shape = written ? context.overrides.withoutReadClaims(key, print) : print()
        context.overrides.record(shape.applied)
        return shape
      },
      entry.key
    )
  } catch (error) {
    if (error instanceof EntryError) return error
    throw error
  }
  return printEntry(
    entry.key,
    [
      `      row: ${printed.row}`,
      `      base: 'inherit'`,
      `      sources: ${printSources(printed.sources)}`,
      `      embeds: ${printEmbeds(printed.embeds, '      ')}`,
    ].join('\n')
  )
}

const isError = (e: SelectsEntry): e is ErrorEntry => 'error' in e
const isRaw = (e: SelectsEntry): e is RawEntry => 'body' in e

/**
 * Prints `interface SupabaseSelects` (design v5 §5.2): a planned entry is `{ row, base, sources, embeds }`, a rejected one
 * `{ error }`, a raw one (RPC `calls`, printed by the RPC slice) its own body. Entries are sorted by key; the
 * same key twice keeps the first. Returns the complete `interface SupabaseSelects { ... }`, indented for
 * `declare global { ... }`, or an empty string without entries. A planned entry the printer cannot type is printed as
 * an error entry. Pure.
 */
export function printSelects(context: SelectsContext, entries: readonly SelectsEntry[]): string {
  const sorted = [...entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const seen = new Set<string>()
  const blocks: string[] = []
  for (const entry of sorted) {
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    if (isError(entry)) {
      blocks.push(printEntry(entry.key, `      error: ${quoteDouble(entry.error)}`))
    } else if (isRaw(entry)) {
      blocks.push(printEntry(entry.key, entry.body))
    } else {
      const text = printPlanned(context, entry)
      if (text instanceof EntryError) {
        const error = `unresolved select item ${text.message}`
        blocks.push(printEntry(entry.key, `      error: ${quoteDouble(error)}`))
      } else {
        blocks.push(text)
      }
    }
  }
  if (blocks.length === 0) return ''
  return `  interface SupabaseSelects {\n${blocks.join('\n')}\n  }`
}
