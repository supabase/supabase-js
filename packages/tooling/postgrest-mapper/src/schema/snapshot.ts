import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { canonicalJson, sortKeys } from './canonical'
import { SchemaAcquisitionError, messageOf } from './errors'
import { redactConfig } from './postgrest'
import { SUPPLEMENTARY_FORMAT } from './types'
import type { AcquiredSchema, SchemaDeps, SchemaFs, Supplementary } from './types'

/**
 * The snapshot file format (design v3 §4.2). Format 2 added the `updatable` fact of every column: a snapshot of format 1
 * has none, and would read as a catalog in which no column of a view can be written, so it is refused, not read.
 * Format 3 made `insteadTriggers` of a relation one fact per statement (`{ insert, update }`, a boolean before): a
 * snapshot of format 2 would read as a catalog without any trigger, which proves a view's predicates it cannot.
 * Format 4 added `notNull` to every type: a snapshot of format 3 would read as a catalog in which no domain refuses NULL,
 * and an rpc argument of such a domain would take a NULL the database rejects.
 * Format 5 added the `signature` of every function and the `rowType` of every relation, both as the server spells them
 * (a snapshot of format 4 would be named by a list of keywords that is the server's of one version), and
 * `insteadTriggersBelow` of every relation (a snapshot of format 4 would read as a view that no trigger below takes a
 * write of, which proves the queries of the views below of a row the trigger returned).
 * Format 6 added `rowSecurity` and `enforcedKeys` of every relation: a snapshot of format 5 would read as tables no
 * policy can hide a row of, which a join's proof relies on, so it is refused, not read.
 * Format 7 added `nullDefaults` of every function: a snapshot of format 6 would read as a catalog in which no default is
 * NULL, and a STRICT function declared never NULL would let a call leave out an argument that sends one.
 * Format 8 narrowed `insteadTriggersBelow` to the trigger views a write to the view is rewritten to (one that only a
 * predicate mentions is no trigger below): a snapshot of format 7 can hold the wider classification, which is read as
 * saved, and would give a view the nullable inputs of a trigger no write reaches.
 * Format 9 records the kind of a view's `checkOption` (`local` or `cascaded`) instead of whether it has one: a snapshot of
 * format 8 cannot say whether a check option enforces the predicates of the views below it.
 * Format 10 added `insteadDeleteRules` and `insteadDeleteRulesBelow` of every relation: a snapshot of format 9 would read
 * as a catalog in which no rule takes a DELETE, and a DELETE an INSTEAD rule takes would be answered with the row the
 * view reads, which the rule's RETURNING list does not have to.
 * Format 11 made `insteadRules` and `insteadRulesBelow` of a relation one fact per statement (`{ insert, update, delete }`,
 * a boolean for the INSERT and the UPDATE together before), and dropped `insteadDeleteRules` and
 * `insteadDeleteRulesBelow` for the `delete` of those: a snapshot of format 10 would read as a catalog in which no rule
 * takes an INSERT or an UPDATE of its own, and one an INSTEAD rule takes would be answered with the row the relation
 * stores, which the rule's RETURNING list does not have to.
 * Format 12 added `catalogTypes` to the supplementary, the names of the types `pg_catalog` has: a snapshot of format 11
 * has no inventory, so a bare type name of a function body that the catalog owns and the tracer does not read could not
 * be told from an application type of a lookalike name (`pg_tag`, `_void`).
 * Format 13 left a statement PostgreSQL refuses outright out of `updatable` and `insteadRules`: a view whose only INSTEAD
 * rule for it is conditional, with no unconditional rule and no INSTEAD OF trigger beside it, is no view that statement
 * can write. A snapshot of format 12 counts that rule as a taker of the statement, and would give the view the columns an
 * interception receives, a computed one included, for a statement that fails whatever it carries.
 * Format 14: format 13 can keep a lower trigger for a statement the view itself refuses (`insteadTriggersBelow`).
 */
export const SNAPSHOT_FORMAT = 14

/**
 * A frozen acquisition, committed next to the code so that CI needs neither Docker nor a database. It contains no
 * credentials: the config is redacted (`redactConfig`) and nothing else carries a connection string.
 */
export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT
  postgrest: { release: string; commit?: string }
  pgVersionNum: number
  /** `postgrest --dump-config`, redacted */
  config: Record<string, unknown>
  supplementaryFormat: typeof SUPPLEMENTARY_FORMAT
  supplementary: Supplementary
  /** `postgrest --dump-schema`, verbatim apart from key order */
  dump: unknown
}

export const defaultFs: SchemaFs = {
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: (path, data) => writeFile(path, data, 'utf8'),
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
}

export function snapshotFromSchema(schema: AcquiredSchema): Snapshot {
  const snapshot: Snapshot = {
    format: SNAPSHOT_FORMAT,
    postgrest: { release: schema.postgrestVersion },
    pgVersionNum: schema.pgVersionNum,
    config: redactConfig(schema.config),
    supplementaryFormat: SUPPLEMENTARY_FORMAT,
    supplementary: schema.supplementary,
    dump: JSON.parse(schema.dump),
  }
  if (schema.postgrestCommit) snapshot.postgrest.commit = schema.postgrestCommit
  return snapshot
}

export function schemaFromSnapshot(snapshot: Snapshot): AcquiredSchema {
  const schema: AcquiredSchema = {
    dump: canonicalJson(snapshot.dump),
    config: snapshot.config,
    pgVersionNum: snapshot.pgVersionNum,
    postgrestVersion: snapshot.postgrest.release,
    supplementary: snapshot.supplementary,
  }
  if (snapshot.postgrest.commit) schema.postgrestCommit = snapshot.postgrest.commit
  return schema
}

/**
 * The exact file text: top-level keys in format order, every nested object key-sorted, two-space indent, a final
 * newline. The same data always gives the same bytes.
 */
export function serializeSnapshot(snapshot: Snapshot): string {
  const ordered = {
    format: snapshot.format,
    postgrest: sortKeys(snapshot.postgrest),
    pgVersionNum: snapshot.pgVersionNum,
    config: sortKeys(snapshot.config),
    supplementaryFormat: snapshot.supplementaryFormat,
    supplementary: sortKeys(snapshot.supplementary),
    dump: sortKeys(snapshot.dump),
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const SUPPLEMENTARY_ARRAYS = [
  'relations',
  'referencedRelations',
  'composites',
  'foreignKeys',
  'referencedForeignKeys',
  'inheritanceParents',
  'referencedInheritanceParents',
  'userOperators',
  'userFunctions',
  'functions',
  'searchPathFunctions',
  'types',
  'casts',
  'aggregates',
  'implicitCasts',
  'enums',
  'referencedEnums',
  'referencedTypes',
  'jsonSchemaChecks',
] as const

/**
 * The write facts of a relation, which decide the statements a view takes and what it answers with: a snapshot without
 * one, or with one of another shape, would read as a relation no write can reach or one no trigger takes.
 */
const RELATION_BOOLEANS = ['rowSecurity'] as const
const RELATION_STATEMENTS = {
  updatable: ['insert', 'update', 'delete'],
  insteadTriggers: ['insert', 'update'],
  insteadTriggersBelow: ['insert', 'update'],
  insteadRules: ['insert', 'update', 'delete'],
  insteadRulesBelow: ['insert', 'update', 'delete'],
} as const

function checkWriteFacts(
  relation: Record<string, unknown>,
  path: string,
  bad: (path: string, expected: string) => void
): void {
  for (const key of RELATION_BOOLEANS) {
    if (typeof relation[key] !== 'boolean') bad(`${path}.${key}`, 'a boolean')
  }
  if (
    relation.checkOption !== null &&
    relation.checkOption !== 'local' &&
    relation.checkOption !== 'cascaded'
  )
    bad(`${path}.checkOption`, "'local', 'cascaded' or null")
  if (typeof relation.rowType !== 'string') bad(`${path}.rowType`, 'a type name')
  if (!Array.isArray(relation.enforcedKeys)) bad(`${path}.enforcedKeys`, 'an array')
  else {
    // a key is read as it is written: columns the referenced ones do not pair up with would prove a join that is none
    const names = (v: unknown): v is string[] =>
      Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'string')
    relation.enforcedKeys.forEach((key, i) => {
      if (
        !isRecord(key) ||
        typeof key.referencedSchema !== 'string' ||
        typeof key.referencedTable !== 'string' ||
        !names(key.columns) ||
        !names(key.referencedColumns) ||
        key.columns.length !== key.referencedColumns.length ||
        new Set(key.referencedColumns).size !== key.referencedColumns.length
      ) {
        bad(
          `${path}.enforcedKeys[${i}]`,
          'a key with the referenced schema and table, and as many referencing as distinct referenced column names'
        )
      }
    })
  }
  for (const [key, statements] of Object.entries(RELATION_STATEMENTS)) {
    const value = relation[key]
    if (!isRecord(value)) {
      bad(`${path}.${key}`, `an object with a boolean per statement (${statements.join(', ')})`)
      continue
    }
    for (const statement of statements) {
      if (typeof value[statement] !== 'boolean') bad(`${path}.${key}.${statement}`, 'a boolean')
    }
  }
  const columns = relation.columns
  if (!Array.isArray(columns)) bad(`${path}.columns`, 'an array')
  else {
    columns.forEach((column, i) => {
      if (!isRecord(column) || typeof column.updatable !== 'boolean') {
        bad(`${path}.columns[${i}].updatable`, 'a boolean')
      }
    })
  }
}

/** Parses and validates snapshot text. Every problem names its location. */
export function parseSnapshot(text: string, label = 'snapshot'): Snapshot {
  const problems: string[] = []
  const bad = (path: string, expected: string) => problems.push(`${path}: expected ${expected}`)

  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new SchemaAcquisitionError(
      'snapshot-invalid',
      `${label} is not valid JSON: ${messageOf(error)}`
    )
  }
  if (!isRecord(value)) {
    throw new SchemaAcquisitionError('snapshot-invalid', `${label}: expected a JSON object`)
  }
  if (value.format !== SNAPSHOT_FORMAT) {
    throw new SchemaAcquisitionError(
      'snapshot-invalid',
      `${label}: unsupported snapshot format ${JSON.stringify(value.format)} (this version reads format ${SNAPSHOT_FORMAT}); re-acquire the snapshot`
    )
  }
  const postgrest = value.postgrest
  if (!isRecord(postgrest) || typeof postgrest.release !== 'string' || !postgrest.release) {
    bad('postgrest.release', 'a non-empty string')
  } else if (postgrest.commit !== undefined && typeof postgrest.commit !== 'string') {
    bad('postgrest.commit', 'a string when present')
  }
  if (!Number.isInteger(value.pgVersionNum)) bad('pgVersionNum', 'an integer such as 170004')
  if (!isRecord(value.config)) bad('config', 'an object of PostgREST config keys')
  else if (value.config['db-schemas'] === undefined) bad('config.db-schemas', 'the exposed schemas')
  if (value.supplementaryFormat !== SUPPLEMENTARY_FORMAT) {
    bad('supplementaryFormat', `${SUPPLEMENTARY_FORMAT}`)
  }
  const supplementary = value.supplementary
  if (!isRecord(supplementary)) {
    bad('supplementary', 'an object')
  } else {
    if (supplementary.format !== SUPPLEMENTARY_FORMAT)
      bad('supplementary.format', `${SUPPLEMENTARY_FORMAT}`)
    const schemas = supplementary.schemas
    if (!Array.isArray(schemas) || schemas.some((s) => typeof s !== 'string'))
      bad('supplementary.schemas', 'an array of schema names')
    const catalogTypes = supplementary.catalogTypes
    if (!Array.isArray(catalogTypes) || catalogTypes.some((s) => typeof s !== 'string'))
      bad('supplementary.catalogTypes', 'an array of type names')
    for (const key of SUPPLEMENTARY_ARRAYS) {
      const list = supplementary[key]
      if (!Array.isArray(list)) bad(`supplementary.${key}`, 'an array')
      else {
        const index = list.findIndex((item) => !isRecord(item))
        if (index >= 0) bad(`supplementary.${key}[${index}]`, 'an object')
        else if (key === 'relations' || key === 'referencedRelations') {
          list.forEach((item, i) => checkWriteFacts(item, `supplementary.${key}[${i}]`, bad))
        } else if (key === 'functions') {
          list.forEach((item, i) => {
            if (typeof item.signature !== 'string')
              bad(`supplementary.functions[${i}].signature`, 'a function signature')
            if (typeof item.strict !== 'boolean')
              bad(`supplementary.functions[${i}].strict`, 'a boolean')
            if (
              !Array.isArray(item.nullDefaults) ||
              !Array.isArray(item.argTypes) ||
              item.nullDefaults.length !== item.argTypes.length ||
              item.nullDefaults.some((d: unknown) => typeof d !== 'boolean')
            )
              bad(`supplementary.functions[${i}].nullDefaults`, 'one boolean per input argument')
            else if (
              !Number.isInteger(item.defaults) ||
              item.defaults < 0 ||
              item.defaults > item.argTypes.length
            )
              bad(`supplementary.functions[${i}].defaults`, 'an integer up to the input arguments')
            else if (
              item.nullDefaults.some(
                (d: boolean, k: number) => d && k < item.argTypes.length - item.defaults
              )
            )
              bad(
                `supplementary.functions[${i}].nullDefaults`,
                'NULL defaults among the trailing arguments that have a default'
              )
          })
        } else if (key === 'types' || key === 'referencedTypes') {
          list.forEach((item, i) => {
            if (typeof item.notNull !== 'boolean')
              bad(`supplementary.${key}[${i}].notNull`, 'a boolean')
          })
        }
      }
    }
  }
  if (!isRecord(value.dump)) bad('dump', 'the object printed by `postgrest --dump-schema`')

  if (problems.length > 0) {
    throw new SchemaAcquisitionError(
      'snapshot-invalid',
      `${label} is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`
    )
  }
  return value as unknown as Snapshot
}

// ---------------------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------------------

async function readText(path: string, fs: SchemaFs): Promise<string> {
  try {
    return await fs.readFile(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    throw new SchemaAcquisitionError(
      code === 'ENOENT' ? 'snapshot-missing' : 'snapshot-io',
      code === 'ENOENT'
        ? `snapshot ${path} does not exist; create it with writeSnapshot`
        : `cannot read snapshot ${path}: ${messageOf(error)}`
    )
  }
}

/** Reads and validates a snapshot file. */
export async function readSnapshot(path: string, deps: SchemaDeps = {}): Promise<Snapshot> {
  return parseSnapshot(await readText(path, deps.fs ?? defaultFs), `snapshot ${path}`)
}

export interface WriteSnapshotResult {
  /** `false` when the file already held exactly these bytes (it is then left untouched) */
  changed: boolean
}

/** Writes the snapshot of `schema` to `path`, creating parent directories. */
export async function writeSnapshot(
  path: string,
  schema: AcquiredSchema,
  deps: SchemaDeps = {}
): Promise<WriteSnapshotResult> {
  const fs = deps.fs ?? defaultFs
  const text = serializeSnapshot(snapshotFromSchema(schema))
  const existing = await fs.readFile(path).catch(() => undefined)
  if (existing === text) return { changed: false }
  try {
    await fs.mkdir(dirname(path))
    await fs.writeFile(path, text)
  } catch (error) {
    throw new SchemaAcquisitionError(
      'snapshot-io',
      `cannot write snapshot ${path}: ${messageOf(error)}`
    )
  }
  return { changed: true }
}

/** One place where the committed snapshot and a fresh acquisition disagree. */
export interface SnapshotDifference {
  /** JSON pointer-like location, for example `/supplementary/functions/3/source` */
  path: string
  kind: 'added' | 'removed' | 'changed'
}

export type SnapshotCheck =
  | { ok: true }
  | {
      ok: false
      reason: 'missing' | 'invalid' | 'drift'
      message: string
      /** At most `MAX_DIFFERENCES`, in document order; empty unless `reason` is `drift` */
      differences: SnapshotDifference[]
    }

export const MAX_DIFFERENCES = 50

function diff(a: unknown, b: unknown, path: string, out: SnapshotDifference[]): void {
  if (out.length >= MAX_DIFFERENCES) return
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) out.push({ path: `${path}/${i}`, kind: 'added' })
      else if (i >= b.length) out.push({ path: `${path}/${i}`, kind: 'removed' })
      else diff(a[i], b[i], `${path}/${i}`, out)
    }
  } else if (isRecord(a) && isRecord(b)) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!Object.hasOwn(a, key)) out.push({ path: `${path}/${key}`, kind: 'added' })
      else if (!Object.hasOwn(b, key)) out.push({ path: `${path}/${key}`, kind: 'removed' })
      else diff(a[key], b[key], `${path}/${key}`, out)
    }
  } else if (JSON.stringify(a) !== JSON.stringify(b)) {
    out.push({ path: path || '/', kind: 'changed' })
  }
}

/**
 * `snapshot --check`: compares the file at `path` with a fresh acquisition and reports; it never writes. `ok` means
 * the file is byte-identical to what `writeSnapshot` would write.
 */
export async function checkSnapshot(
  path: string,
  schema: AcquiredSchema,
  deps: SchemaDeps = {}
): Promise<SnapshotCheck> {
  const fs = deps.fs ?? defaultFs
  const fresh = snapshotFromSchema(schema)
  const freshText = serializeSnapshot(fresh)
  let text: string
  try {
    text = await readText(path, fs)
  } catch (error) {
    const message = messageOf(error)
    const missing = error instanceof SchemaAcquisitionError && error.code === 'snapshot-missing'
    return { ok: false, reason: missing ? 'missing' : 'invalid', message, differences: [] }
  }
  if (text === freshText) return { ok: true }
  let committed: Snapshot
  try {
    committed = parseSnapshot(text, `snapshot ${path}`)
  } catch (error) {
    return { ok: false, reason: 'invalid', message: messageOf(error), differences: [] }
  }
  const differences: SnapshotDifference[] = []
  diff(committed, fresh, '', differences)
  return {
    ok: false,
    reason: 'drift',
    message:
      differences.length > 0
        ? `snapshot ${path} is out of date: ${differences.length >= MAX_DIFFERENCES ? `${MAX_DIFFERENCES}+` : differences.length} difference(s), first at ${differences[0].path}`
        : `snapshot ${path} differs from the canonical form only in formatting`,
    differences,
  }
}
