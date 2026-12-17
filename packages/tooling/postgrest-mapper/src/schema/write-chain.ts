import { PgParser } from '@supabase/pg-parser'
import { relationKey } from '../keys'
import type { SupplementaryRelation } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

/** What a write through a view needs of its definition. */
export interface ViewShape {
  /**
   * The relation PostgreSQL rewrites a write to the view to (`relationKey`) when the definition is nothing but
   * `SELECT ... FROM one_relation [WHERE ...]`. A relation only the WHERE or a target-list sublink mentions is read, never
   * written. `null`: no single relation (a join, a set operation, a subquery in FROM); `undefined`: the definition could
   * not be parsed.
   */
  target: string | null | undefined
  /**
   * Whether the view has a predicate a write can bypass. A view PostgreSQL updates by itself has one row filter, its WHERE
   * (`view_query_is_auto_updatable`: one FROM item, no DISTINCT, aggregate or set operation), so one without has none. A
   * definition that is not `SELECT ... FROM one_relation` counts as having one.
   */
  filtered: boolean
  /** Every relation the definition mentions at any depth: subqueries in FROM, joins, CTEs, set operations and sublinks */
  reads: ReadonlySet<string>
}

/** The `ViewShape` of a view, from its definition: each is parsed once */
export type WriteTargets = (view: SupplementaryRelation) => Promise<ViewShape>

function relationsRead(node: Node, into: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) relationsRead(item, into)
  } else if (node !== null && typeof node === 'object') {
    for (const [name, child] of Object.entries<Node>(node)) {
      // an unqualified name is a CTE: the search path is empty, so every relation is qualified
      if (name === 'RangeVar') {
        if (child.schemaname && child.relname)
          into.add(relationKey(child.schemaname, child.relname))
      } else relationsRead(child, into)
    }
  }
  return into
}

async function shapeOf(parser: PgParser<17>, viewDefinition: string): Promise<ViewShape> {
  const parsed = await parser.parse(viewDefinition)
  if (parsed.error) return { target: undefined, filtered: true, reads: new Set() }
  const stmts = parsed.tree.stmts as Node[] | undefined
  const select: Node = stmts?.length === 1 ? stmts[0]?.stmt?.SelectStmt : undefined
  const from: Node[] | undefined = select?.fromClause
  const range: Node =
    select && !select.larg && !select.rarg && from?.length === 1 ? from[0]?.RangeVar : undefined
  const target =
    range?.schemaname && range.relname ? relationKey(range.schemaname, range.relname) : null
  return {
    target,
    filtered: target === null || Boolean(select.whereClause),
    reads: relationsRead(parsed.tree, new Set()),
  }
}

export async function createWriteTargets(): Promise<WriteTargets> {
  const parser = new PgParser<17>({ version: 17 })
  await parser.ready
  const shapes = new Map<string, ViewShape>()
  return async (view) => {
    const key = relationKey(view.schema, view.name)
    let shape = shapes.get(key)
    if (!shape) shapes.set(key, (shape = await shapeOf(parser, view.viewDefinition ?? '')))
    return shape
  }
}

/** What a write through a view checks of the row it stores and answers with. */
export interface WriteEnforcement {
  /**
   * The views (`relationKey`) whose predicates the write does not enforce: the row it stores and answers with can be one a
   * read of them rejects. A view without a predicate is not one, unless a rule or a trigger takes the write at it or above.
   */
  unenforced: ReadonlySet<string>
  /**
   * Whether the write bypasses a predicate: `unenforced` is not empty, a rule or a trigger takes the write, or the chain
   * goes on where the walk cannot see
   */
  bypass: boolean
}

/**
 * The chain PostgreSQL rewrites a `statement` to `view` through, and the predicates it enforces on the way
 * (`rewriteHandler.c`: a layer adds its WHERE to the check options of the query when it has a CHECK OPTION, or a CASCADED
 * one above it makes it, for an INSERT or an UPDATE; a rule of a relation takes the write before any view is rewritten).
 * From the view down through the one relation each selects from, up to the layer that takes the statement:
 *
 * - An INSTEAD rule takes the write and PostgreSQL drops the rewritten query, with every check option collected above:
 *   nothing of the chain is enforced.
 * - An INSTEAD OF trigger takes the statement it is for (`view_has_instead_trigger` asks for the event), and the options of
 *   the layers above it check the row the trigger returns. A trigger for the other statement takes nothing of this one:
 *   the walk passes through the layer, and what it finds further down (a rule, say) is as much part of this statement's
 *   chain as if the trigger was not there.
 * - A view PostgreSQL updates by itself enforces its predicates when it has a CHECK OPTION (LOCAL or CASCADED), or a
 *   CASCADED one above it does: that one makes every layer below behave as if it had one too.
 * - A table ends the chain.
 *
 * A layer the write does not enforce bypasses something only if it has a predicate: a view PostgreSQL updates by itself
 * filters rows with its WHERE alone, so without one there is nothing to bypass. The layer that takes the write answers
 * with whatever the rule or the trigger returns, so nothing its definition reads constrains the row: that layer and every
 * relation reachable from its definition (views through views, in any shape: a subquery in FROM, a join, a CTE, a set
 * operation) is unenforced, a predicate or not.
 *
 * Whether a rule takes a statement is not told per statement for an INSERT or an UPDATE (`insteadRules` holds for either
 * kind): one counts as taking both, which can only enforce less, since a rule voids the options. A DELETE rule is told
 * apart (`insteadDeleteRules`), and only that one takes a DELETE: no check option applies to a DELETE, so the walk of one
 * leaves unenforced exactly the layers a rule takes, as it does for the other statements, and nothing else (a layer
 * filters the rows it deletes, and the rows it returns are the ones it read). A layer the walk cannot see (outside the
 * catalog, or a definition that does not parse) ends it, and the SQL's own account of the rules below the view
 * (`insteadRulesBelow`, `insteadDeleteRulesBelow`) says whether they void the options.
 */
export async function writeEnforcement(
  view: SupplementaryRelation,
  relations: ReadonlyMap<string, SupplementaryRelation>,
  targetOf: WriteTargets,
  statement: 'insert' | 'update' | 'delete'
): Promise<WriteEnforcement> {
  const deleting = statement === 'delete'
  const above: { key: string; layer: SupplementaryRelation; filtered: boolean }[] = []
  const seen = new Set<string>()
  let taken: SupplementaryRelation | undefined
  let blind = false
  for (let layer: SupplementaryRelation | undefined = view; layer; ) {
    const key = relationKey(layer.schema, layer.name)
    if (seen.has(key)) break
    seen.add(key)
    if (
      deleting ? layer.insteadDeleteRules : layer.insteadRules || layer.insteadTriggers[statement]
    ) {
      taken = layer
      break
    }
    if (layer.kind !== 'v') break
    const { target, filtered } = await targetOf(layer)
    above.push({ key, layer, filtered })
    if (target === null) break
    layer = target === undefined ? undefined : relations.get(target)
    blind = layer === undefined
  }
  const ruled = taken
    ? deleting || taken.insteadRules
    : blind && (deleting ? view.insteadDeleteRulesBelow : view.insteadRulesBelow)
  const unenforced = new Set<string>()
  let cascaded = false
  for (const { key, layer, filtered } of above) {
    cascaded ||= layer.checkOption === 'cascaded'
    if (filtered && (ruled || (!deleting && !(cascaded || layer.checkOption === 'local'))))
      unenforced.add(key)
  }
  for (const reading = taken?.kind === 'v' ? [taken] : []; reading.length > 0; ) {
    const layer = reading.pop()!
    const key = relationKey(layer.schema, layer.name)
    if (unenforced.has(key)) continue
    unenforced.add(key)
    for (const read of (await targetOf(layer)).reads) {
      const next = relations.get(read)
      if (next?.kind === 'v') reading.push(next)
    }
  }
  return { unenforced, bypass: unenforced.size > 0 || taken !== undefined || blind }
}

/**
 * The answer a relation gives for several statements at once, when it has one: it leaves unenforced the views any of the
 * `walks` does, and bypasses where any does.
 */
export const anyOfEnforcements = (walks: readonly WriteEnforcement[]): WriteEnforcement => ({
  unenforced: new Set(walks.flatMap((walk) => [...walk.unenforced])),
  bypass: walks.some((walk) => walk.bypass),
})
