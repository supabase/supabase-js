import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { say } from './harness'

/**
 * The saved counterexamples, one format for every family. A line of `<family>.jsonl` is
 *
 *   { format: 1, family, oracle, column, seed, control, key, repro, observedCall, observedRows, replay, ... }
 *
 * `repro` is the SQL a person reads (the schema is called `fz`); `replay` is what the runner of the family needs to
 * run the failing case again exactly: the statements, the failing fill alone, the function as it was created (its
 * declared types, parameters and STRICT included) and the calls, with the schema of the run replaced by `{{S}}`.
 * `control` records that the run pretended every column was typed non-null (`FUZZ_CONTROL=1`), which a replay repeats.
 */

export const FORMAT = 1
export const FAMILIES = ['nullability', 'embeds', 'routines'] as const
export type FamilyName = (typeof FAMILIES)[number]

export const SCHEMA_TOKEN = '{{S}}'
export const tokenize = (text: string, schema: string): string =>
  text.split(schema).join(SCHEMA_TOKEN)
export const detokenize = (text: string, schema: string): string =>
  text.split(SCHEMA_TOKEN).join(schema)

export interface NullabilityReplay {
  ddl: string[]
  path: string
  /** The statements of the failing fill */
  fill: string[]
  params: { name: string; type: string }[]
  strict: boolean
  bodyFn: string
  bodyView: string
  /** The output columns as the database reports them, and the type each is declared with */
  columns: { name: string; type: string }[]
  declared: string[]
  args: string[][]
  grouping: boolean
}
export interface EmbedsReplay {
  ddl: string[]
  create: string
  fill: string[]
  body: string
  path: string
}
export interface RoutinesReplay {
  /** Includes the view, when the function reads it */
  ddl: string[]
  create: string
  fill: string[]
  body: string
  columns: string[]
  args: string[]
  params: string[]
  scalar: boolean
}
export interface ReplayOf {
  nullability: NullabilityReplay
  embeds: EmbedsReplay
  routines: RoutinesReplay
}

export interface Entry<F extends FamilyName = FamilyName> {
  format: typeof FORMAT
  family: F
  /** The oracle (nullability) or the kind of the finding (embeds, routines) */
  oracle: string
  column: string
  seed: number
  control: boolean
  key: string
  repro: string
  observedCall: string
  observedRows: unknown[][]
  replay: ReplayOf[F]
}

/** Reads a findings file for one family, rejecting a line that is not of this format or of another family */
export function readEntries<F extends FamilyName>(file: string, family: F): Entry<F>[] {
  const entries: Entry<F>[] = []
  const lines = readFileSync(file, 'utf8').split('\n')
  for (const [n, line] of lines.entries()) {
    if (!line) continue
    let e: Partial<Entry>
    try {
      e = JSON.parse(line) as Partial<Entry>
    } catch {
      throw new Error(`${file}:${n + 1}: not JSON`)
    }
    if (e.format !== FORMAT || e.family === undefined || e.replay === undefined) {
      throw new Error(
        `${file}:${n + 1}: not a format ${FORMAT} counterexample (it has no format, family or replay payload, so it ` +
          `cannot be replayed exactly: it was saved by an older fuzzer)`
      )
    }
    if (!FAMILIES.includes(e.family)) {
      throw new Error(`${file}:${n + 1}: unknown family ${String(e.family)}`)
    }
    if (e.family === family) entries.push(e as Entry<F>)
  }
  return entries
}

/** Which family a findings file holds, from its entries, so that `run.cjs` can start the runner that replays it */
export function familiesOf(file: string): Set<FamilyName> {
  const found = new Set<FamilyName>()
  for (const f of FAMILIES) if (readEntries(file, f).length > 0) found.add(f)
  return found
}

export type Verdict = 'SAME' | 'GONE' | 'CHANGED' | 'ERROR'

/** What a replay found against what was saved: the same oracle on the same column, nothing, or something else */
export function verdictOf(
  saved: { oracle: string; column: string },
  now: { oracle: string; column: string }[]
): Verdict {
  if (now.some((n) => n.oracle === saved.oracle && n.column === saved.column)) return 'SAME'
  return now.length === 0 ? 'GONE' : 'CHANGED'
}

/** Tallies the verdicts of a replay and throws when one of them is not one the replay can stand behind */
export function summarizeReplay(family: string, verdicts: Verdict[]): void {
  const count = (v: Verdict): number => verdicts.filter((x) => x === v).length
  const text = `replay ${family}: ${verdicts.length} counterexamples, ${count('SAME')} SAME, ${count('GONE')} GONE, ${count('CHANGED')} CHANGED, ${count('ERROR')} ERROR`
  if (count('CHANGED') + count('ERROR') > 0) throw new Error(text)
  say(text)
}

/** What fast-check reports for a property that returned `false`: an oracle failure, not an exception */
const RETURNED_FALSE = 'Property failed by returning false'

/**
 * Whether a failed `fc.check` is a failure of the harness: the property threw (an exception of the runner, the
 * database or the mapper that no oracle raised), or it failed with no oracle target to shrink towards
 */
export function isHarnessError(
  result: { failed: boolean; errorInstance?: unknown },
  hasTarget: boolean
): boolean {
  if (!result.failed) return false
  const e = result.errorInstance
  const threw =
    e !== null && e !== undefined && !(e instanceof Error && e.message === RETURNED_FALSE)
  return threw || !hasTarget
}

/**
 * The failures of the harness itself (an exception the oracles did not raise): they are written down and counted, and
 * the run fails at the end, so that a broken harness cannot pass for a run without findings
 */
export function harnessErrors(out: string) {
  let count = 0
  return {
    count: (): number => count,
    record(family: string, seed: number, result: { errorInstance?: unknown }): void {
      count++
      const e = result.errorInstance
      const error = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)
      mkdirSync(out, { recursive: true })
      appendFileSync(
        join(out, `${family}-harness-errors.jsonl`),
        `${JSON.stringify({ seed, error })}\n`
      )
    },
  }
}
