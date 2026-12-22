import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { nodeOperationFs, watch, type AcquiredSchema, type WatchEvent } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const BUDGET_MS = 90_000
const QUERY = (columns: string) =>
  `declare const supabase: any\nexport const q = supabase.from('users').select('${columns}')\n`

/**
 * Starts a watch whose first generation creates `created` right after it has read the sources, which is after the
 * scan listed the directories and before any directory is watched. Resolves with the events up to the first run that
 * declares `key`, or rejects when none does. `moved` files (from a path outside the scanned roots to a path in
 * them, the text of each) are written before the watch with a modification time long ago and renamed at the same
 * moment: a rename keeps the stamp, so only the membership of the directory can tell they are new. `initial` files
 * exist from the start, and `removed` ones are deleted right after the run read the file named by `during`
 * (default `src/app.ts`); `key` is then a predicate on the text of a run, and on the events so far. `tsconfig` replaces
 * the `include` of the project's tsconfig (`files` and the like).
 */
async function watchWhileCreating(
  created: Record<string, string>,
  key: string | ((text: string, events: readonly WatchEvent[]) => boolean),
  moved: { from: string; to: string; text: string }[] = [],
  {
    initial = {},
    removed = [],
    during = 'src/app.ts',
    tsconfig = { include: ['src'] },
  }: {
    initial?: Record<string, string>
    removed?: string[]
    during?: string
    tsconfig?: Record<string, unknown>
  } = {}
): Promise<WatchEvent[]> {
  const reachedBy = typeof key === 'string' ? (text: string) => text.includes(key) : key
  const project = await createTempProject(acquired, { 'src/app.ts': QUERY('username'), ...initial })
  project.write(
    'tsconfig.json',
    JSON.stringify({
      ...tsconfig,
      contentMappers: [
        {
          package: '@supabase/postgrest-mapper',
          extensions: ['.pgrst-index'],
          options: { ...project.options, defaultSchema: 'public' },
        },
      ],
    })
  )
  // files that predate the watch: only what is created during the first run can make it run again
  const longAgo = new Date(Date.now() - 60_000)
  for (const name of ['tsconfig.json', 'schema.snapshot.json', 'src/app.ts']) {
    utimesSync(join(project.dir, name), longAgo, longAgo)
  }
  for (const { from, text } of moved) {
    project.write(from, text)
    utimesSync(join(project.dir, from), longAgo, longAgo)
  }
  let creating = false
  const events: WatchEvent[] = []
  const controller = new AbortController()
  let found: (() => void) | undefined
  const reached = new Promise<void>((resolve) => (found = resolve))
  const wasm = plannerWasmPath()
  const watching = watch(
    {
      cwd: project.dir,
      env: { ...process.env },
      cacheDirectory: false,
      ...(wasm ? { wasmPath: wasm } : {}),
      fs: {
        ...nodeOperationFs,
        readFile: async (path) => {
          const text = await nodeOperationFs.readFile(path)
          if (!creating && path === join(project.dir, during)) {
            creating = true
            for (const [name, content] of Object.entries(created)) {
              mkdirSync(dirname(join(project.dir, name)), { recursive: true })
              writeFileSync(join(project.dir, name), content)
            }
            for (const { from, to } of moved)
              renameSync(join(project.dir, from), join(project.dir, to))
            for (const name of removed) rmSync(join(project.dir, name), { recursive: true })
          }
          return text
        },
      },
    },
    { project: 'tsconfig.json', out: 'types/supabase.d.ts' },
    {
      debounceMs: 20,
      signal: controller.signal,
      onEvent: (event) => {
        events.push(event)
        if (event.kind === 'run' && reachedBy(event.result.text, events)) found?.()
      },
    }
  )
  let budget: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      reached,
      new Promise<never>((_, reject) => {
        budget = setTimeout(
          () => reject(new Error(`timed out waiting for a run that declares ${String(key)}`)),
          BUDGET_MS
        )
      }),
    ])
    return events
  } finally {
    clearTimeout(budget)
    controller.abort()
    await watching
    project.remove()
  }
}

describe('watch sees what changes while the first generation runs', () => {
  it('runs again for a file created in a scanned directory after it was listed', async () => {
    const events = await watchWhileCreating(
      { 'src/created.ts': QUERY('status') },
      'r|public|users|status'
    )
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).not.toContain('r|public|users|status')
  }, 180_000)

  it('runs again for a directory created with its file after the scan listed its parent', async () => {
    const events = await watchWhileCreating(
      { 'src/feature/deep/query.ts': QUERY('catchphrase') },
      'r|public|users|catchphrase'
    )
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).not.toContain('r|public|users|catchphrase')
  }, 180_000)

  it('runs again for an old file moved into a scanned directory after it was listed', async () => {
    const events = await watchWhileCreating({}, 'r|public|users|status', [
      { from: 'staging/moved.ts', to: 'src/moved.ts', text: QUERY('status') },
    ])
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).not.toContain('r|public|users|status')
  }, 180_000)

  it('runs again for a source file deleted after the run read it', async () => {
    const events = await watchWhileCreating(
      {},
      (text) => !text.includes('r|public|users|status'),
      [],
      {
        initial: { 'src/extra.ts': QUERY('status') },
        removed: ['src/extra.ts'],
        during: 'src/extra.ts',
      }
    )
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).toContain('r|public|users|status')
  }, 180_000)

  it('runs again for an explicit files root deleted after the run read it', async () => {
    const events = await watchWhileCreating({}, (_text, seen) => seen.length >= 2, [], {
      initial: { 'src/main.ts': QUERY('status') },
      removed: ['src/main.ts'],
      during: 'src/main.ts',
      tsconfig: { files: ['src/main.ts'] },
    })
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).toContain('r|public|users|status')
    const second = events[1]
    expect(second?.kind === 'run' && second.result.diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining('could not read src/main.ts'),
    ])
  }, 180_000)

  it('runs again for a scan root removed before its watcher opened', async () => {
    const events = await watchWhileCreating(
      {},
      (text) => !text.includes('r|public|users|status'),
      [],
      {
        initial: { 'lib/extra.ts': QUERY('status') },
        removed: ['lib'],
        during: 'lib/extra.ts',
        tsconfig: { include: ['src', 'lib'] },
      }
    )
    const first = events[0]
    expect(first?.kind === 'run' && first.result.text).toContain('r|public|users|status')
  }, 180_000)
})
