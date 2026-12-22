import { writeSync } from 'node:fs'
import { nodeExec, type ExecFn } from '../../src'

export const say = (text: string): void => void writeSync(1, `${text}\n`)

export const describeException = (e: unknown): string =>
  e instanceof Error ? `${e.name}: ${e.message}` : String(e)

/** An exception of the environment (the database went away): the run stops after accounting for it */
export const isInfrastructureError = (e: unknown): boolean =>
  /ECONNREFUSED|Connection terminated|ECONNRESET/.test(describeException(e))

/**
 * The schema dumps come from one PostgREST container that shares the database's network namespace: a `docker run` per
 * case would cost seconds, a `docker exec` into it a few hundred milliseconds
 */
export const execIn =
  (container: string): ExecFn =>
  (command, args, options) => {
    const flag = args[args.length - 1]
    if (command !== 'docker' || args[0] !== 'run' || flag === undefined) {
      return nodeExec(command, args, options)
    }
    const configured = Object.entries(options?.env ?? {}).filter(
      ([n]) => n.startsWith('PGRST_') && n !== 'PGRST_DB_URI'
    )
    return nodeExec(
      'docker',
      [
        'exec',
        ...configured.flatMap(([n, v]) => ['-e', `${n}=${v}`]),
        container,
        'postgrest',
        flag,
      ],
      options
    )
  }
