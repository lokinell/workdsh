import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TableStore } from '../dist/store.js';

const actor = { organizationId: 'org-a', principalId: 'member-a' };
const other = { organizationId: 'org-a', principalId: 'member-b' };
const nl = String.fromCharCode(10);
const crlf = String.fromCharCode(13, 10);

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'tables-'));
  return { file: join(directory, 'tables.json'), close: () => rm(directory, { recursive: true, force: true }) };
}

const fields = [{ name: '标题', type: 'text' }, { name: '金额', type: 'number' }, { name: '完成', type: 'boolean' }];

test('tables and rows are owner-scoped and survive reopen', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    const table = await store.createTable(actor, { name: '合同', fields });
    const row = await store.addRow(actor, table.id, { [table.fields[0].id]: 'A 公司', [table.fields[1].id]: 1200, [table.fields[2].id]: false });
    assert.equal(row.values[table.fields[1].id], 1200);
    assert.deepEqual(store.list(other), []);
    assert.throws(() => store.rows(other, table.id), /not-found/);
    await assert.rejects(store.addRow(other, table.id, {}), /not-found/);
    const reopened = await TableStore.open(f.file);
    assert.equal(reopened.list(actor).length, 1);
    assert.equal(reopened.rows(actor, table.id).length, 1);
  } finally { await f.close(); }
});

test('row updates and deletes require the current revision', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    const table = await store.createTable(actor, { name: '任务', fields });
    const row = await store.addRow(actor, table.id, {});
    const updated = await store.updateRow(actor, table.id, row.id, { [table.fields[2].id]: true }, 1);
    assert.equal(updated.revision, 2);
    await assert.rejects(store.updateRow(actor, table.id, row.id, {}, 1), /revision-conflict/);
    await assert.rejects(store.deleteRow(actor, table.id, row.id, 1), /revision-conflict/);
    await store.deleteRow(actor, table.id, row.id, 2);
    assert.deepEqual(store.rows(actor, table.id), []);
  } finally { await f.close(); }
});

test('schema is typed and new fields append under revision control', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    const table = await store.createTable(actor, { name: '台账', fields });
    const next = await store.addField(actor, table.id, { name: '日期', type: 'date' }, 1);
    assert.equal(next.revision, 2);
    assert.equal(next.fields.length, 4);
    await assert.rejects(store.addField(actor, table.id, { name: '日期', type: 'date' }, 1), /revision-conflict/);
    await assert.rejects(store.addField(actor, table.id, { name: '日期', type: 'text' }, 2), /duplicate-field/);
    await assert.rejects(store.addRow(actor, table.id, { unknown: 'x' }), /unknown-field/);
    await assert.rejects(store.addRow(actor, table.id, { [table.fields[1].id]: 'nope' }), /invalid-values/);
    await assert.rejects(store.addRow(actor, table.id, { [next.fields[3].id]: '2026-13-01' }), /invalid-values/);
    assert.equal((await store.addRow(actor, table.id, { [next.fields[3].id]: '2026-12-12' })).values[next.fields[3].id], '2026-12-12');
  } finally { await f.close(); }
});

test('invalid names, field types and empty schemas are refused', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    await assert.rejects(store.createTable(actor, { name: '  ', fields }), /invalid-name/);
    await assert.rejects(store.createTable(actor, { name: 'x', fields: [] }), /invalid-fields/);
    await assert.rejects(store.createTable(actor, { name: 'x', fields: [{ name: 'a', type: 'json' }] }), /invalid-field-type/);
    await assert.rejects(store.createTable(actor, { name: 'x', fields: [{ name: 'a', type: 'text' }, { name: 'a', type: 'text' }] }), /duplicate-field/);
  } finally { await f.close(); }
});

test('CSV import creates a new table, keeps provenance, and parses quoted cells', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    const source = ['标题,备注,金额', '"合同, A","他说""好""",', '第二行,42,', ''].join(crlf);
    const table = await store.importCsv(actor, { name: '导入台账', filename: 'ledger.csv', content: source });
    assert.equal(table.fields.map(field => field.name).join(','), '标题,备注,金额');
    assert.equal(table.fields.every(field => field.type === 'text'), true);
    assert.equal(table.source.filename, 'ledger.csv');
    assert.equal(table.source.bytes, Buffer.byteLength(source));
    assert.match(table.source.sha256, /^[0-9a-f]{64}$/);
    const rows = store.rows(actor, table.id);
    assert.equal(rows.length, 2);
    assert.deepEqual(Object.values(rows[0].values), ['合同, A', '他说"好"', null]);
    assert.deepEqual(Object.values(rows[1].values), ['第二行', '42', null]);
    assert.notEqual(table.id, (await store.importCsv(actor, { name: '导入台账', filename: 'ledger.csv', content: source })).id);
    await assert.rejects(store.importCsv(actor, { name: 'x', filename: 'x.csv', content: '' }), /invalid-import/);
    await assert.rejects(store.importCsv(actor, { name: 'x', filename: 'x.csv', content: 'a,"b' }), /invalid-import/);
    await assert.rejects(store.importCsv(actor, { name: 'x', filename: 'x.csv', content: ['a,a', '1,2'].join(nl) }), /duplicate-field/);
  } finally { await f.close(); }
});

test('field rename and delete keep unaffected columns, and stale revisions write nothing', async () => {
  const f = await fixture();
  const store = await TableStore.open(f.file);
  try {
    const table = await store.createTable(actor, { name: '台账', fields });
    const [title, amount, done] = table.fields;
    const row = await store.addRow(actor, table.id, { [title.id]: 'A 公司', [amount.id]: 1200, [done.id]: true });
    const renamed = await store.renameField(actor, table.id, amount.id, '预算', 1);
    assert.equal(renamed.fields.find(field => field.id === amount.id).name, '预算');
    assert.equal(store.rows(actor, table.id)[0].values[amount.id], 1200);
    await assert.rejects(store.renameField(actor, table.id, amount.id, '标题', 2), /duplicate-field/);
    await assert.rejects(store.deleteField(actor, table.id, amount.id, 1), /revision-conflict/);
    assert.equal(store.list(actor)[0].fields.length, 3);
    assert.equal(store.rows(actor, table.id)[0].values[amount.id], 1200);

    const deleted = await store.deleteField(actor, table.id, amount.id, 2);
    assert.deepEqual(deleted.fields.map(field => field.name), ['标题', '完成']);
    const remaining = store.rows(actor, table.id)[0];
    assert.deepEqual(remaining.values, { [title.id]: 'A 公司', [done.id]: true });
    assert.equal(remaining.revision, row.revision + 1);
    const reopened = await TableStore.open(f.file);
    assert.equal(reopened.list(actor)[0].fields.length, 2);
  } finally { await f.close(); }
});
