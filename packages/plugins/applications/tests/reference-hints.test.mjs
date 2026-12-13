import test from 'node:test'
import assert from 'node:assert/strict'
import { unresolvedReferences } from '../dist/reference-hints.js'

test('reports missing references only when an inventory is known', () => {
  assert.deepEqual(unresolvedReferences(['a', 'b'], new Set(['a'])), ['b'])
  assert.deepEqual(unresolvedReferences(['a'], new Set(['a'])), [])
  assert.deepEqual(unresolvedReferences(['a'], undefined), [])
})
