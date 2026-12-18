import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Client } from 'pg'

/**
 * What keeps the fuzzer on its own database. It creates, fills and drops schemas, so it must never reach a database
 * that is not the throwaway container made for it. Two checks run before the first statement:
 *
 *  1. the URL points at this machine, at a port that a container named `pg-fuzz-*` publishes (and the PostgREST
 *     container that dumps the schemas is a `pg-fuzz-*` one that shares that container's network);
 *  2. the database carries a marker schema that the first run creates (the first check having passed) and that names
 *     the container: a database a run did not create, or one made for another container, is refused.
 *
 * A run also owns a namespace: its schemas are `fz<family><seed>x<run id>_<n>`, and it drops only those.
 */

export const MARKER_SCHEMA = 'fuzz_marker'
export const CONTAINER_PATTERN = /^pg-fuzz-[a-z0-9][a-z0-9_.-]*$/

/** Runs `docker <args>` and returns its output; injected so the refusals can be tested without a daemon */
export type Docker = (args: string[]) => string
export const realDocker: Docker = (args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

export interface FuzzTarget {
  url: string
  /** The database container, whose published port the URL must name */
  db: string
  /** The PostgREST container that shares the database container's network */
  rest: string
}

export const targetFromEnv = (): FuzzTarget => ({
  url: process.env['FUZZ_DB_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:54399/postgres',
  db: process.env['FUZZ_DB_CONTAINER'] ?? 'pg-fuzz-db',
  rest: process.env['FUZZ_REST_CONTAINER'] ?? 'pg-fuzz-rest',
})

export class NotFuzzTarget extends Error {
  constructor(reason: string) {
    super(
      `refusing to run: ${reason}. The fuzzer creates and drops schemas, so it only runs against its own ` +
        `containers (pg-fuzz-db published on 127.0.0.1:54399 and pg-fuzz-rest, see run.cjs).`
    )
    this.name = 'NotFuzzTarget'
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** Check 1, before any connection: the URL, the containers and their port and network */
export function assertFuzzTarget(target: FuzzTarget, docker: Docker = realDocker): void {
  let url: URL
  try {
    url = new URL(target.url)
  } catch {
    throw new NotFuzzTarget(`FUZZ_DB_URL is not a URL`)
  }
  if (!LOOPBACK.has(url.hostname)) {
    throw new NotFuzzTarget(`the database host is ${url.hostname}, not this machine`)
  }
  for (const [what, name] of [
    ['database', target.db],
    ['PostgREST', target.rest],
  ] as const) {
    if (!CONTAINER_PATTERN.test(name)) {
      throw new NotFuzzTarget(`the ${what} container is named ${name}, not pg-fuzz-*`)
    }
  }
  const port = url.port === '' ? '5432' : url.port
  let published: string
  try {
    published = docker(['port', target.db, '5432/tcp'])
  } catch {
    throw new NotFuzzTarget(`container ${target.db} is not running`)
  }
  // lines like `127.0.0.1:54399` and `[::]:54399`
  const ports = published
    .split('\n')
    .map((l) => /:(\d+)\s*$/.exec(l.trim())?.[1])
    .filter((p): p is string => p !== undefined)
  if (!ports.includes(port)) {
    throw new NotFuzzTarget(
      `port ${port} is not published by ${target.db} (it publishes ${ports.join(', ') || 'nothing'})`
    )
  }
  let id: string
  let network: string
  try {
    id = docker(['inspect', '-f', '{{.Id}}', target.db]).trim()
    network = docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', target.rest]).trim()
  } catch {
    throw new NotFuzzTarget(`container ${target.rest} is not running`)
  }
  if (network !== `container:${id}` && network !== `container:${target.db}`) {
    throw new NotFuzzTarget(`${target.rest} does not share the network of ${target.db}`)
  }
}

interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

/** Check 2, on the connection and before any DDL of the fuzzer: create the marker, or verify it */
export async function ensureMarker(client: Queryable, container: string): Promise<void> {
  const comment = `pg-fuzz database of ${container}`
  const { rows } = await client.query(
    `select obj_description(n.oid, 'pg_namespace') as c from pg_namespace n where n.nspname = $1`,
    [MARKER_SCHEMA]
  )
  if (rows.length === 0) {
    await client.query(`CREATE SCHEMA ${MARKER_SCHEMA}`)
    await client.query(`COMMENT ON SCHEMA ${MARKER_SCHEMA} IS '${comment}'`)
    return
  }
  if (rows[0]!['c'] !== comment) {
    throw new NotFuzzTarget(
      `the marker schema ${MARKER_SCHEMA} says ${JSON.stringify(rows[0]!['c'])}, not ${JSON.stringify(comment)}`
    )
  }
}

/** Both checks, then a connected client: nothing is connected to, and nothing runs, when a check refuses */
export async function connectFuzz(
  target: FuzzTarget,
  docker: Docker = realDocker,
  makeClient: (url: string) => Client = (url) => new Client({ connectionString: url })
): Promise<Client> {
  assertFuzzTarget(target, docker)
  const client = makeClient(target.url)
  await client.connect()
  try {
    await ensureMarker(client, target.db)
  } catch (e) {
    await client.end().catch(() => undefined)
    throw e
  }
  return client
}

// -----------------------------------------------------------------------------------------------------------------
// The run's namespace
// -----------------------------------------------------------------------------------------------------------------

/** Distinct per process and per run, `[a-z0-9]` only: it is part of a schema name and of an unquoted identifier */
export const RUN_ID = `${process.pid.toString(36)}${randomBytes(3).toString('hex')}`

/**
 * The schema prefix of a family's cases in this run: `fz<tag><seed>x<run id>`, then `_<n>`. The tag tells the files
 * apart (nullability: none, embeds: `e`, routines: `r`); only the schemas of this prefix are ever dropped.
 */
export const schemaPrefix = (tag: '' | 'e' | 'r', seed: number): string =>
  `fz${tag}${Math.abs(seed)}x${RUN_ID}`

/** Every schema name a run makes, for the normalization of the findings */
export const SCHEMA_NAME = /fz[a-z]?\d+x[a-z0-9]+_\d+/g

/** Drops the schemas of this run's prefix (and no others) */
export async function dropRunSchemas(client: Queryable, prefix: string): Promise<void> {
  const { rows } = await client.query(`select nspname from pg_namespace where nspname ~ $1`, [
    `^${prefix}_\\d+$`,
  ])
  for (const r of rows) await client.query(`DROP SCHEMA "${String(r['nspname'])}" CASCADE`)
}
