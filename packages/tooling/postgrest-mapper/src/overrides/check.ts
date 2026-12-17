import { declarationOf, functionDeclarationOf } from '../printer/overrides'
import { quote } from '../printer/literal'
import type { ValidFunctionClaim } from './functions'
import type { ValidClaim } from './validate'

/**
 * What the mapper cannot decide while it reads the overrides file: it does not evaluate a `value`. The consumer's
 * TypeScript does, against the type the database gives the column, through one assertion per declared value.
 *
 * - The declared value must be assignable to what the database gives the column (a string union to `string`).
 * - It must not contain an `any`, at any depth and in any column, because `any` is assignable to everything and so
 *   proves nothing.
 * - A value declared for a JSON column must be a JSON document: properties, optionality, unions and arrays are
 *   inspected. A nested function or class instance (a `Date`, a `Map`), an `object` or `{}` (no member to inspect), and
 *   an `undefined` that is the value or an element of an array are not one (an optional member is: `Json` allows it). A
 *   nested `unknown` is one in a read, where it is sound (every JSON value is an `unknown`: `{ [key: string]: unknown }`
 *   says no more than the database does), and is not one in an insert or an update, where the value is stored and has
 *   to be assignable to `Json`. An interface is accepted, though it has no index signature, which `Json` itself would
 *   refuse.
 *   Each position of a tuple (an optional one as the required position it is: `Required<T>`), and each member an object
 *   declares beside an index signature (a template-pattern one, `` [key: `x_${string}`]: V ``, included: it absorbs
 *   the keys it matches from `keyof T`), is inspected on its own: the element type and the index signature type are
 *   unions that can absorb a member (`unknown` absorbs everything).
 * - A recursive type (a `Json` alias, a tree) is inspected once: a type met again inside itself is one the check is
 *   already inspecting, so it adds nothing to see. Apart from that, a value nested more than twelve levels is not
 *   inspected, and is rejected: a check that cannot see all of a value cannot vouch for it.
 *
 * A violation is the message of the failed constraint in the program that includes the file: the first line names the
 * declaration, the position is the assertion that holds it.
 *
 * Cost: the file is part of every program that includes it, so declaring the helpers has to stay free. A template
 * literal placeholder whose type is a generic application (`${OverrideProblem<V, M>}`) makes the checker expand the
 * alias to its constraint when `OverrideResult` is declared, and that costs several times the rest of a typical
 * project, whatever the claims are. Each placeholder is therefore `X extends infer P ? (P extends string ? P : 'unsupported') : never`,
 * which defers the application until `V` is known, and keeps a failed assertion from becoming `never` (which satisfies
 * `OverrideAssert`) when a diagnostic is not a string. Keep it so when a message is added, and measure
 * (`tsc --extendedDiagnostics`) a check file with no checks: it must add no instantiations to the project.
 */
const HELPERS = `type OverrideSeen<T, S extends unknown[]> = S extends [infer H, ...infer R]
  ? (<G>() => G extends T ? 1 : 2) extends <G>() => G extends H ? 1 : 2
    ? true
    : OverrideSeen<T, R>
  : false

type OverrideProblem<T, Mode extends 'plain' | 'read' | 'write', D extends unknown[] = [], S extends unknown[] = []> =
  0 extends 1 & T
    ? 'any'
    : unknown extends T
      ? Mode extends 'write'
        ? 'unknown'
        : never
      : OverrideSeen<T, S> extends true
        ? never
        : OverrideMember<T, Mode, D, [...S, T]>

type OverrideMember<T, Mode extends 'plain' | 'read' | 'write', D extends unknown[], S extends unknown[]> =
  T extends string | number | boolean | null
    ? never
    : T extends undefined
      ? Mode extends 'plain'
        ? never
        : 'undefined'
      : T extends (...args: never[]) => unknown
        ? Mode extends 'plain'
          ? never
          : 'function'
        : D['length'] extends 12
          ? 'nested too deep to inspect'
          : T extends readonly unknown[]
            ? OverrideElements<number extends T['length'] ? T : Required<T>, Mode, D, S>
            : T extends object
              ? [keyof T] extends [never]
                ? Mode extends 'plain'
                  ? never
                  : 'object'
                : { [K in keyof T]-?: OverrideProblem<Exclude<T[K], undefined>, Mode, [...D, 0], S> }[keyof T]
                  | OverrideDeclared<T, Mode, D, S>
              : Mode extends 'plain'
                ? never
                : 'unsupported'

type OverrideElements<T extends readonly unknown[], Mode extends 'plain' | 'read' | 'write', D extends unknown[], S extends unknown[]> =
  { [I in keyof T]-?: OverrideProblem<T[I], Mode, [...D, 0], S> }[number]

type OverrideDeclared<T, Mode extends 'plain' | 'read' | 'write', D extends unknown[], S extends unknown[]> =
  [keyof { [K in keyof T as {} extends Record<K, 1> ? K : never]: 1 }] extends [never]
    ? never
    : { [K in keyof T as {} extends Record<K, 1> ? never : K]-?: OverrideProblem<Exclude<T[K], undefined>, Mode, [...D, 0], S> } extends infer M
      ? M[keyof M]
      : never

type OverrideResult<Claim extends string, V, B, IsJson extends boolean, Read extends boolean> = IsJson extends true
  ? [OverrideProblem<V, Read extends true ? 'read' : 'write'>] extends [never]
    ? [Json] extends [B]
      ? true
      : [V] extends [B]
        ? true
        : \`\${Claim}: the declared value is not assignable to the type the database gives the column\`
    : \`\${Claim}: the declared value is not a JSON document (\${OverrideProblem<V, Read extends true ? 'read' : 'write'> extends infer P ? (P extends string ? P : 'unsupported') : never})\`
  : [OverrideProblem<V, 'plain'>] extends [never]
    ? [V] extends [B]
      ? true
      : \`\${Claim}: the declared value is not assignable to the type the database gives the column\`
    : \`\${Claim}: the declared value is not a type the check accepts (\${OverrideProblem<V, 'plain'> extends infer P ? (P extends string ? P : 'unsupported') : never})\`

type OverrideAssert<T extends true> = T`

/** The lines of the checks, for the module that holds them: nothing when no declaration has a `value`. */
export function printChecks(
  claims: readonly ValidClaim[],
  functions: readonly ValidFunctionClaim[],
  specifier: string
): string {
  const columns = claims
    .filter((c) => c.check !== undefined)
    .map(({ claim, check }) => {
      const name = `${claim.key} (${claim.dimension})`
      const value = `${declarationOf(specifier, claim.key, claim.dimension)}['value']`
      const read = claim.dimension === 'read'
      return `  OverrideAssert<OverrideResult<${quote(name)}, ${value}, ${check!.base}, ${check!.json}, ${read}>>`
    })
  const routines = functions.flatMap(({ claim, checks }) =>
    checks.map(
      (c) =>
        `  OverrideAssert<OverrideResult<${quote(c.name)}, ${functionDeclarationOf(specifier, claim.key, c.path)}, ${c.base}, ${c.json}, ${c.read}>>`
    )
  )
  const lines = [...columns, ...routines]
  if (lines.length === 0) return ''
  return [HELPERS, '', `export type OverrideChecks = [`, lines.join(',\n'), `]`, ''].join('\n')
}

/** The first line of a check file: what says the generator wrote it, and from which file (its name, not its path). */
export const checkFileHeader = (source: string): string =>
  `// Generated by @supabase/postgrest-mapper from ${source}. Do not edit.`

/**
 * The check file: `supabase.overrides.check.ts`, next to the overrides file. It is a `.ts` file on purpose: a
 * declaration file is not checked under `skipLibCheck`, and the assertions are only worth anything when they are.
 */
export function printCheckFile(body: string, importFrom: string, source: string): string {
  const names = ['Json', 'JsonIn'].filter((name) => new RegExp(`\\b${name}\\b`).test(body))
  return [
    checkFileHeader(source),
    `// Type-only: it asserts that each declared value fits the column. Include it in the tsconfig of the project, or`,
    `// a declaration that does not fit is not reported.`,
    ...(names.length > 0
      ? [`import type { ${names.join(', ')} } from ${quote(importFrom)}`, '']
      : []),
    body === '' ? 'export {}\n' : body,
  ].join('\n')
}
