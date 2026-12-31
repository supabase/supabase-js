import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'

export const profiles = ['dom', 'node', 'both']

// Resolve package.json and its exports as a consumer would. No source aliases,
// tsconfig inheritance or automatic discovery of the workspace's ambient types.
export function withConsumer(packages, run) {
  const dir = mkdtempSync(join(tmpdir(), 'supabase-consumer-'))
  try {
    const modules = join(dir, 'node_modules')
    mkdirSync(join(modules, '@supabase'), { recursive: true })
    mkdirSync(join(modules, '@types'))
    symlinkSync(
      resolve(import.meta.dirname, 'node_modules/@types/node'),
      join(modules, '@types/node'),
      'junction'
    )
    for (const [name, path] of Object.entries(packages)) {
      symlinkSync(path, join(modules, '@supabase', name), 'junction')
    }
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function checkEntry(dir, entry, profile, assertions = '') {
  const file = join(dir, 'index.mts')
  const options = {
    target: ts.ScriptTarget.ES2024,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    lib: profile === 'node' ? ['lib.es2024.d.ts'] : ['lib.es2024.d.ts', 'lib.dom.d.ts'],
    typeRoots: [join(dir, 'node_modules/@types')],
    types: profile === 'dom' ? [] : ['node'],
  }

  // An explicit reference from a dependency can silently reintroduce the
  // missing environment and make every other error in that program disappear.
  const guards = [
    profile === 'node' ? '// @ts-expect-error Node consumers have no document' : '',
    'void document',
    profile === 'dom' ? '// @ts-expect-error Browser consumers have no process' : '',
    'void process',
  ]
  writeFileSync(
    file,
    [`import * as sdk from '@supabase/${entry}'`, 'void sdk', ...guards, assertions].join('\n')
  )

  // A fresh program per entry is essential: global augmentations from one
  // package must never satisfy references in a different consumer.
  const program = ts.createProgram([file], options)
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
    const path = d.file?.fileName.replaceAll('\\', '/')
    const source = path?.split('/node_modules/').at(-1).split('/packages/core/').at(-1)
    // TS limits spelling suggestions per program. Fixing an unrelated error
    // can turn TS2304 into TS2552 for the same unresolved symbol.
    const code = d.code === 2552 ? 2304 : d.code
    const summary = message.split('\n')[0].replace(/\. Did you mean .*$/, '.')
    const location = d.file && d.file.getLineAndCharacterOfPosition(d.start)
    const where = location ? `${path}:${location.line + 1}:${location.character + 1}` : 'compiler'
    return {
      // Ignore line shifts, but distinguish failures by entry, runtime, file,
      // diagnostic and symbol. Preserve multiplicity when the same name recurs.
      key: `${profile} ${entry} ${source} TS${code} ${summary}`,
      detail: `[${profile} @supabase/${entry}] ${where} TS${d.code}: ${message}`,
    }
  })
}

export function compare(diagnostics, baseline) {
  const remaining = new Map(Object.entries(baseline))
  const regressions = []
  for (const diagnostic of diagnostics) {
    const count = remaining.get(diagnostic.key) ?? 0
    if (count > 0) remaining.set(diagnostic.key, count - 1)
    else regressions.push(diagnostic.detail)
  }
  const fixed = [...remaining.values()].reduce((total, count) => total + count, 0)
  return { regressions, fixed }
}
