import { dirname, resolve } from 'node:path'
import type { PlanRequest } from '@supabase/postgrest-planner'
import {
  DEFAULT_POLL_INTERVAL_MS,
  DiagnosticCode,
  isOverridesCode,
  validateOptions,
} from '../content-mapper/options'
import type { PostgrestMapperOptions, SchemaSourceOptions } from '../content-mapper/options'
import { hashOptions } from '../content-mapper/hash'
import type {
  GenerateProjectParams,
  GenerateProjectResult,
  ProjectGenerator,
} from '../content-mapper/generator'
import type { MapperDiagnostic, OptionDiagnostic } from '../content-mapper/protocol'
import { createPlannerHost, isHostFailure, judgeReleases } from '../host'
import type { PlannerHost, ReleaseClaim, ReleaseVerdict } from '../host'
import {
  buildRoutineDescriptors,
  callRoutineOf,
  createSelectsContext,
  plannerErrorMessage,
  printDatabase,
  printModule,
  printPrivateTypes,
  printOperands,
  printRpcEntry,
  printSelects,
  printedRelations,
  routineOfCall,
  routineSignatures,
  triggerViewsOf,
} from '../printer'
import {
  DEFAULT_OVERRIDES_FILE,
  emitOverrides,
  fingerprintOf,
  prepareOverrides,
} from '../overrides'
import type { OverridesOutput, OverridesSource } from '../overrides'
import { findObsoleteSidecars } from '../overrides/obsolete'
import { relationKey } from '../keys'
import type {
  CallOutcome,
  CallRange,
  OperandInput,
  RpcCall,
  RpcRange,
  SelectsEntry,
} from '../printer'
import { FALLBACK_PAIR_LIMIT } from '../methods'
import { ModuleGraph } from '../modules'
import { scanFiles } from '../scanner'
import {
  SchemaAcquisitionError,
  acquireSchema,
  connectPg,
  exposedSchemas,
  schemaInputFingerprint,
} from '../schema'
import { computedVias, readRelationships, readTables } from '../schema/relationships'
import { defaultFs } from '../schema/snapshot'
import type { AcquiredSchema, SchemaDeps, SchemaFs, SchemaSource } from '../schema'
import { createTracer } from '../tracer'
import type { Tracer } from '../tracer'
import { WarnedRequests } from '../warned'
import {
  FAILING_COVERAGE,
  type CoverageEntry,
  type CoverageKind,
  type FunctionTarget,
  type RpcMethod,
} from '../types'
import {
  CACHE_FORMAT,
  cacheDirectoryOf,
  createPlanCache,
  deserializeContext,
  refreshStampOf,
  serializeContext,
} from './cache'
import type { CacheFile, PlanCache, StoredPlan } from './cache'
import { planDatabase } from './database'
import type { DatabasePlanContext } from './database'
import { loadModules } from './imports'
import { plannerStampOf } from './planner-stamp'
import { createSchemaPoller, takeFingerprint } from './poll'
import type { SchemaPoller } from './poll'
import { displayPath, findSupabaseConfigDir, nodeProjectFs, resolveProjectFiles } from './project'
import type { ProjectFs } from './project'
import {
  callIdOf,
  canEnumerate,
  operandRequestOf,
  planKeysOf,
  planOperandsOf,
  planRequestOf,
  planRpcOf,
  rpcRequestOf,
  variantsOf,
} from './requests'
import type { RpcPlanKey } from './requests'

/**
 * Bump when what the cache stores, or what the printer prints from it, changes. It is part of the identity and of
 * the cache validity, so the TypeScript server and the disk cache both see a new generator as a new input.
 */
export const GENERATOR_REVISION = 55

export interface GeneratorLogger {
  debug(message: string): void
  warn(message: string): void
}

const noop = (): void => undefined
const silent: GeneratorLogger = { debug: noop, warn: noop }

/** The file system the generator reads sources and writes its cache with. */
export type GeneratorFs = ProjectFs & SchemaFs

export const nodeGeneratorFs: GeneratorFs = { ...nodeProjectFs, ...defaultFs }

/** Everything the generator touches outside itself; every field has a production default. */
export interface GeneratorDeps {
  /** Sources, snapshots and the cache. Defaults to `node:fs` */
  fs?: GeneratorFs
  /**
   * Process execution and database access of the schema sources (`connect` also opens the connection that watches a
   * live source for changes). `fs` is taken from the field above
   */
  schema?: Omit<SchemaDeps, 'fs' | 'onResolvedDbUrl'>
  /** Where `postgrest.dbUrlEnv` is read. Defaults to `process.env` */
  env?: Record<string, string | undefined>
  /** Directory of a project without a tsconfig. Defaults to `process.cwd()` */
  cwd?: string
  /** `postgrest-planner.wasm`. Defaults to the planner package's own build */
  wasmPath?: string
  /** Starts the planner host, once, on the first cache miss. Defaults to `createPlannerHost({ wasmPath })` */
  createHost?: () => PlannerHost
  /** Starts the SQL tracer, once, when a schema is planned for the first time. Defaults to `createTracer` */
  createTracer?: () => Promise<Tracer>
  /** Identifies the planner build for the cache. Defaults to the wasm's size and mtime and the wrapper's content */
  plannerStamp?: () => Promise<string>
  /** Where the cache lives. Defaults to `<project>/node_modules/.cache/postgrest-mapper`; `false` turns it off */
  cacheDirectory?: ((projectDir: string) => string) | false
  logger?: GeneratorLogger
}

/** How the planner's work was obtained: `hit` all from the cache, `partial` some keys were planned, `miss` everything. */
export type CacheOutcome = 'hit' | 'partial' | 'miss' | 'disabled'

export interface GenerateOutput extends GenerateProjectResult {
  /**
   * What was planned: the `SupabaseSelects` keys of relation chains before the ones dropped as speculative, and an id
   * per rpc call and per operand request
   */
  keys: string[]
  cache: CacheOutcome
  /**
   * The directories the scan of the sources listed (absolute paths): a file created in one of them, or a directory
   * created below one, can change what is scanned. Empty when the run stopped before scanning
   */
  scannedDirectories: string[]
  /**
   * The directories and script files the scan met in those directories, left out ones included (absolute paths): an
   * entry of a scanned directory that is not among them appeared after the scan. Empty when the run stopped before
   * scanning
   */
  scannedEntries: string[]
  /**
   * The source files the scan read successfully (absolute paths): one of them that is gone once it is watched was
   * deleted after the scan. A file that was never there (an explicit `files` root not created yet) is not among
   * them. Empty when the run stopped before scanning
   */
  scannedSources: string[]
  /**
   * The calls the scanner found and did not plan, that fail the run (`FAILING_COVERAGE`) and that the project's
   * `unresolved` option does not accept: an unresolved select, relation, function or operand, a discarded widening.
   * The module is complete for everything else, so it is still served; whoever runs the generator decides what a
   * finding costs (the CLI exits non-zero, the content mapper reports a diagnostic)
   */
  coverage: CoverageFinding[]
  /**
   * Problems that do not stop the module: a configured or server release of another patch than the planner's
   * (another line is a `PlannerIncompatible` diagnostic and an empty module; the message names where the release was
   * read: the running local stack, a database-URL dump image or a snapshot), and every other finding of the scan
   * (`<file>:<line>:<column> <kind>: <reason>`): an unconnected select, an escaped builder, a speculative pairing,
   * an accepted call
   */
  warnings: string[]
  /**
   * What the `overrides` option adds to the run, once its file was read: the assertions for a module that is checked
   * itself, and the two files written next to the overrides file. Absent without the option, or when the file could not be
   * read (a diagnostic says so)
   */
  overrides?: OverridesOutput
  /**
   * The fingerprint of the overrides file the run read (its path and its text), valid or not. Absent when there was
   * none to read: a module printed with one is not the module of a run without it, and one that imports a path is not
   * the module of a run that reads the same text from another
   */
  overridesFingerprint?: string
  /**
   * Absolute paths of the check files and manifests the generator wrote for an overrides file that no longer exists,
   * found next to the tsconfig and next to the overrides file the run looked for. Only what the generator provably
   * wrote is listed. Absent when the run stopped before the overrides file was looked for
   */
  obsoleteSidecars?: string[]
}

/** One call of the project that was not planned, located. */
export interface CoverageFinding {
  kind: CoverageKind
  /** The `DiagnosticCode` of the finding */
  code: number
  /** Absolute path */
  file: string
  /** 1-based */
  line: number
  /** 1-based */
  column: number
  /** Why it is not planned, as `<kind>: <reason>` */
  message: string
}

/**
 * What a call of an rpc root answers with, over every key set it may send: `rows` when each answers with a set, `other`
 * when one does not (or the call is not known to), `mixed` when its maybe-keys (the ones whose value the scanner does not
 * see) decide between a set and something else.
 */
export type RpcAnswer = 'rows' | 'other' | 'mixed'

/**
 * Sorts what the scan classified into what fails the run and what is only reported. A finding of a failing kind that
 * the `unresolved` option accepts (same file, same kind) is reported as accepted. An acceptance that matches nothing is
 * reported too: it outlived the code it was for.
 *
 * A finding that names the calls of its rpc root (`CoverageEntry.rpc`) is dropped when `answerOf` says each of them is
 * planned and answers with a set: a root filter, `limit`, `range` or `order` keeps its array and its row type. It is a
 * warning, not a finding, when no call is known to answer with anything else but some answer with a set for the key sets
 * they may send (`mixed`), or the finding is one that only some key sets give (`CoverageEntry.partial`): which one the
 * request takes depends on a key whose value the scanner does not see, so only a finding that every key set gives is a
 * failure. That warning is a warning of the request like any the scanner
 * gives (`WarnedRequests`): a finding of the same request (`CoverageEntry.request`) that takes effect after it is no
 * finding, and one that takes effect before it stands.
 */
export function judgeCoverage(
  entries: readonly CoverageEntry[],
  dispositions: NonNullable<PostgrestMapperOptions['unresolved']>,
  projectDir: string,
  answerOf: (call: FunctionTarget) => RpcAnswer
): { failures: CoverageFinding[]; warnings: string[] } {
  const failures: CoverageFinding[] = []
  const warnings: string[] = []
  const used = new Set<number>()
  // a call sent with HEAD alone has no body: its consumer's data is `null` and the SDK reads none, so no row a filter
  // removes can contradict a type (the scanner maps a head that is a proven literal, written in the options of `rpc` or
  // of a select on a call that sends GET, to HEAD, and every planned method of a call whose proven method is GET;
  // precision loss: a head or a method that is not a literal is not known); a call of
  // another method is graded as before, and the plan of the call itself stays its own
  const answered = entries.map((entry) =>
    entry.rpc?.map((call) => (call.method === 'HEAD' ? 'rows' : answerOf(call)))
  )
  // a finding that only some key sets give is a warning of its request, which is not traced further: what takes effect
  // on it after the warning is no finding (`WarnedRequests`, as the scanner reads its own warnings)
  const mixed = entries.map((entry, i) => {
    const answers = answered[i]
    return (
      FAILING_COVERAGE.has(entry.kind) &&
      answers !== undefined &&
      !answers.every((a) => a === 'rows') &&
      (entry.partial || !answers.includes('other'))
    )
  })
  const warned = new WarnedRequests<string>()
  entries.forEach((entry, i) => {
    if (mixed[i] && entry.request) warned.warn(entry.request.id, entry.request.at)
  })
  entries.forEach((entry, i) => {
    const answers = answered[i]
    if (answers?.every((a) => a === 'rows')) return
    if (entry.request && FAILING_COVERAGE.has(entry.kind)) {
      // the entry that warns is the first warning of its request, or one that comes later and is not reported twice
      const first = warned.first(entry.request.id)
      if (
        first !== undefined &&
        (mixed[i] ? entry.request.at > first : entry.request.at >= first)
      ) {
        return
      }
    }
    const { fileName, line, column } = entry.location
    const where = `${displayPath(projectDir, fileName)}:${line}:${column}`
    const text = `${entry.kind}: ${entry.reason}`
    const accepted = dispositions.findIndex(
      (d) => d.kind === entry.kind && resolve(projectDir, d.file) === resolve(fileName)
    )
    if (!FAILING_COVERAGE.has(entry.kind)) {
      warnings.push(`${where} ${text}`)
    } else if (mixed[i]) {
      warnings.push(
        `${where} escaped-builder: ${entry.reason}, unless the call is sent with a key set that answers with a set${entry.partial ? ' or sends nothing' : ''}: the key sets it may send depend on a value the scanner does not see`
      )
    } else if (accepted >= 0) {
      used.add(accepted)
      warnings.push(`${where} ${text} (accepted: ${dispositions[accepted]!.reason})`)
    } else {
      failures.push({
        kind: entry.kind,
        code:
          entry.kind === 'discarded-widening'
            ? DiagnosticCode.DiscardedWidening
            : DiagnosticCode.UnresolvedCall,
        file: fileName,
        line,
        column,
        message: text,
      })
    }
  })
  dispositions.forEach((d, index) => {
    if (!used.has(index)) {
      warnings.push(`the unresolved option accepts ${d.kind} in ${d.file}, which has none`)
    }
  })
  return { failures, warnings }
}

export interface Generator {
  generate(
    params: Pick<GenerateProjectParams, 'configFileName' | 'options'> & {
      /**
       * Who wants the live schema kept fresh. A generate with a holder, a live schema source, a disk cache and a
       * `pollIntervalMs` above zero starts (or keeps) the poller of that schema, which watches the database for DDL
       * and writes the refresh stamp when it changes; the poller lives while some holder is on it. Without a holder
       * nothing is polled.
       */
      holder?: string
      /**
       * Absolute path of the declaration file the text is written to: the overrides file is imported relative to it.
       * Absent, the text names the overrides file by its absolute path (a module that is not a file of the project)
       */
      moduleFile?: string
    }
  ): Promise<GenerateOutput>
  /** Takes the holder off every poller; a poller left without holders stops */
  release(holder: string): void
  /**
   * Stops the pollers and the planner host, and forgets the live schemas, which nothing watches any more. The generator
   * can be used again: the next miss starts a new host and acquires the schema again
   */
  close(): Promise<void>
}

const EMPTY_MODULE = 'export {}\n'

/** The options as far as the output depends on them: `pollIntervalMs` only paces the poller and is in no hash. */
function identityOf(options: PostgrestMapperOptions): PostgrestMapperOptions {
  if (!('pollIntervalMs' in options.schema)) return options
  const schema: Record<string, unknown> = { ...options.schema }
  delete schema.pollIntervalMs
  return { ...options, schema: schema as unknown as SchemaSourceOptions }
}

const pollIntervalOf = (options: PostgrestMapperOptions): number => {
  const { schema } = options
  if (schema.source === 'snapshot') return 0
  return schema.pollIntervalMs === false ? 0 : (schema.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
}

/**
 * One request to plan. `select`: a relation's `SupabaseSelects` entry, stored with its shape; `call`: an rpc call, stored
 * with everything the printer reads of it; `operand`: an operand request, stored the same, with its filters.
 */
interface PlanItem {
  id: string
  request: PlanRequest
  kind: 'select' | 'call' | 'operand'
}

interface SchemaOk {
  ok: true
  acquired: AcquiredSchema
  /** Hash of everything of the schema that can change the output */
  id: string
  watched: string[]
}
interface SchemaFailure {
  ok: false
  watched: string[]
  diagnostic?: string
  optionDiagnostic?: OptionDiagnostic
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export function createGenerator(deps: GeneratorDeps = {}): Generator {
  const fs = deps.fs ?? nodeGeneratorFs
  const logger = deps.logger ?? silent
  const env = deps.env ?? process.env
  const cwd = deps.cwd ?? process.cwd()

  // ---- state shared by every project of the process
  const schemas = new Map<
    string,
    {
      stamp: string
      pending: Promise<SchemaOk | SchemaFailure>
      /** Where the acquisition read the catalog: kept here for the poller, in no result, hash or message */
      dbUrl?: string
      /** The database's fingerprint from before the schema was dumped: the poller's baseline */
      baseline?: string
    }
  >()
  /** One poller per live schema, alive while a holder is on it */
  const pollers = new Map<string, { poller: SchemaPoller; holders: Set<string> }>()
  /** Generations running per live schema: its poller does not write the stamp under one */
  const running = new Map<string, number>()
  let host: PlannerHost | undefined
  let tracer: Promise<Tracer> | undefined
  let stamp: Promise<string> | undefined
  let loadedSchema: string | undefined
  let queue: Promise<unknown> = Promise.resolve()

  // the planner package is only loaded when a plan is needed: a cache hit never touches it
  const wasmPath = (): string =>
    deps.wasmPath ??
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (
      require('@supabase/postgrest-planner') as typeof import('@supabase/postgrest-planner')
    ).defaultWasmPath()
  const plannerStamp = (): Promise<string> =>
    (stamp ??= (deps.plannerStamp ?? defaultStamp(wasmPath))())
  const getHost = (): PlannerHost =>
    (host ??= (
      deps.createHost ??
      (() => createPlannerHost({ ...(deps.wasmPath ? { wasmPath: deps.wasmPath } : {}), logger }))
    )())
  const getTracer = (): Promise<Tracer> => (tracer ??= (deps.createTracer ?? createTracer)())

  /** One planner at a time: a host holds one schema, and loading replaces it */
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  // ---- schema
  const sourceOf = async (
    options: PostgrestMapperOptions,
    projectDir: string
  ): Promise<{ source: SchemaSource; watched: string[] } | SchemaFailure> => {
    const schema = options.schema
    if (schema.source === 'snapshot') {
      const path = resolve(projectDir, schema.path)
      return { source: { source: 'snapshot', path }, watched: [path] }
    }
    if (schema.source === 'postgrest') {
      const dbUrl = env[schema.dbUrlEnv]
      if (!dbUrl) {
        return {
          ok: false,
          watched: [],
          optionDiagnostic: {
            path: ['schema', 'dbUrlEnv'],
            code: DiagnosticCode.InvalidOption,
            messageText: `The environment variable '${schema.dbUrlEnv}' is not set.`,
          },
        }
      }
      return {
        source: { source: 'postgrest', dbUrl, ...(schema.config ? { config: schema.config } : {}) },
        watched: [],
      }
    }
    return {
      source: { source: 'supabase-local', workdir: await findSupabaseWorkdir(projectDir) },
      watched: [],
    }
  }

  /** The nearest directory upwards that holds `supabase/config.toml`, else the project's own */
  const findSupabaseWorkdir = async (projectDir: string): Promise<string> =>
    (await findSupabaseConfigDir(fs, projectDir)) ?? projectDir

  const acquire = async (
    options: PostgrestMapperOptions,
    projectDir: string,
    onDbUrl?: (url: string) => void | Promise<void>
  ): Promise<SchemaOk | SchemaFailure> => {
    const resolved = await sourceOf(options, projectDir)
    if ('ok' in resolved) return resolved
    const { source, watched } = resolved
    try {
      logger.debug(`acquiring the schema from ${source.source}`)
      const acquired = await acquireSchema(source, {
        ...deps.schema,
        fs,
        ...(onDbUrl ? { onResolvedDbUrl: onDbUrl } : {}),
      })
      return { ok: true, acquired, id: hashOptions(acquired), watched }
    } catch (error) {
      const message = messageOf(error)
      if (error instanceof SchemaAcquisitionError && error.code.startsWith('snapshot-')) {
        return {
          ok: false,
          watched,
          optionDiagnostic: {
            path: ['schema', 'path'],
            code: DiagnosticCode.InvalidOption,
            messageText: message,
          },
        }
      }
      return { ok: false, watched, diagnostic: `the schema could not be acquired: ${message}` }
    }
  }

  /**
   * A snapshot is read at every open (it is a file the project watches and it is cheap); a live source is acquired
   * once per process and source, because it costs a container round trip and a database connection. It is acquired
   * again when the project's refresh stamp changed: `refresh` in another process cannot reach this one's memory.
   */
  const schemaFor = async (
    options: PostgrestMapperOptions,
    projectDir: string,
    stampPath: string | undefined,
    key: string | undefined,
    polled: boolean
  ): Promise<SchemaOk | SchemaFailure> => {
    if (key === undefined) return acquire(options, projectDir)
    const stamp = stampPath === undefined ? '' : await fs.readFile(stampPath).catch(() => '')
    let entry = schemas.get(key)
    if (!entry || entry.stamp !== stamp) {
      const created: NonNullable<typeof entry> = {
        stamp,
        pending: undefined as unknown as Promise<SchemaOk | SchemaFailure>,
      }
      created.pending = acquire(options, projectDir, async (url) => {
        created.dbUrl = url
        // before the dump: a change after this is seen by the poller even when its first probe fails
        if (polled) created.baseline = await takeFingerprint(url, deps.schema?.connect ?? connectPg)
      })
      entry = created
      schemas.set(key, entry)
    }
    const result = await entry.pending
    if (!result.ok && schemas.get(key) === entry) schemas.delete(key) // a failure is retried at the next open
    return result
  }
  /** What a live schema is memoised under (a snapshot has none): the source and where it is read, never `pollIntervalMs` */
  const schemaKeyOf = (options: PostgrestMapperOptions, projectDir: string): string | undefined =>
    options.schema.source === 'snapshot'
      ? undefined
      : hashOptions({ schema: identityOf(options).schema, projectDir, db: dbKey(options) })
  const dbKey = (options: PostgrestMapperOptions): string | undefined =>
    options.schema.source === 'postgrest'
      ? hashOptions(env[options.schema.dbUrlEnv] ?? '')
      : undefined

  // ---- polling
  const leave = (key: string, holder: string): void => {
    const entry = pollers.get(key)
    if (!entry) return
    entry.holders.delete(holder)
    if (entry.holders.size > 0) return
    pollers.delete(key)
    void entry.poller.stop()
    // nothing watches the database any more, so the schema read from it can no longer be trusted: the next open reads it again
    schemas.delete(key)
  }
  /**
   * The latest generate per holder: one that was superseded (the holder generated again) or released (the holder is
   * gone) while it acquired the schema must not take a hold the newer state did not ask for
   */
  const latest = new Map<string, symbol>()
  const release = (holder: string): void => {
    latest.delete(holder)
    for (const key of [...pollers.keys()]) leave(key, holder)
  }
  /** Puts `holder` on the poller of `key`, starting it when the schema's last acquisition resolved a database */
  const hold = (
    key: string,
    holder: string,
    intervalMs: number,
    stampPath: string,
    schemaFs: GeneratorFs
  ): void => {
    const { dbUrl: url, baseline } = schemas.get(key) ?? {}
    if (url === undefined) return
    let entry = pollers.get(key)
    if (entry) {
      entry.poller.setUrl(url, baseline)
      entry.poller.setInterval(intervalMs)
    } else {
      entry = {
        poller: createSchemaPoller({
          url,
          intervalMs,
          stampPath,
          ...(baseline === undefined ? {} : { baseline }),
          connect: deps.schema?.connect ?? connectPg,
          fs: schemaFs,
          logger,
          busy: () => (running.get(key) ?? 0) > 0,
        }),
        holders: new Set(),
      }
      pollers.set(key, entry)
    }
    entry.holders.add(holder)
  }

  // ---- planning
  interface Planned {
    entries: Map<string, StoredPlan>
    context: DatabasePlanContext
    cache: CacheOutcome
    failures: string[]
    /** Releases of another patch than the planner's */
    warnings: string[]
  }

  interface PlanFailure {
    failure: string
    code: number
  }

  const incompatible = (verdict: ReleaseVerdict): PlanFailure => ({
    failure: verdict.failures.join('; '),
    code: DiagnosticCode.PlannerIncompatible,
  })

  const plan = async (
    acquired: AcquiredSchema,
    schemaId: string,
    keys: PlanItem[],
    cache: PlanCache | undefined,
    claims: ReleaseClaim[]
  ): Promise<Planned | PlanFailure> => {
    const cached = await cache?.read(schemaId)
    const entries = new Map<string, StoredPlan>()
    for (const k of keys) {
      const stored = cached?.entries[k.id]
      if (stored) entries.set(k.id, stored)
    }
    const missing = keys.filter((k) => !entries.has(k.id))
    let context = cached ? deserializeContext(cached.context) : undefined
    if (cached && context && missing.length === 0) {
      logger.debug(`cache hit: ${keys.length} keys of schema ${schemaId.slice(0, 12)}`)
      const verdict = judgeReleases(cached.plannerRelease, claims)
      if (verdict.failures.length > 0) return incompatible(verdict)
      return {
        entries,
        context,
        cache: 'hit',
        failures: [],
        warnings: verdict.warnings,
      }
    }

    return exclusive(async () => {
      const h = getHost()
      const info = await h.info()
      if (!info.ok) {
        return {
          failure:
            `the planner could not start: ${info.error.code ?? ''} ${info.error.message ?? ''}`.trim(),
          code: DiagnosticCode.PlannerUnavailable,
        }
      }
      const verdict = judgeReleases(info.postgrest.version, claims)
      if (verdict.failures.length > 0) return incompatible(verdict)
      if (loadedSchema !== schemaId) {
        loadedSchema = undefined
        const loaded = await h.load(acquired)
        if (!loaded.ok) {
          return {
            failure:
              `the planner could not load the schema: ${loaded.error.code ?? ''} ${loaded.error.message ?? ''}`.trim(),
            code: DiagnosticCode.PlannerUnavailable,
          }
        }
        loadedSchema = schemaId
      }
      const failures: string[] = []
      if (!context) {
        const planned = await planDatabase({
          acquired,
          host: h,
          tracer: await getTracer(),
          // the non-info notes come back in `warnings`: the logger only keeps the debug trail
          logger: { ...logger, warn: (message) => logger.debug(message) },
        })
        context = planned
        // a relation the host could not plan is missing from the context: the output reports it and the run is not cached
        for (const name of planned.failures) failures.push(`select=* of ${name}`)
      }
      if (missing.length > 0) {
        logger.debug(`planning ${missing.length} of ${keys.length} keys`)
        const results = await h.planMany(missing.map((k) => k.request))
        missing.forEach((k, i) => {
          const result = results[i]!
          if (isHostFailure(result)) {
            failures.push(`${k.id}: ${plannerErrorMessage(result as never)}`)
            return
          }
          if (!result.ok) {
            entries.set(k.id, {
              error: plannerErrorMessage(result),
              code: typeof result.error.code === 'string' ? result.error.code : null,
            })
          } else if (k.kind === 'select') {
            entries.set(
              k.id,
              result.shape
                ? { shape: result.shape, degraded: result.degraded ?? [] }
                : { error: 'the planner returned no result shape for this select', code: null }
            )
          } else {
            entries.set(k.id, {
              call: {
                form: result.form ?? null,
                shape: result.shape ?? null,
                rpc: result.rpc ?? null,
                routine: result.action === 'rpc' ? callRoutineOf(result.routine) : null,
                filters: k.kind === 'operand' ? (result.filters ?? []) : [],
                degraded: result.degraded ?? [],
              },
            })
          }
        })
      }
      const file: CacheFile = {
        format: CACHE_FORMAT,
        generator: GENERATOR_REVISION,
        planner: await plannerStamp(),
        plannerRelease: info.postgrest.version,
        schema: schemaId,
        context: serializeContext(context),
        entries: Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : 1))),
      }
      if (failures.length === 0) await cache?.write(file)
      return {
        entries,
        context,
        cache:
          cache === undefined
            ? ('disabled' as const)
            : cached
              ? ('partial' as const)
              : ('miss' as const),
        failures,
        warnings: verdict.warnings,
      }
    })
  }

  // ---- one project
  const generate: Generator['generate'] = async (params) => {
    const key = schemaKeyOf(
      params.options,
      params.configFileName ? dirname(params.configFileName) : cwd
    )
    if (key !== undefined) running.set(key, (running.get(key) ?? 0) + 1)
    try {
      return await generateOne(params, key)
    } finally {
      if (key !== undefined) {
        const left = (running.get(key) ?? 1) - 1
        if (left > 0) running.set(key, left)
        else running.delete(key)
      }
    }
  }

  const generateOne = async (
    { configFileName, options, holder, moduleFile }: Parameters<Generator['generate']>[0],
    key: string | undefined
  ): Promise<GenerateOutput> => {
    const projectDir = configFileName ? dirname(configFileName) : cwd
    const diagnostics: MapperDiagnostic[] = []
    let scannedDirectories: string[] = []
    let scannedEntries: string[] = []
    let scannedSources: string[] = []
    const report = (code: number, messageText: string): void => {
      diagnostics.push({ code, messageText, start: 0, length: 0 })
    }
    const empty = (
      identity: unknown,
      watchedFiles: readonly string[],
      optionDiagnostics: OptionDiagnostic[] = []
    ): GenerateOutput => ({
      identity: hashOptions({
        generator: GENERATOR_REVISION,
        failure: identity,
        options: identityOf(options),
      }),
      watchedFiles,
      text: EMPTY_MODULE,
      diagnostics,
      optionDiagnostics,
      keys: [],
      cache: 'disabled',
      scannedDirectories,
      scannedEntries,
      scannedSources,
      coverage: [],
      warnings: [],
    })

    const cacheDirectory =
      deps.cacheDirectory === false
        ? undefined
        : (deps.cacheDirectory ?? cacheDirectoryOf)(projectDir)
    // what `refresh` touches: only a live source is held in memory, so only it depends on the stamp
    const stampPath =
      cacheDirectory !== undefined && options.schema.source !== 'snapshot'
        ? refreshStampOf(cacheDirectory)
        : undefined
    // a holder polls only a live schema it can tell the others about (the stamp) and that was asked to be polled
    const pollIntervalMs = pollIntervalOf(options)
    const polled =
      holder !== undefined && key !== undefined && stampPath !== undefined && pollIntervalMs > 0
    const turn = Symbol(holder)
    if (holder !== undefined) {
      latest.set(holder, turn)
      for (const k of [...pollers.keys()]) if (!polled || k !== key) leave(k, holder)
    }
    const schema = await schemaFor(options, projectDir, stampPath, key, polled)
    if (schema.ok && polled && latest.get(holder) === turn) {
      hold(key, holder, pollIntervalMs, stampPath, fs)
    }
    const schemaWatched = [...schema.watched, ...(stampPath ? [stampPath] : [])]
    if (!schema.ok) {
      if (schema.diagnostic) report(DiagnosticCode.SchemaUnavailable, schema.diagnostic)
      return empty(
        schema.diagnostic ?? schema.optionDiagnostic?.messageText ?? 'schema',
        schemaWatched,
        schema.optionDiagnostic ? [schema.optionDiagnostic] : []
      )
    }
    const { acquired } = schema

    // ---- scan
    const resolved = await resolveProjectFiles(fs, {
      configFileName,
      projectDir,
      ...(options.scan ? { scan: options.scan } : {}),
    })
    scannedDirectories = resolved.directories
    scannedEntries = resolved.entries
    for (const warning of resolved.warnings) logger.warn(warning)
    // a scan that missed files must not pass for the whole project: whoever keeps the previous declarations (the
    // CLI writes nothing on a diagnostic, the content mapper keeps the last good text) is told by the diagnostic
    for (const dir of resolved.unlisted) {
      report(
        DiagnosticCode.ScanFailed,
        `could not list ${displayPath(projectDir, dir)}: the files below it are not scanned`
      )
    }
    const sources = await Promise.all(
      resolved.files.map(async (fileName) => {
        try {
          return { fileName, sourceText: await fs.readFile(fileName) }
        } catch (error) {
          report(
            DiagnosticCode.ScanFailed,
            `could not read ${displayPath(projectDir, fileName)}: ${messageOf(error)}`
          )
          return undefined
        }
      })
    )
    const read = sources.filter((s) => s !== undefined)
    scannedSources = read.map((s) => s.fileName)
    // the files the scanned ones import are read too, so a name, select or builder that lives in another module resolves
    const graph = new ModuleGraph()
    for (const source of read) graph.add(source.fileName, source.sourceText)
    const loaded = await loadModules(fs, graph, resolved.moduleResolution)
    const scan = scanFiles(read, {
      exposedSchemas: exposedSchemas(acquired.config),
      ...(options.defaultSchema ? { defaultSchema: options.defaultSchema } : {}),
      modules: graph,
    })
    for (const file of scan.files) {
      if (file.parseErrors > 0) {
        report(
          DiagnosticCode.ScanFailed,
          `${displayPath(projectDir, file.fileName)} has syntax errors: the selects it holds may be missing`
        )
      }
    }
    // which key sets to plan does not depend on what the tracer proves about a result
    const signatures = routineSignatures(buildRoutineDescriptors(acquired.supplementary))
    const selectKeys = planKeysOf(scan, triggerViewsOf(acquired.supplementary.relations))
    const rpcKeys = planRpcOf(scan, signatures)
    const operandKeys = planOperandsOf(scan, signatures)
    const items: PlanItem[] = [
      ...selectKeys.map((k) => ({ id: k.key, request: planRequestOf(k), kind: 'select' as const })),
      ...rpcKeys.map((k) => ({ id: k.id, request: rpcRequestOf(k), kind: 'call' as const })),
      ...operandKeys.map((k) => ({
        id: k.id,
        request: operandRequestOf(k),
        kind: 'operand' as const,
      })),
    ]
    const ids = items.map((k) => k.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    logger.debug(
      `scanned ${resolved.files.length} files: ${selectKeys.length} selects, ${rpcKeys.length} rpc calls, ${operandKeys.length} operands, ${scan.coverage.length} classified calls`
    )
    // the overrides file is read like a source: what it says is part of the output, so a change to it regenerates.
    // Named by the option, or `supabase.overrides.ts` next to the tsconfig when there is one: that one is not
    // required, but it is watched either way, so adding it regenerates.
    const overridesFile = resolve(projectDir, options.overrides ?? DEFAULT_OVERRIDES_FILE)
    let overridesSource: OverridesSource | undefined
    {
      const label = displayPath(projectDir, overridesFile)
      try {
        const text = await fs.readFile(overridesFile)
        overridesSource = { file: overridesFile, label, text, fingerprint: fingerprintOf(text) }
      } catch (error) {
        const absent = (error as { code?: unknown }).code === 'ENOENT'
        if (options.overrides !== undefined || !absent) {
          report(
            DiagnosticCode.OverridesUnreadable,
            `could not read the overrides file ${label}: ${messageOf(error)}`
          )
        }
      }
    }
    // what a removed overrides file left behind: next to the tsconfig, next to where it was looked for, and next to
    // the check files the program includes: an explicit `scan` narrows what is read for queries, not the program
    const programFiles =
      options.scan && configFileName
        ? (await resolveProjectFiles(fs, { configFileName, projectDir })).files
        : resolved.files
    const leftBehind = await findObsoleteSidecars(
      fs,
      [projectDir, dirname(overridesFile)],
      programFiles
    )
    const watchedFiles = [
      ...new Set([
        ...resolved.files,
        ...resolved.configFiles,
        ...loaded.modules,
        ...loaded.packageFiles,
        ...schemaWatched,
        overridesFile,
      ]),
    ].sort()

    // ---- plan
    let cache: PlanCache | undefined
    let stampValue: string
    try {
      stampValue = await plannerStamp()
    } catch (error) {
      report(
        DiagnosticCode.PlannerUnavailable,
        `the planner build could not be read: ${messageOf(error)}`
      )
      return { ...empty('planner', watchedFiles), keys: [] }
    }
    if (cacheDirectory !== undefined) {
      cache = createPlanCache({
        fs,
        directory: cacheDirectory,
        generator: GENERATOR_REVISION,
        planner: stampValue,
        logger,
      })
    }

    let planned: Awaited<ReturnType<typeof plan>>
    try {
      planned = await plan(acquired, schema.id, items, cache, [
        { what: "option 'postgrest'", release: options.postgrest },
        { what: dumpedRelease(options.schema.source), release: acquired.postgrestVersion },
      ])
    } catch (error) {
      logger.warn(`planning failed: ${messageOf(error)}`)
      report(DiagnosticCode.PlannerUnavailable, `the planner failed: ${messageOf(error)}`)
      return { ...empty(messageOf(error), watchedFiles), keys: ids }
    }
    if ('failure' in planned) {
      report(planned.code, planned.failure)
      return { ...empty(planned.failure, watchedFiles), keys: ids }
    }
    for (const failure of planned.failures) {
      report(DiagnosticCode.PlannerUnavailable, `the planner could not plan ${failure}`)
    }

    // ---- print
    const importFrom = options.importFrom
    const routines = buildRoutineDescriptors(
      acquired.supplementary,
      planned.context.routineProofs,
      readTables(acquired.dump)
    )
    const contextInput = {
      supplementary: acquired.supplementary,
      plans: planned.context.plans,
      traces: planned.context.traces,
      functions: planned.context.functions,
      routines,
      jsonSchemas: planned.context.jsonSchemas,
      ...(importFrom ? { importFrom } : {}),
    }
    const entries: SelectsEntry[] = []
    for (const k of selectKeys) {
      const stored = planned.entries.get(k.key)
      if (!stored || 'call' in stored) continue
      if ('shape' in stored) {
        entries.push({ key: k.key, shape: stored.shape, degraded: stored.degraded })
      } else if (k.speculative) {
        continue // a pairing the scanner guessed: no chain looks it up unless it is real, and then it is scanned
      } else if (stored.code === 'PGRST205' && k.schemaCount > 1) {
        continue // the relation lives in another schema of the candidates
      } else {
        entries.push({ key: k.key, error: stored.error })
      }
    }

    // ---- the calls of the rpc entries: the declarations are checked against their shapes too
    const outcomeOf = (id: string): CallOutcome | undefined => {
      const stored = planned.entries.get(id)
      if (!stored) return undefined
      if ('call' in stored) return { plan: stored.call }
      if ('error' in stored) return { error: stored.error }
      return undefined
    }
    const codeOf = (id: string): string | null => {
      const stored = planned.entries.get(id)
      return stored && 'error' in stored ? stored.code : null
    }
    /**
     * A failure the call has no entry for: a guessed key set, or a function of another schema of the candidates. `exact`
     * is true too for a key set of a range (`RpcPlanKey.ranged`), whose failure the consumer takes over the range's answer
     */
    const dropped = (id: string, exact: boolean, schemaCount: number): boolean =>
      !exact || (codeOf(id) === 'PGRST202' && schemaCount > 1)
    /** No function takes the key set (`PGRST202`) or several do (`PGRST203`): the request is an error, never a row */
    const dispatchError = (id: string): boolean =>
      codeOf(id) === 'PGRST202' || codeOf(id) === 'PGRST203'
    const rpcKeyById = new Map(rpcKeys.map((k) => [k.id, k]))
    /**
     * What a call of an rpc root answers with (`RpcAnswer`): the calls planned for its own schemas, every key set the
     * request can serialize (`variantsOf`, as `planRpcOf` planned them: a key whose value is `undefined` is not sent, so
     * the call can dispatch to the overload without it) and method, each with the root's default select. A plan that
     * failed, none for a key set, a call whose key sets cannot all be listed (`canEnumerate`), or no function of that name
     * in any of the schemas does not say it answers with a set: another overload, method or schema of the same name is
     * another call, and says nothing about this one. A key set that no overload takes or that several do (a dispatch
     * error) answers with an error, not a row, so it is left out of the grading, provided another key set has a plan;
     * any other failure to plan is `other`. Precision loss: a call whose only successful plans are a set while it can also
     * dispatch to nothing is taken as a set.
     */
    const answerOf = (target: FunctionTarget): RpcAnswer => {
      if (target.schemas === 'exposed') return 'other'
      let rows = 0
      let other = 0
      for (const schema of target.schemas) {
        const overloads = signatures.get(relationKey(schema, target.function))
        if (!overloads) continue
        if (!canEnumerate(target.keys, target.maybe ?? [], overloads)) {
          return target.maybe?.length ? 'mixed' : 'other'
        }
        for (const variant of variantsOf(target.keys, overloads, target.maybe)) {
          const k = rpcKeyById.get(
            callIdOf(
              { schema, function: target.function, keys: variant.keys, method: target.method },
              '*'
            )
          )
          if (!k) return 'other'
          const outcome = outcomeOf(k.id)
          if (
            outcome &&
            'error' in outcome &&
            (dropped(k.id, k.exact, k.schemaCount) || dispatchError(k.id))
          )
            continue
          const form = outcome && 'plan' in outcome ? outcome.plan.form : null
          if (form === 'rowset' || form === 'setof-scalar') rows++
          else other++
        }
      }
      if (other === 0) return rows > 0 ? 'rows' : 'other'
      return rows > 0 && target.maybe?.length ? 'mixed' : 'other'
    }
    const judged = judgeCoverage(scan.coverage, options.unresolved ?? [], projectDir, answerOf)
    /**
     * The ranges of the calls of each entry (`rangesOf`), once per range and method whichever call planned them, with the
     * end the planner dispatched to the range's overload (`routineOfCall`): its plan answers for every key set of the
     * range. When neither end did, the range answers opaquely (`RpcRange.call`) and a warning says so: the planner never
     * said what it answers, and no key set of it is taken to be absent.
     *
     * Invariant of the ranges: every range the consumer may need survives generation and printing, and the uncertainty
     * of a range is never turned into an absence verdict downstream. An opaque range is printed (`dynamic: true`, and the
     * transport restrictions it knows), the operand entries keep their ranges whatever became of the plans of their own
     * key sets, and a declaration is not refused for what a select with such a range might have (`EmbedFacts.unverified`).
     */
    const rangeWarnings: string[] = []
    const rangesByEntry = <K extends { id: string; entry: string; method: RpcMethod }>(
      keys: readonly (K & { ranges?: CallRange[] })[]
    ): Map<string, { range: CallRange; method: RpcMethod; end: K | undefined }[]> => {
      const grouped = new Map<
        string,
        Map<string, { range: CallRange; method: RpcMethod; ends: K[] }>
      >()
      for (const k of keys) {
        for (const range of k.ranges ?? []) {
          const byRange = grouped.get(k.entry) ?? new Map()
          grouped.set(k.entry, byRange)
          const id = JSON.stringify([range, k.method])
          const known = byRange.get(id) ?? { range, method: k.method, ends: [] }
          byRange.set(id, known)
          known.ends.push(k)
        }
      }
      const out = new Map<string, { range: CallRange; method: RpcMethod; end: K | undefined }[]>()
      for (const [entry, byRange] of grouped) {
        out.set(
          entry,
          [...byRange.values()].map(({ range, method, ends }) => {
            const end = ends.find((k) => {
              const outcome = outcomeOf(k.id)
              return (
                outcome !== undefined &&
                'plan' in outcome &&
                routineOfCall(routines, outcome.plan)?.signature.id === range.overload
              )
            })
            if (!end) {
              rangeWarnings.push(
                `${entry}: no planned key set from ${JSON.stringify(range.lo)} to ${JSON.stringify(range.hi)} (${method}) reached ${range.overload}, so their result is unknown`
              )
            }
            return { range, method, end }
          })
        )
      }
      return out
    }
    const rpcRanges = rangesByEntry(rpcKeys)
    // the selects with a range no planned key set reached (the invariant above): validation does not read their shapes
    const unverified = new Set(
      [...rpcRanges].flatMap(([entry, ranges]) => (ranges.some((r) => !r.end) ? [entry] : []))
    )
    const rpcEntries = new Map<string, { select: string; calls: RpcCall[]; ranges: RpcRange[] }>()
    const callOf = (k: RpcPlanKey, outcome: CallOutcome): RpcCall => ({
      keys: k.keys,
      method: k.method,
      outcome,
      ...(k.signature ? { signature: k.signature } : {}),
      ...(k.select === '*' ? {} : { star: outcomeOf(callIdOf(k, '*')) }),
    })
    // the group of an entry with ranges exists whatever became of its key sets' plans (a host failure leaves no outcome):
    // its ranges are printed from it, opaque when no end was verified
    for (const k of rpcKeys) {
      if (rpcRanges.has(k.entry) && !rpcEntries.has(k.entry))
        rpcEntries.set(k.entry, { select: k.select, calls: [], ranges: [] })
    }
    for (const k of rpcKeys) {
      const outcome = outcomeOf(k.id)
      if (
        !outcome ||
        ('error' in outcome && dropped(k.id, k.exact || k.ranged === true, k.schemaCount))
      )
        continue
      const group = rpcEntries.get(k.entry) ?? { select: k.select, calls: [], ranges: [] }
      rpcEntries.set(k.entry, group)
      group.calls.push(callOf(k, outcome))
    }
    for (const [entry, ranges] of rpcRanges) {
      const group = rpcEntries.get(entry)
      if (!group) continue
      group.ranges = ranges.map(({ range, method, end }) => ({
        range,
        method,
        call: end && callOf(end, outcomeOf(end.id)!),
      }))
    }
    // the declarations are checked against the same facts the types print from, then applied by the printer
    const printed = printedRelations(contextInput)
    const computedVia = computedVias(acquired.supplementary)
    const factsContext = createSelectsContext(contextInput)
    const prepared =
      overridesSource &&
      prepareOverrides(
        overridesSource,
        {
          printed,
          schemas: new Set(exposedSchemas(acquired.config)),
          types: factsContext.types,
          jsonSchemas: planned.context.jsonSchemas,
          traced: factsContext.functions,
          routines,
          relationships: readRelationships(acquired.dump, computedVia),
          computedVia,
          selects: [
            ...entries.flatMap((e) => ('shape' in e ? [{ key: e.key, shape: e.shape }] : [])),
            // the entry of an rpc is its key: what a declaration narrowed to it names, whichever call has the embed
            ...[...rpcEntries].flatMap(([key, { calls }]) =>
              calls.flatMap(({ outcome }) =>
                'plan' in outcome && outcome.plan.shape ? [{ key, shape: outcome.plan.shape }] : []
              )
            ),
          ],
          unverified,
        },
        moduleFile
      )
    for (const error of prepared?.errors ?? []) report(error.code, error.message)
    // a declaration with an error is not told apart from the ones that hold: the types print without any of them, and
    // the sidecars that describe them are not written
    const applied = prepared && prepared.errors.length === 0 ? prepared : undefined
    const database = printDatabase({
      supplementary: acquired.supplementary,
      dump: acquired.dump,
      routines,
      schemas: exposedSchemas(acquired.config),
      plans: planned.context.plans,
      traces: planned.context.traces,
      functions: planned.context.functions,
      jsonSchemas: planned.context.jsonSchemas,
      ...(applied ? { overrides: applied.overrides } : {}),
    })
    const context = createSelectsContext({
      ...contextInput,
      ...(applied ? { overrides: applied.overrides } : {}),
    })
    // ---- rpc entries and operands
    const rootFieldsOf = (id: string): ReadonlySet<string> | undefined => {
      const outcome = outcomeOf(id)
      return outcome && 'plan' in outcome && outcome.plan.shape
        ? new Set(outcome.plan.shape.fields.map((f) => f.name))
        : undefined
    }

    for (const [key, { select, calls, ranges }] of rpcEntries) {
      const printed = printRpcEntry(context, key, select, calls, ranges)
      if (printed) entries.push(printed)
    }

    const operands: OperandInput[] = []
    // the planner read the operand as the existence test of an embed (`Plan.hs` `addNullEmbedFilters`)
    const embedTest = (outcome: CallOutcome): boolean =>
      'plan' in outcome && outcome.plan.filters[0]?.kind === 'embed'
    const orderOf = (k: { via: 'column' | 'order' }): { order?: true } =>
      k.via === 'order' ? { order: true } : {}
    const rpcOperands = new Map<
      string,
      { operand: string; calls: RpcCall[]; plain: boolean; order: { order?: true } }
    >()
    const operandRanges = rangesByEntry(operandKeys.flatMap((k) => (k.kind === 'f' ? [k] : [])))
    // what the consumer reads of the operand in the row, as `OperandPlanKey` has it
    const plainOf = (
      k: Extract<(typeof operandKeys)[number], { kind: 'f' }>,
      outcome: CallOutcome | undefined
    ): boolean =>
      outcome !== undefined &&
      k.table === undefined &&
      !embedTest(outcome) &&
      rootFieldsOf(callIdOf(k, '*'))?.has(k.operand) === true
    // the group of an entry exists whatever became of its key sets' own plans (below, a failed plan the select reports
    // is not kept): its ranges are printed from it, and an operand a range answers for is not found in the row
    for (const k of operandKeys) {
      if (k.kind === 'f' && !rpcOperands.has(k.entry))
        rpcOperands.set(k.entry, { operand: k.operand, calls: [], plain: true, order: orderOf(k) })
    }
    for (const k of operandKeys) {
      const outcome = outcomeOf(k.id)
      if (!outcome) continue
      if (k.kind !== 'f') {
        const columns = planned.context.plans.get(relationKey(k.schema, k.relation))
        // a column of the row: the consumer reads the row (not that of an embed's order). Unless an embed of this
        // select takes the name: PostgREST then reads the null test as that embed's existence test
        if (
          k.table === undefined &&
          !embedTest(outcome) &&
          columns?.some((f) => f.name === k.operand)
        )
          continue
        if ('error' in outcome) {
          if (k.select !== '*' && 'error' in (outcomeOf(k.selectEntry) ?? {})) continue // the select reports it
          if (codeOf(k.id) === 'PGRST205' && k.schemaCount > 1) continue
        }
        operands.push({ key: k.entry, operand: k.operand, outcome, ...orderOf(k) })
        continue
      }
      if ('error' in outcome) {
        if (dropped(k.id, k.exact || k.ranged === true, k.schemaCount)) continue
        if (k.select !== '*' && 'error' in (outcomeOf(callIdOf(k, k.select)) ?? {})) continue
      }
      const group = rpcOperands.get(k.entry)!
      group.calls.push({
        keys: k.keys,
        method: k.method,
        outcome,
        ...(k.signature ? { signature: k.signature } : {}),
      })
      if (!plainOf(k, outcome)) group.plain = false
    }
    for (const [key, group] of rpcOperands) {
      const found = operandRanges.get(key) ?? []
      // a column of every call's row: the consumer reads the row. The ranges must say so too: a range with no
      // verified end, or whose end does not have the column in its row, is not read from the row (precision loss)
      if (group.plain && found.every((r) => r.end && plainOf(r.end, outcomeOf(r.end.id)))) continue
      const ranges = found.map(({ range, method, end }) => ({
        range,
        method,
        outcome: end && outcomeOf(end.id),
      }))
      operands.push({ key, operand: group.operand, calls: group.calls, ranges, ...group.order })
    }

    const text = printModule({
      database,
      privateTypes: printPrivateTypes(acquired.supplementary),
      selects: printSelects(context, entries),
      operands: printOperands(context, operands),
      postgrestVersion: acquired.postgrestVersion,
      ...(options.unplanned ? { unplanned: options.unplanned } : {}),
      ...(importFrom ? { importFrom } : {}),
    })

    // after the printers: the manifest says where each declaration was applied
    const overrides =
      overridesSource && applied
        ? emitOverrides({
            source: overridesSource,
            prepared: applied,
            printed,
            importFrom: importFrom ?? '@supabase/postgrest-js',
            generator: GENERATOR_REVISION,
            schemaInputFingerprint: schemaInputFingerprint(acquired),
            routineProofs: planned.context.routineProofs,
            coverage: scan.coverage,
            speculativePairings: scan.fallbacks.length,
          })
        : undefined
    // a path this run writes is not left behind: `a.mts` renamed to `a.ts` has the same manifest path
    const written = new Set([overrides?.checkFile.path, overrides?.manifest.path])
    const obsoleteSidecars = leftBehind.filter((path) => !written.has(path))

    // what the planner answered per key, not the keys asked: a plan that timed out (no entry) and the same plan once
    // it recovers are different outputs (design v5 §5.1: the identity is the sorted (key, entry digest) list). The
    // emitted text and diagnostics are hashed too: the database context and the emission decisions (a recovered
    // relation-wide plan, a speculative key becoming an error entry) change the output without changing any key's entry
    const digests = ids.map((id): [string, string | null] => {
      const stored = planned.entries.get(id)
      return [id, stored ? hashOptions(stored) : null]
    })
    const identity = hashOptions({
      schema: schema.id,
      entries: digests,
      generator: GENERATOR_REVISION,
      planner: stampValue,
      options: identityOf(options),
      importFrom,
      text,
      diagnostics,
      coverage: judged.failures,
      // the files the declarations make: the fingerprint of the overrides file is in the manifest
      overrides: overrides ? [overrides.inline, overrides.checkFile, overrides.manifest] : null,
    })
    return {
      identity,
      watchedFiles,
      text,
      diagnostics,
      optionDiagnostics: [],
      keys: ids,
      cache: planned.cache,
      scannedDirectories,
      scannedEntries,
      scannedSources,
      coverage: judged.failures,
      ...(overrides ? { overrides } : {}),
      ...(overridesSource
        ? {
            overridesFingerprint: fingerprintOf(
              `${overridesSource.file}\n${overridesSource.fingerprint}`
            ),
          }
        : {}),
      obsoleteSidecars,
      warnings: [
        ...planned.warnings,
        ...(prepared?.warnings ?? []),
        ...(overrides?.warnings ?? []),
        ...judged.warnings,
        ...rangeWarnings,
        ...scan.files
          .filter((file) => file.fallbackTruncated)
          .map(
            (file) =>
              `${displayPath(projectDir, file.fileName)} pairs more dynamic selects with tables than the ${FALLBACK_PAIR_LIMIT} planned per file: the selects of the others are not typed`
          ),
        ...planned.context.diagnostics.filter((d) => d.severity !== 'info').map((d) => d.message),
      ],
    }
  }

  return {
    generate,
    release,
    async close() {
      const closing = host
      host = undefined
      loadedSchema = undefined
      const polling = [...pollers.values()].map((entry) => entry.poller.stop())
      pollers.clear()
      schemas.clear()
      await Promise.all([closing?.close(), ...polling])
    },
  }
}

/** The wasm and the wrapper that loads it: the planner package is resolved only once a stamp is asked for */
function defaultStamp(wasmPath: () => string): () => Promise<string> {
  return async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const wrapper = dirname(require.resolve('@supabase/postgrest-planner'))
      return await plannerStampOf(wasmPath(), wrapper)
    } catch {
      return 'unknown'
    }
  }
}

/**
 * How a message names the release of the acquired schema. Only the local stack's is the server's own; the image of a
 * database-URL source is the tool that dumped the schema, which need not be what serves the database; a snapshot
 * recorded either one.
 */
function dumpedRelease(source: SchemaSourceOptions['source']): string {
  switch (source) {
    case 'supabase-local':
      return "the local stack's PostgREST release"
    case 'postgrest':
      return 'the PostgREST image the schema was dumped with'
    case 'snapshot':
      return "the snapshot's recorded PostgREST release"
  }
}

/**
 * A content-mapper generator over `createGenerator`: each project handle is a holder, so a live schema of an open
 * project is watched for DDL until `closeProject`. `close` stops the pollers and the planner host.
 */
export function createProjectGenerator(
  deps: GeneratorDeps = {}
): ProjectGenerator & { close(): Promise<void> } {
  const generator = createGenerator(deps)
  /**
   * The text of the last complete scan per handle, with the fingerprint of the overrides file it was printed with: what
   * an incomplete one keeps serving, while the overrides file is that one. The text imports the live file, so against
   * another one it indexes declarations that may be gone
   */
  const lastGood = new Map<string, { text: string; overrides: string | undefined }>()
  /**
   * The latest open per handle: one that was superseded or closed while it generated describes a state the project
   * has left, and must not become what an incomplete scan keeps serving
   */
  const latest = new Map<string, symbol>()
  const run: ProjectGenerator = async ({ configFileName, projectHandle, options }) => {
    const turn = Symbol(projectHandle)
    latest.set(projectHandle, turn)
    const generated = await generator.generate({ configFileName, options, holder: projectHandle })
    const { identity, watchedFiles, diagnostics, optionDiagnostics, warnings, coverage } = generated
    const overrides = generated.overridesFingerprint
    // the module is checked by TypeScript itself here, so the assertions on the declared values are part of it
    const text = generated.overrides?.inline
      ? `${generated.text}\n${generated.overrides.inline}`
      : generated.text
    // a scan that missed files would drop the declarations of what it did not see: keep the previous module. An
    // overrides file with an error has none of its declarations applied, and the module of the scan is already printed
    // without them; the previous one imports the live file, which now says something else (or nothing) of them
    const rejected = diagnostics.some((d) => isOverridesCode(d.code))
    const incomplete = rejected || diagnostics.some((d) => d.code === DiagnosticCode.ScanFailed)
    if (
      !incomplete &&
      diagnostics.length === 0 &&
      optionDiagnostics.length === 0 &&
      latest.get(projectHandle) === turn
    ) {
      lastGood.set(projectHandle, { text, overrides })
    }
    const last = lastGood.get(projectHandle)
    const kept =
      incomplete && !rejected && last !== undefined && last.overrides === overrides
        ? last.text
        : undefined
    return {
      // the identity covers the text served: the retained text is not the one it was computed from, and two scans
      // that kept different declarations must not look alike to a consumer that re-transforms only on a change
      identity: kept === undefined ? identity : hashOptions({ identity, kept }),
      watchedFiles,
      text: kept ?? text,
      // a call that is not planned does not make the module incomplete (`lastGood` above ignores it): it is
      // reported on top of the module, like the CLI's non-zero exit
      diagnostics: [
        ...diagnostics,
        ...coverage.map((finding) => ({
          code: finding.code,
          messageText: `${displayPath(dirname(configFileName), finding.file)}:${finding.line}:${finding.column} ${finding.message}`,
          start: 0,
          length: 0,
        })),
      ],
      optionDiagnostics,
      warnings,
    }
  }
  return Object.assign(run, {
    close: () => generator.close(),
    closeProject: (projectHandle: string) => {
      latest.delete(projectHandle)
      lastGood.delete(projectHandle)
      generator.release(projectHandle)
    },
  })
}

export type GenerateDeclarationsInput = (
  | { projectDir: string; configFileName?: undefined }
  | { configFileName: string; projectDir?: undefined }
) & {
  /** The `contentMappers[].options` object */
  options: unknown
  deps?: GeneratorDeps
}

export type GenerateDeclarationsResult = GenerateOutput

/**
 * The pipeline the content mapper runs, as a function (and the one a CLI `generate` command calls): scan the project,
 * acquire the schema, plan, print. `projectDir` uses its `tsconfig.json`. Invalid options come back as
 * `optionDiagnostics` with an empty module. The planner host is stopped before it returns.
 */
export async function generateDeclarations(
  input: GenerateDeclarationsInput
): Promise<GenerateDeclarationsResult> {
  const configFileName = input.configFileName ?? resolve(input.projectDir, 'tsconfig.json')
  const generator = createGenerator(input.deps)
  try {
    return await generateFrom(generator, { configFileName, options: input.options })
  } finally {
    await generator.close()
  }
}

/**
 * `generateDeclarations` on a generator the caller keeps: a long-lived caller (watch) reuses its planner host and
 * its live schema between runs. Invalid options come back as `optionDiagnostics` with an empty module.
 */
export async function generateFrom(
  generator: Generator,
  input: { configFileName: string; options: unknown; holder?: string; moduleFile?: string }
): Promise<GenerateOutput> {
  const validation = validateOptions(input.options)
  if (!validation.ok) {
    return {
      identity: hashOptions(input.options),
      watchedFiles: [],
      text: EMPTY_MODULE,
      diagnostics: [],
      optionDiagnostics: validation.diagnostics,
      keys: [],
      cache: 'disabled',
      scannedDirectories: [],
      scannedEntries: [],
      scannedSources: [],
      coverage: [],
      warnings: [],
    }
  }
  return generator.generate({
    configFileName: input.configFileName,
    options: validation.options,
    ...(input.holder !== undefined ? { holder: input.holder } : {}),
    ...(input.moduleFile !== undefined ? { moduleFile: input.moduleFile } : {}),
  })
}
