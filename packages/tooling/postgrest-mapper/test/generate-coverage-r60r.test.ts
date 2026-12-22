import {
  HOST_ERROR,
  createGenerator,
  createPlannerHost,
  type AcquiredSchema,
  type GeneratorDeps,
  type PlannerHost,
} from '../src'
import type { PlanRequest, PlanResult } from '@supabase/postgrest-planner'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

/**
 * Round 60, F8: a range-only rpc projection survives a host failure. The star plans succeed and every projected
 * representative of `s120_msgs` times out: no key set has an outcome, yet the range is printed (opaque) and the
 * run reports the host failure.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const KS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8']
const DECLS = `${KS.slice(0, 7)
  .map((k) => `declare const ${k}: number`)
  .join('\n')}
const k8: undefined = undefined
`
const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
declare const supabase: PostgrestClient
${DECLS}const r = supabase.rpc('s120_msgs', { a: 1, ${KS.join(', ')} }).select('id,users(username)')
`

/** A host over the real planner that times out every projected request of `s120_msgs` */
function flakyDeps(): GeneratorDeps {
  const failing = (r: PlanRequest) =>
    r.url.includes('/rpc/s120_msgs') && !/select=(\*|%2A)(&|$)/.test(r.url) && /select=/.test(r.url)
  return {
    wasmPath: plannerWasmPath(),
    cacheDirectory: false,
    createHost: () => {
      const host = createPlannerHost({ wasmPath: plannerWasmPath() })
      const timeout = {
        ok: false,
        error: { code: HOST_ERROR.timeout, message: 'planning exceeded its time budget' },
      } as PlanResult
      const planMany = async (requests: PlanRequest[]): Promise<PlanResult[]> => {
        const results = await host.planMany(requests)
        return results.map((r, i) => (failing(requests[i]!) ? timeout : r))
      }
      return {
        info: () => host.info(),
        load: (a) => host.load(a),
        close: () => host.close(),
        plan: async (r) => (await planMany([r]))[0]!,
        planMany,
      } as PlannerHost
    },
  }
}

describe('a range whose every representative failed at the host', () => {
  it('is printed opaque, and the planner-unavailable diagnostic is kept (F8)', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': APP })
    try {
      const generator = createGenerator(flakyDeps())
      const result = await generator.generate({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public', unplanned: 'error' } as never,
      })
      await generator.close()
      expect(result.diagnostics.map((d) => d.code)).toContain(2003)
      expect(result.text).toContain("'f|public|s120_msgs|id,users(username)'")
      expect(result.text).toMatch(
        /\n\s*range: \[[^\n]*\n\s*method: '\w+'\n\s*overload: '[^']+'\n\s*dynamic: true/
      )
    } finally {
      p.remove()
    }
  }, 240_000)
})
