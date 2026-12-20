import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  appendFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createGenerator, type AcquiredSchema } from '../src'
import { plannerStampOf } from '../src/generate/planner-stamp'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject, type TempProject } from './support/project'

/**
 * A cache entry is valid for the planner build that wrote it: the wasm, and the JavaScript that wraps it. A wrapper
 * rebuilt around the same wasm answers differently, so it is another build.
 */
const APP = `supabase.from('users').select('username')`
const REAL_WRAPPER = dirname(require.resolve('@supabase/postgrest-planner'))
const REAL_WASM = plannerWasmPath() ?? join(REAL_WRAPPER, '..', 'postgrest-planner.wasm')

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const dirs: string[] = []
const projects: TempProject[] = []
afterEach(() => {
  for (const p of projects.splice(0)) p.remove()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The layout of the package, copied: `dist/postgrest-planner.wasm` beside the `dist/main` modules */
function copyOfPlannerBuild(): { wasm: string; wrapper: string } {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'postgrest-mapper-planner-'))
  dirs.push(root)
  const wasm = join(root, 'dist', 'postgrest-planner.wasm')
  const wrapper = join(root, 'dist', 'main')
  mkdirSync(wrapper, { recursive: true })
  copyFileSync(REAL_WASM, wasm)
  for (const name of readdirSync(REAL_WRAPPER).filter((n) => n.endsWith('.js'))) {
    copyFileSync(join(REAL_WRAPPER, name), join(wrapper, name))
  }
  return { wasm, wrapper }
}

const storedPlannerStamp = (p: TempProject): string => {
  const directory = join(p.dir, 'node_modules', '.cache', 'postgrest-mapper')
  const [file] = readdirSync(directory)
  return (JSON.parse(readFileSync(join(directory, file!), 'utf8')) as { planner: string }).planner
}

describe('the planner stamp of the plan cache', () => {
  it('is the wasm with the content of the wrapper beside it', async () => {
    const build = copyOfPlannerBuild()
    const stamp = await plannerStampOf(build.wasm, build.wrapper)
    expect(stamp).toMatch(/^\d+:\d+:[0-9a-f]{64}$/)
    expect(await plannerStampOf(build.wasm, build.wrapper)).toBe(stamp)

    appendFileSync(join(build.wrapper, 'index.js'), '\n// a rebuilt wrapper\n')
    expect(await plannerStampOf(build.wasm, build.wrapper)).not.toBe(stamp)
  })

  it('is what the default generator stores', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': APP })
    projects.push(p)
    const generator = createGenerator({ wasmPath: REAL_WASM })
    try {
      const miss = await generator.generate({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public' } as never,
      })
      expect(miss.cache).toBe('miss')
    } finally {
      await generator.close()
    }
    expect(storedPlannerStamp(p)).toBe(await plannerStampOf(REAL_WASM, REAL_WRAPPER))
  }, 120_000)

  it('misses for the same wasm under a changed wrapper, and hits once the wrapper is the one that wrote it', async () => {
    const build = copyOfPlannerBuild()
    const p = await createTempProject(acquired, { 'src/app.ts': APP })
    projects.push(p)
    const generate = async (): Promise<string> => {
      const generator = createGenerator({
        wasmPath: build.wasm,
        plannerStamp: () => plannerStampOf(build.wasm, build.wrapper),
      })
      try {
        const result = await generator.generate({
          configFileName: p.configFileName,
          options: { ...p.options, defaultSchema: 'public' } as never,
        })
        expect(result.text).toContain('username')
        return result.cache
      } finally {
        await generator.close()
      }
    }

    expect(await generate()).toBe('miss')
    // the control: the entry as the build wrote it is served
    expect(await generate()).toBe('hit')

    appendFileSync(join(build.wrapper, 'index.js'), '\n// a rebuilt wrapper\n')
    expect(await generate()).toBe('miss')
    expect(await generate()).toBe('hit')
  }, 180_000)
})
