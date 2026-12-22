import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createPlannerHost,
  nodeWatch,
  refresh,
  watch,
  type ExecFn,
  type WatchEvent,
  type WatchFn,
} from '../src'
import { plannerWasmPath, stackExec } from './support/acquired'

/**
 * A watch that starts while the live schema cannot be acquired, in a project that has no cache directory yet (so no
 * refresh stamp and no directory to put a watch on), must regenerate once `refresh` creates the stamp.
 */
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-watch-recovery-'))
  const write = (name: string, text: string): void => {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  write('supabase/config.toml', 'project_id = "test"\n')
  write(
    'src/app.ts',
    "declare const supabase: any\nexport const q = supabase.from('users').select('username')\n"
  )
  write(
    'tsconfig.json',
    JSON.stringify({
      include: ['src'],
      contentMappers: [
        {
          package: '@supabase/postgrest-mapper',
          extensions: ['.pgrst-index'],
          options: {
            postgrest: '16.8',
            defaultSchema: 'public',
            schema: { source: 'supabase-local' },
          },
        },
      ],
    })
  )
  // A file stamped within 100 ms of the first run counts as edited during it, which runs again and watches again: the
  // files are older than that, so that the watches the test waits for are the ones that stay
  const past = new Date(Date.now() - 60_000)
  for (const name of ['supabase/config.toml', 'src/app.ts', 'tsconfig.json']) {
    utimesSync(join(dir, name), past, past)
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const wasm = plannerWasmPath()

/**
 * `fs.watch` arms asynchronously on macOS: a change made within milliseconds of the call, more under load, is not
 * reported. A handle is armed once it reported a probe file written to its directory; the loop never sees the probe.
 */
const PROBE = '.armed-probe'
interface Probed {
  directory: string
  armed: boolean
}

describe('watch recovers a schema that could not be acquired', () => {
  it('regenerates when refresh creates the stamp in a directory that did not exist', async () => {
    let up = false
    const probed = new Set<Probed>()
    const probedWatch: WatchFn = (directory, onEvent) => {
      const handle: Probed = { directory, armed: false }
      const real = nodeWatch(directory, (filename) => {
        if (filename === PROBE) handle.armed = true
        else onEvent(filename)
      })
      probed.add(handle)
      return {
        close: () => {
          probed.delete(handle)
          real.close()
        },
      }
    }
    const exec: ExecFn = (command, args, options) =>
      up ? stackExec(command, args, options) : Promise.reject(new Error('the stack is down'))
    const deps = {
      cwd: dir,
      env: { ...process.env },
      schema: { exec },
      watch: probedWatch,
      ...(wasm ? { wasmPath: wasm } : {}),
      // a run that reports a plan that timed out is not `ok` and nothing runs again: the planner's 2 s budget is no part of
      // what is tested, and a loaded machine (other suites planning at once) exceeds it
      createHost: () =>
        createPlannerHost({ ...(wasm ? { wasmPath: wasm } : {}), planTimeoutMs: 60_000 }),
    }
    const events: WatchEvent[] = []
    const controller = new AbortController()
    const watching = watch(
      deps,
      { project: 'tsconfig.json', out: 'types/supabase.d.ts' },
      { debounceMs: 20, signal: controller.signal, onEvent: (event) => events.push(event) }
    )
    const until = async (predicate: () => boolean, what: string): Promise<void> => {
      const deadline = Date.now() + 90_000
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    try {
      await until(() => events.length > 0, 'the first run')
      const first = events[0]!
      expect(first.kind === 'run' && first.result.ok).toBe(false)
      expect(existsSync(join(dir, 'node_modules'))).toBe(false)

      // what `refresh` creates is waited for through a watch that must be armed by then
      await until(() => {
        for (const handle of probed) {
          if (!handle.armed) writeFileSync(join(handle.directory, PROBE), '')
        }
        return [...probed].every((handle) => handle.armed)
      }, 'the watches to be armed')

      up = true
      await refresh(deps, { project: 'tsconfig.json' })
      // the run's event, not the file's existence: the file shows up before it is fully written
      await until(
        () => events.some((event) => event.kind === 'run' && event.result.ok),
        'a run that generated after refresh'
      )
      expect(readFileSync(join(dir, 'types', 'supabase.d.ts'), 'utf8')).toContain(
        'r|public|users|username'
      )
    } finally {
      controller.abort()
      await watching
    }
  }, 180_000)
})
