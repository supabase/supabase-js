import { PgParser } from '@supabase/pg-parser'
import { relationKey } from '../keys'
import type { SupplementaryRelation } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

/**
 * The relation a view selects from when it is nothing but `SELECT ... FROM one_relation [WHERE ...]`: the one
 * PostgreSQL rewrites a write to the view to (`relationKey`). A join, a set operation or a subquery in FROM has none. A
 * relation only the WHERE or a target-list sublink mentions is read, never written. `null`: no single relation (a join,
 * a set operation, a subquery in FROM); `undefined`: the definition could not be parsed.
 */
export type WriteTarget = string | null | undefined

/** The `WriteTarget` of a view, from its definition: each is parsed once */
export type WriteTargets = (view: SupplementaryRelation) => Promise<WriteTarget>

async function writeTargetOf(parser: PgParser<17>, viewDefinition: string): Promise<WriteTarget> {
  const parsed = await parser.parse(viewDefinition)
  if (parsed.error) return undefined
  const stmts = parsed.tree.stmts as Node[] | undefined
  const select: Node = stmts?.length === 1 ? stmts[0]?.stmt?.SelectStmt : undefined
  const from: Node[] | undefined = select?.fromClause
  if (!select || select.larg || select.rarg || from?.length !== 1) return null
  const range: Node = from[0]?.RangeVar
  return range?.schemaname && range.relname ? relationKey(range.schemaname, range.relname) : null
}

export async function createWriteTargets(): Promise<WriteTargets> {
  const parser = new PgParser<17>({ version: 17 })
  await parser.ready
  const targets = new Map<string, WriteTarget>()
  return async (view) => {
    const key = relationKey(view.schema, view.name)
    if (!targets.has(key)) targets.set(key, await writeTargetOf(parser, view.viewDefinition ?? ''))
    return targets.get(key)
  }
}

/** What a write through a view checks of the row it stores and answers with. */
export interface WriteEnforcement {
  /**
   * The views of the write chain (`relationKey`) whose predicates the write does not enforce: the row it stores and
   * answers with can be one a read of them rejects.
   */
  unenforced: ReadonlySet<string>
  /** Whether the write bypasses a predicate: `unenforced` is not empty, or the chain goes on where the walk cannot see */
  bypass: boolean
}

/**
 * The chain PostgreSQL rewrites a write to `view` through, and the predicates it enforces on the way
 * (`rewriteHandler.c`: a layer adds its WHERE to the check options of the query when it has a CHECK OPTION, or a CASCADED
 * one above it makes it; a rule of a relation takes the write before any view is rewritten). From the view down through
 * the one relation each selects from:
 *
 * - An INSTEAD rule takes the write and PostgreSQL drops the rewritten query, with every check option collected above:
 *   nothing of the chain is enforced.
 * - An INSTEAD OF trigger takes the write: nothing at or below the layer is enforced, and the options of the layers above
 *   it check the row the trigger returns.
 * - A view PostgreSQL updates by itself enforces its predicates when it has a CHECK OPTION (LOCAL or CASCADED), or a
 *   CASCADED one above it does: that one makes every layer below behave as if it had one too.
 * - A table ends the chain.
 *
 * The INSTEAD facts say a relation takes a write, whichever statement: one that takes only the INSERT is treated as taking
 * the UPDATE too (the answer errs towards enforcing less). A layer the walk cannot see (outside the catalog, or a
 * definition that does not parse) ends it, and the SQL's own account of the rules below the view (`insteadRulesBelow`)
 * says whether they void the options.
 */
export async function writeEnforcement(
  view: SupplementaryRelation,
  relations: ReadonlyMap<string, SupplementaryRelation>,
  targetOf: WriteTargets
): Promise<WriteEnforcement> {
  const layers: string[] = []
  const enforced = new Set<string>()
  const seen = new Set<string>()
  let cascaded = false
  let taken = false
  let ruled = false
  let blind = false
  for (let layer: SupplementaryRelation | undefined = view; layer; ) {
    const key = relationKey(layer.schema, layer.name)
    if (seen.has(key)) break
    seen.add(key)
    if (layer.insteadRules) ruled = taken = true
    if (layer.kind !== 'v') break
    layers.push(key)
    if (layer.insteadTriggers.insert || layer.insteadTriggers.update) taken = true
    if (!taken) {
      cascaded ||= layer.checkOption === 'cascaded'
      if (cascaded || layer.checkOption === 'local') enforced.add(key)
    }
    const target = await targetOf(layer)
    if (target === null) break
    layer = target === undefined ? undefined : relations.get(target)
    blind = layer === undefined
  }
  if (ruled || (blind && view.insteadRulesBelow)) enforced.clear()
  const unenforced = new Set(layers.filter((key) => !enforced.has(key)))
  return { unenforced, bypass: unenforced.size > 0 || blind }
}
