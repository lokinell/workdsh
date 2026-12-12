import test from 'node:test';
import assert from 'node:assert/strict';
import { parseModelPolicy } from '../dist/summary.js';

test('parses an enforced allow-list and keeps it immutable', () => {
  const view = parseModelPolicy({ enforced: true, allowedModels: ['deepseek-flash'], revision: 3 });
  assert.equal(view.enforced, true);
  assert.deepEqual([...view.allowedModels], ['deepseek-flash']);
  assert.throws(() => { view.allowedModels.push('x') }, /read only|not extensible|Cannot add/);
  assert.equal(parseModelPolicy({ enforced: false, allowedModels: [], revision: 0 }).enforced, false);
});

test('rejects a malformed or unenforceable policy', () => {
  for (const value of [null, {}, { enforced: true, allowedModels: [], revision: 1 },
    { enforced: true, allowedModels: [''], revision: 1 }, { enforced: 'yes', allowedModels: [], revision: 0 },
    { enforced: false, allowedModels: [], revision: -1 }]) {
    assert.throws(() => parseModelPolicy(value), /模型策略响应无效/);
  }
});
