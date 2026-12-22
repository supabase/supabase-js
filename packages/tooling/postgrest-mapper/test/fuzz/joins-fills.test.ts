import fc = require('fast-check')
import { joinsArb, renderJoins } from './joins'

/**
 * The disjoint fill of the joins family is meant to give every table keys that no other table has, so that an outer join
 * has no match anywhere. `fillLit` used to fold the keys into four values, which made the tables agree again.
 */
describe('joins fuzz fills', () => {
  it('the disjoint fill gives the tables disjoint keys', () => {
    const specs = fc.sample(joinsArb, { seed: 7, numRuns: 40 })
    for (const spec of specs) {
      const plan = renderJoins(spec, 's')
      const keys = new Map<string, Set<string>>()
      // the random fills come first; the three fills of the family follow, the disjoint one first
      for (const st of plan.fills[plan.fills.length - 3]!) {
        const table = /^INSERT INTO (\S+) VALUES /.exec(st)?.[1]
        if (!table) continue
        const first = [...st.matchAll(/(?:VALUES |\), )\(([^,]+)/g)].map((m) => m[1]!)
        expect(first.length).toBeGreaterThan(0)
        keys.set(table, new Set(first))
      }
      const seen = new Set<string>()
      for (const set of keys.values()) {
        for (const k of set) {
          expect(seen.has(k)).toBe(false)
          seen.add(k)
        }
      }
    }
  })
})
