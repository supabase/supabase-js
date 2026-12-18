import type { Client } from 'pg'
import {
  MARKER_SCHEMA,
  NotFuzzTarget,
  RUN_ID,
  assertFuzzTarget,
  connectFuzz,
  dropRunSchemas,
  ensureMarker,
  schemaPrefix,
  type Docker,
  type FuzzTarget,
} from './guard'

/**
 * The fuzzer creates and drops schemas, so it must refuse every database that is not its own container, before it
 * connects. These tests fake the docker daemon (and the connection) and never reach a real database.
 */

const ID = 'a1b2c3'
/** The daemon of a machine where `pg-fuzz-db` publishes 54399 and `pg-fuzz-rest` shares its network */
const fuzzDocker: Docker = (args) => {
  const [cmd, ...rest] = args
  if (cmd === 'port') {
    if (rest[0] === 'pg-fuzz-db') return '127.0.0.1:54399\n'
    // a real database of the development stack, which the fuzzer must never be pointed at
    if (rest[0] === 'supabase_db_x') return '0.0.0.0:54322\n'
    throw new Error('No such container')
  }
  if (cmd === 'inspect') {
    const [, format, name] = rest
    if (name === 'pg-fuzz-db') return `${ID}\n`
    if (name === 'pg-fuzz-rest') return format?.includes('NetworkMode') ? `container:${ID}\n` : 'x'
    if (name === 'pg-fuzz-lonely') return 'bridge\n'
  }
  throw new Error('No such container')
}

const ok: FuzzTarget = {
  url: 'postgres://postgres:postgres@127.0.0.1:54399/postgres',
  db: 'pg-fuzz-db',
  rest: 'pg-fuzz-rest',
}

describe('fuzz guard', () => {
  it('accepts the fuzz containers', () => {
    expect(() => assertFuzzTarget(ok, fuzzDocker)).not.toThrow()
  })

  it.each([
    [
      'a local stack database port',
      { ...ok, url: 'postgres://postgres:postgres@127.0.0.1:54322/postgres' },
      /port 54322/,
    ],
    [
      'a remote host',
      { ...ok, url: 'postgres://postgres:pw@db.example.com:5432/postgres' },
      /not this machine/,
    ],
    ['a database container that is not pg-fuzz-*', { ...ok, db: 'supabase_db_x' }, /not pg-fuzz/],
    [
      'a PostgREST container that is not pg-fuzz-*',
      { ...ok, rest: 'supabase_rest_x' },
      /not pg-fuzz/,
    ],
    ['a container that is not running', { ...ok, db: 'pg-fuzz-gone' }, /not running/],
    [
      'a PostgREST container on another network',
      { ...ok, rest: 'pg-fuzz-lonely' },
      /does not share the network/,
    ],
    ['a URL that is not one', { ...ok, url: 'not a url' }, /not a URL/],
  ])('refuses %s', (_name, target, message) => {
    expect(() => assertFuzzTarget(target, fuzzDocker)).toThrow(NotFuzzTarget)
    expect(() => assertFuzzTarget(target, fuzzDocker)).toThrow(message)
  })

  it('never connects when the target is refused', async () => {
    const connect = jest.fn()
    const makeClient = (): Client => ({ connect }) as unknown as Client
    await expect(
      connectFuzz(
        { ...ok, url: 'postgres://postgres:postgres@127.0.0.1:54322/postgres' },
        fuzzDocker,
        makeClient
      )
    ).rejects.toThrow(NotFuzzTarget)
    expect(connect).not.toHaveBeenCalled()
  })

  describe('marker', () => {
    const fakeClient = (comment: string | null) => {
      const statements: string[] = []
      return {
        statements,
        query: (text: string): Promise<{ rows: Record<string, unknown>[] }> => {
          statements.push(text)
          return Promise.resolve({
            rows: /obj_description/.test(text) && comment !== null ? [{ c: comment }] : [],
          })
        },
      }
    }

    it('is created in a database that has none', async () => {
      const c = fakeClient(null)
      await ensureMarker(c, 'pg-fuzz-db')
      expect(c.statements.some((s) => s.startsWith(`CREATE SCHEMA ${MARKER_SCHEMA}`))).toBe(true)
    })

    it('is accepted when it names this container', async () => {
      const c = fakeClient('pg-fuzz database of pg-fuzz-db')
      await ensureMarker(c, 'pg-fuzz-db')
      expect(c.statements.some((s) => s.startsWith('CREATE SCHEMA'))).toBe(false)
    })

    it('refuses a marker that names another container, and closes the connection', async () => {
      await expect(
        ensureMarker(fakeClient('pg-fuzz database of pg-fuzz-other'), 'pg-fuzz-db')
      ).rejects.toThrow(NotFuzzTarget)
      const end = jest.fn().mockResolvedValue(undefined)
      const client = {
        ...fakeClient('somebody else'),
        connect: () => Promise.resolve(),
        end,
      } as unknown as Client
      await expect(connectFuzz(ok, fuzzDocker, () => client)).rejects.toThrow(NotFuzzTarget)
      expect(end).toHaveBeenCalled()
    })
  })

  describe('run namespace', () => {
    it('is an unquoted identifier that carries the seed and the run', () => {
      expect(schemaPrefix('e', 604)).toBe(`fze604x${RUN_ID}`)
      expect(schemaPrefix('', -3)).toBe(`fz3x${RUN_ID}`)
      expect(`${schemaPrefix('r', 1)}_12`).toMatch(/^[a-z][a-z0-9_]*$/)
    })

    it('drops only the schemas of this run', async () => {
      const dropped: string[] = []
      const pattern: string[] = []
      const client = {
        query: (text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> => {
          if (text.startsWith('select')) {
            pattern.push(String(values?.[0]))
            return Promise.resolve({ rows: [{ nspname: `${schemaPrefix('', 1)}_1` }] })
          }
          dropped.push(text)
          return Promise.resolve({ rows: [] })
        },
      }
      await dropRunSchemas(client, schemaPrefix('', 1))
      expect(pattern[0]).toBe(`^${schemaPrefix('', 1)}_\\d+$`)
      expect(new RegExp(pattern[0]!).test('fz1x0000_1')).toBe(false)
      expect(new RegExp(pattern[0]!).test('public')).toBe(false)
      expect(dropped).toEqual([`DROP SCHEMA "${schemaPrefix('', 1)}_1" CASCADE`])
    })
  })
})
