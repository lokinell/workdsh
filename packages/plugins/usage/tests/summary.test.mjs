import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMemberUsage, remaining } from '../dist/summary.js';

const row = { requests: 3, tokens: 12, unknownTokenRequests: 1, quotaScope: 'MEMBER', tokenLimit: 100, requestLimit: 10, quotaRevision: 2 };

test('parses a member usage row and keeps unknown tokens distinct', () => {
  assert.deepEqual({ ...parseMemberUsage(row) }, row);
  assert.equal(parseMemberUsage({ ...row, tokens: null }).tokens, null);
  assert.equal(remaining(100, 12), 88);
  assert.equal(remaining(100, null), null);
  assert.equal(remaining(null, 0), null);
  assert.equal(remaining(5, 9), 0);
});

test('rejects malformed or unsafe usage responses', () => {
  for (const value of [null, {}, { ...row, requests: -1 }, { ...row, tokens: '12' }, { ...row, quotaScope: 'TEAM' }, { ...row, unknownTokenRequests: 1.5 }]) {
    assert.throws(() => parseMemberUsage(value), /用量响应无效/);
  }
});
