import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationStore } from '../dist/store.js';

const actor = { organizationId: 'org-a', principalId: 'member-a' };
const other = { organizationId: 'org-a', principalId: 'member-b' };

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'applications-'));
  return { file: join(directory, 'applications.json'), close: () => rm(directory, { recursive: true, force: true }) };
}

test('compositions keep their references after reopen and stay owner-scoped', async () => {
  const f = await fixture();
  const store = await ApplicationStore.open(f.file);
  try {
    const application = await store.create(actor, {
      name: '合同审查', description: '法务场景', presetId: 'expert-legal',
      skillIds: ['skill-contract', 'skill-risk'], connectorIds: ['connector-docs'], prompt: '审查这份合同',
    });
    assert.deepEqual(application.skillIds, ['skill-contract', 'skill-risk']);
    assert.deepEqual(store.list(other), []);
    assert.throws(() => store.get(other, application.id), /not-found/);
    const reopened = await ApplicationStore.open(f.file);
    const restored = reopened.get(actor, application.id);
    assert.equal(restored.presetId, 'expert-legal');
    assert.deepEqual(restored.connectorIds, ['connector-docs']);
  } finally { await f.close(); }
});

test('updates, duplicates and deletes require the current revision', async () => {
  const f = await fixture();
  const store = await ApplicationStore.open(f.file);
  try {
    const application = await store.create(actor, { name: '周报', skillIds: ['s1'] });
    await assert.rejects(store.update(actor, application.id, { name: '周报 v2' }, 99), /revision-conflict/);
    const updated = await store.update(actor, application.id, { name: '周报 v2', skillIds: ['s1', 's2'] }, 1);
    assert.equal(updated.revision, 2);
    const copy = await store.duplicate(actor, application.id);
    assert.notEqual(copy.id, application.id);
    assert.equal(copy.name, '周报 v2 副本');
    assert.deepEqual(copy.skillIds, ['s1', 's2']);
    await assert.rejects(store.remove(actor, application.id, 1), /revision-conflict/);
    await store.remove(actor, application.id, 2);
    assert.equal(store.list(actor).length, 1);
  } finally { await f.close(); }
});

test('invalid names, references and prompts are refused', async () => {
  const f = await fixture();
  const store = await ApplicationStore.open(f.file);
  try {
    await assert.rejects(store.create(actor, { name: '' }), /invalid-name/);
    await assert.rejects(store.create(actor, { name: 'x', skillIds: [''] }), /invalid-skills/);
    assert.deepEqual((await store.create(actor, { name: 'x', connectorIds: ['c', 'c'] })).connectorIds, ['c']);
    await assert.rejects(store.create(actor, { name: 'x', prompt: 'p'.repeat(20_001) }), /invalid-prompt/);
    await assert.rejects(store.create(actor, { name: 'x', presetId: 'p'.repeat(161) }), /invalid-preset/);
    assert.deepEqual((await store.create(actor, { name: 'y', skillIds: ['a', 'a'] })).skillIds, ['a']);
  } finally { await f.close(); }
});
