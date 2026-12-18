import type { Family, Plan } from './plan'
import { caseArb, type CaseSpec } from './model'
import { ALL_FEATURES, render } from './render'

/** The grouping family: the original generator of `model.ts` and `render.ts`, as a plan the harness runs */
export function renderGrouping(spec: CaseSpec, schema: string): Plan {
  const r = render(spec, schema)
  const exprOf = (name: string): string => {
    const m = /^o(\d+)$/.exec(name)
    return m ? r.outs[Number(m[1])]!.sql : `s.${name}`
  }
  return {
    ddl: r.ddl,
    path: r.path,
    fills: r.fills,
    params: [],
    strict: false,
    body: () => r.query,
    declare: [],
    args: [[]],
    features: r.features,
    grouping: spec.query.items.some((i) => i.k !== 'plain'),
    shape: (name) => `${exprOf(name)}|${r.groupBy}`,
  }
}

export const groupingFamily: Family<CaseSpec> = {
  name: 'grouping',
  arb: caseArb,
  render: renderGrouping,
  features: ALL_FEATURES,
}
