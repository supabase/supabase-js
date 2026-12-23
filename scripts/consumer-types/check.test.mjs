import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { checkEntry, compare, withConsumer } from './compiler.mjs'

test('fixes cannot hide regressions and counts cannot mask a repeated error', () => {
  const current = [
    { key: 'known', detail: 'known:1' },
    { key: 'known', detail: 'known:2' },
    { key: 'new', detail: 'new:1' },
  ]
  assert.deepEqual(compare(current, { known: 1, resolved: 1 }), {
    regressions: ['known:2', 'new:1'],
    fixed: 1,
  })
})

test('resolve published types, isolate ambient libraries and detect leaks', () => {
  withConsumer({}, (dir) => {
    function fixture(name, source) {
      const root = join(dir, 'node_modules', '@supabase', name)
      mkdirSync(root)
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          exports: { '.': { types: './index.d.mts' } },
        })
      )
      writeFileSync(join(root, 'index.d.mts'), source)
    }

    fixture('browser', 'export declare const doc: Document')
    fixture('server', 'export declare const bytes: Buffer')
    fixture('leak', '/// <reference lib="dom" />\nexport {}')
    assert.deepEqual(checkEntry(dir, 'browser', 'dom'), [])
    assert.deepEqual(checkEntry(dir, 'server', 'both'), [])
    assert.match(checkEntry(dir, 'leak', 'node')[0].detail, /TS2578/)
    assert.match(checkEntry(dir, 'browser', 'node')[0].detail, /Document/)
    assert.match(checkEntry(dir, 'server', 'dom')[0].detail, /Buffer/)
    assert.match(checkEntry(dir, 'absent', 'dom')[0].detail, /TS2307/)
  })
})
