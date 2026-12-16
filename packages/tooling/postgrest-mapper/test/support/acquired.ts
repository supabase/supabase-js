import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { acquireSchema, nodeExec, type AcquiredSchema, type ExecFn } from '../../src'

/** The Supabase CLI project of the postgrest-js test stack (`nx test:infra postgrest-js`) */
export const STACK_WORKDIR = resolve(__dirname, '../../../../core/postgrest-js/test')

/** The `project_id` of the stack's `supabase/config.toml`: its containers are named after it */
const STACK_PROJECT_ID = /^project_id\s*=\s*"([^"]+)"/m.exec(
  readFileSync(join(STACK_WORKDIR, 'supabase', 'config.toml'), 'utf8')
)![1]

/** The database URL of the running stack, resolved on every call: nothing is cached across suites */
export async function stackDbUrl(): Promise<string> {
  const status = await nodeExec('npx', [
    'supabase',
    'status',
    '-o',
    'json',
    '--workdir',
    STACK_WORKDIR,
  ])
  return JSON.parse(status.stdout.slice(status.stdout.indexOf('{'))).DB_URL
}

/** The real `supabase`/`docker` of the stack: a temp project only carries the project id, its CLI project is the shared one */
export const stackExec: ExecFn = (command, args, options) =>
  command === 'supabase'
    ? nodeExec(
        'npx',
        ['supabase', ...args.map((a, i) => (args[i - 1] === '--workdir' ? STACK_WORKDIR : a))],
        options
      )
    : nodeExec(command, args, options)

/**
 * Serves the `postgrest` source's dumps from the stack's own PostgREST container (`docker exec`) instead of three
 * `docker run --rm` containers. Same pinned image and the same `PGRST_*` configuration, but a started container costs
 * seconds when idle and minutes when suites run concurrently on a loaded machine: the watch and poller suites would
 * spend their whole budget on it. The image acquisition itself is covered by `schema-postgrest-image.test.ts`.
 */
export const stackPostgrestExec: ExecFn = (command, args, options) => {
  const flag = args[args.length - 1]
  if (command !== 'docker' || args[0] !== 'run' || flag === undefined) {
    return nodeExec(command, args, options)
  }
  const configured = Object.entries(options?.env ?? {}).filter(
    ([name]) => name.startsWith('PGRST_') && name !== 'PGRST_DB_URI'
  )
  return nodeExec(
    'docker',
    [
      'exec',
      ...configured.flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      `supabase_rest_${STACK_PROJECT_ID}`,
      'postgrest',
      flag,
    ],
    options
  )
}

/** Reads the running stack (nothing is written to it): the same acquisition `supabase-local` users get. */
export function acquireFromStack(): Promise<AcquiredSchema> {
  return acquireSchema({
    source: 'supabase-local',
    workdir: STACK_WORKDIR,
    supabaseCommand: ['npx', 'supabase'],
  })
}

/**
 * The pinned planner build the tests run against (set by whoever runs them, because the planner package rebuilds its
 * wasm). Test setup only: production code takes the `wasmPath` option.
 */
export function plannerWasmPath(): string | undefined {
  return process.env['POSTGREST_PLANNER_WASM'] || undefined
}
