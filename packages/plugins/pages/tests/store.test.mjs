import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PageStore } from '../dist/store.js';

const actor = { organizationId: 'org-a', principalId: 'member-a' };
const other = { organizationId: 'org-a', principalId: 'member-b' };
const tables = {
  list: () => [{ id: 't1', name: '合同' }],
  rows: () => [{ values: { f1: 'A 公司', f2: 1200 } }],
};

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'pages-'));
  return { file: join(directory, 'pages.json'), close: () => rm(directory, { recursive: true, force: true }) };
}

test('pages are owner-scoped and publish an immutable snapshot of bound tables', async () => {
  const f = await fixture();
  const store = await PageStore.open(f.file);
  try {
    const page = await store.create(actor, { name: '合同概览', content: '# 概览', tableIds: ['t1'] });
    assert.deepEqual(store.list(other), []);
    assert.throws(() => store.get(other, page.id), /not-found/);
    const revision = await store.publish(actor, page.id, tables, 1);
    assert.equal(revision.revision, 1);
    assert.deepEqual(revision.snapshots, [{ tableId: 't1', name: '合同', rows: [{ f1: 'A 公司', f2: 1200 }] }]);
    assert.equal(store.get(actor, page.id).publishedRevision, 1);
    const reopened = await PageStore.open(f.file);
    assert.equal(reopened.revisions(actor, page.id).length, 1);
  } finally { await f.close(); }
});

test('editing requires the page revision and publishing requires table access', async () => {
  const f = await fixture();
  const store = await PageStore.open(f.file);
  try {
    const page = await store.create(actor, { name: '日报', content: '旧内容', tableIds: ['t1'] });
    await assert.rejects(store.publish(actor, page.id, undefined, 1), /tables-unavailable/);
    await assert.rejects(store.publish(actor, page.id, { list: () => [], rows: () => [] }, 1), /table-not-found/);
    await assert.rejects(store.update(actor, page.id, { content: '新内容' }, 99), /revision-conflict/);
    const updated = await store.update(actor, page.id, { content: '新内容' }, 1);
    assert.equal(updated.revision, 2);
    await assert.rejects(store.publish(actor, page.id, tables, 1), /revision-conflict/);
  } finally { await f.close(); }
});

test('revoke drops the published pointer but keeps revisions readable', async () => {
  const f = await fixture();
  const store = await PageStore.open(f.file);
  try {
    const page = await store.create(actor, { name: '公告', content: '内容' });
    const revision = await store.publish(actor, page.id, undefined, 1);
    const revoked = await store.revoke(actor, page.id, 1);
    assert.equal(revoked.publishedRevision, null);
    assert.equal(store.revisions(actor, page.id)[0].id, revision.id);
    await assert.rejects(store.revoke(actor, page.id, 1), /revision-conflict/);
  } finally { await f.close(); }
});

test('invalid names, content and bindings are refused', async () => {
  const f = await fixture();
  const store = await PageStore.open(f.file);
  try {
    await assert.rejects(store.create(actor, { name: '' }), /invalid-name/);
    await assert.rejects(store.create(actor, { name: 'x', content: 'a'.repeat(200_001) }), /invalid-content/);
    assert.deepEqual((await store.create(actor, { name: 'x', tableIds: ['t1', 't1'] })).tableIds, ['t1']);
    await assert.rejects(store.create(actor, { name: 'x', tableIds: [''] }), /invalid-bindings/);
  } finally { await f.close(); }
});
