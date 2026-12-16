import {
  schemaFromSnapshot,
  schemaInputFingerprint,
  snapshotFromSchema,
  parseSnapshot,
  serializeSnapshot,
} from '../src'
import { acquireFromStack } from './support/acquired'
import type { AcquiredSchema } from '../src'

/**
 * The schema-input fingerprint of a real acquisition of the postgrest-js test stack: stable for the same input,
 * whether it was just acquired or read back from a snapshot file, and different for any other input.
 */

let acquired: AcquiredSchema

beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

describe('schemaInputFingerprint', () => {
  test('is a sha256 digest that does not change under a snapshot round trip', () => {
    const digest = schemaInputFingerprint(acquired)
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    const reread = schemaFromSnapshot(
      parseSnapshot(serializeSnapshot(snapshotFromSchema(acquired)))
    )
    expect(schemaInputFingerprint(reread)).toBe(digest)
  })

  test('changes with a fact of the catalog, of the dump or of the PostgREST version', () => {
    const digest = schemaInputFingerprint(acquired)
    const changed = [
      {
        ...acquired,
        supplementary: {
          ...acquired.supplementary,
          referencedEnums: [{ schema: 'x', name: 'y', labels: [] }],
        },
      },
      {
        ...acquired,
        supplementary: {
          ...acquired.supplementary,
          functions: acquired.supplementary.functions.map((f, i) =>
            i === 0 ? { ...f, strict: !f.strict } : f
          ),
        },
      },
      { ...acquired, dump: JSON.stringify({ ...JSON.parse(acquired.dump), changed: true }) },
      { ...acquired, postgrestVersion: `${acquired.postgrestVersion}.1` },
    ] as AcquiredSchema[]
    for (const input of changed) expect(schemaInputFingerprint(input)).not.toBe(digest)
  })
})
