import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkEntry, compare, profiles, withConsumer } from './compiler.mjs'

const packages = [
  'auth-js',
  'functions-js',
  'postgrest-js',
  'realtime-js',
  'storage-js',
  'supabase-js',
]
const entries = [...packages, 'supabase-js/cors', 'supabase-js/tracing']
const paths = Object.fromEntries(packages.map((name) => [name, resolve('packages/core', name)]))

function realtimeAssertions(profile) {
  return `
    declare const client: sdk.RealtimeClient
    declare const socket: sdk.WebSocketLike
    client.workerRef?.terminate()
    // @ts-expect-error An unresolved Worker must not degrade to any.
    client.workerRef?.unknownMethod()
    socket.addEventListener('open', event => { void event.type })
    // @ts-expect-error The listener must be callable.
    socket.removeEventListener('open', 42)
    ${profile === 'node' ? '' : 'const nativeWorker: Worker | undefined = client.workerRef'}
  `
}

const baseline = process.argv.includes('--strict')
  ? {}
  : JSON.parse(readFileSync(new URL('./known-errors.json', import.meta.url), 'utf8'))

const diagnostics = withConsumer(paths, (dir) =>
  entries.flatMap((entry) =>
    profiles.flatMap((profile) => {
      const assertions = entry === 'realtime-js' ? realtimeAssertions(profile) : ''
      const errors = checkEntry(dir, entry, profile, assertions)
      console.log(`@supabase/${entry} (${profile}): ${errors.length} diagnostics`)
      return errors
    })
  )
)

const { regressions, fixed } = compare(diagnostics, baseline)
if (fixed)
  console.log(`${fixed} known errors disappeared. Remove their entries from known-errors.json.`)
for (const detail of regressions) console.error(detail)
console.log(
  `${entries.length * profiles.length} consumers, ${diagnostics.length} diagnostics, ${regressions.length} unexpected`
)
if (regressions.length) process.exitCode = 1
