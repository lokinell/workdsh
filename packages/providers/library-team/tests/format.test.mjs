import test from 'node:test'
import assert from 'node:assert/strict'
import { fileSize, parseAssets, parseRevisions } from '../dist/format.js'

const asset = { id: 'a1', name: 'handbook.txt', mediaType: 'text/plain', size: 12, sha256: 'f'.repeat(64), revision: 1, updatedAt: 1 }

test('parses asset summaries and rejects malformed rows', () => {
  assert.deepEqual(parseAssets([asset]).map(row => row.id), ['a1'])
  for (const value of [null, {}, [null], [{ ...asset, size: -1 }], [{ ...asset, name: undefined }], [{ ...asset, sha256: 1 }]]) {
    assert.throws(() => parseAssets(value), /团队资料响应无效/)
  }
})

test('formats sizes without pretending unknown values are zero', () => {
  assert.equal(fileSize(512), '512 B')
  assert.equal(fileSize(2048), '2.0 KiB')
  assert.equal(fileSize(3 * 1024 * 1024), '3.0 MiB')
  assert.equal(fileSize(-1), '未知')
  assert.equal(fileSize(Number.NaN), '未知')
})

test('parses revision history and rejects malformed rows', () => {
  const revision = { revision: 1, mediaType: 'text/plain', size: 12, sha256: 'f'.repeat(64), createdBy: 'm1', createdAt: 5 }
  assert.deepEqual(parseRevisions([revision]).map(row => row.revision), [1])
  for (const value of [null, {}, [null], [{ ...revision, revision: 0 }], [{ ...revision, createdAt: 1.5 }], [{ ...revision, sha256: 1 }]]) {
    assert.throws(() => parseRevisions(value), /团队资料历史响应无效/)
  }
})
