import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { tablesManagementPath } from './management-path.js';

type Field = { id: string, name: string, type: 'text' | 'number' | 'boolean' | 'date' }
type Table = { id: string, name: string, revision: number, fields: Field[], source?: { filename: string, sha256: string, bytes: number } }
type Row = { id: string, tableId: string, revision: number, values: Record<string, string | number | boolean | null> }

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };
const card = { padding: 20, borderRadius: 14, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' };
const button = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'inherit', font: 'inherit', cursor: 'pointer' };
const input = { width: '100%', padding: 8, marginTop: 4 };

function Tables(_props: PropsRuntime<'settings.section'>) {
  const [tables, setTables] = useState<Table[]>();
  const [selected, setSelected] = useState<Table>();
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ name: '', fields: '标题:text, 金额:number, 日期:date' });
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});
  const call = useCallback(async (endpoint: string, payload: Record<string, unknown> = {}) => {
    const response = await fetch(tablesManagementPath, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }), signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json() as { ok?: boolean, value?: unknown, error?: { message?: string } };
    if (!response.ok || result.ok !== true) throw new Error(result.error?.message ?? '表格操作失败。');
    return result.value;
  }, []);
  const load = useCallback(async (table?: Table) => {
    try {
      const list = await call('list') as Table[];
      setTables(list); setError('');
      const current = table ?? selected ?? list[0];
      setSelected(current);
      setRows(current ? await call('rows', { tableId: current.id }) as Row[] : []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '表格读取失败。') }
  }, [call, selected]);
  useEffect(() => { void load() }, []);
  const create = async () => {
    setBusy(true); setError('');
    try {
      const fields = draft.fields.split(',').map(part => part.trim()).filter(Boolean).map(part => {
        const [name, type] = part.split(':').map(value => value.trim());
        return { name, type };
      });
      const table = await call('create', { name: draft.name, fields }) as Table;
      setDraft({ ...draft, name: '' }); await load(table);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败。') }
    finally { setBusy(false) }
  };
  const addRow = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      const values: Record<string, unknown> = {};
      for (const field of selected.fields) {
        const raw = rowDraft[field.id] ?? '';
        if (raw === '') continue;
        values[field.id] = field.type === 'number' ? Number(raw) : field.type === 'boolean' ? raw === 'true' : raw;
      }
      await call('add-row', { tableId: selected.id, values });
      setRowDraft({}); await load(selected);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '新增失败。') }
    finally { setBusy(false) }
  };
  const importCsv = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) { setError('CSV 不能超过 5 MiB。'); return }
    setBusy(true); setError('');
    try {
      const table = await call('import', { name: file.name.replace(/\.csv$/i, ''), filename: file.name, content: await file.text() }) as Table;
      await load(table);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导入失败。') }
    finally { setBusy(false) }
  };
  const renameField = async (field: Field) => {
    if (!selected) return;
    const name = window.prompt('新的字段名', field.name);
    if (!name || name.trim() === field.name) return;
    setBusy(true); setError('');
    try { await call('rename-field', { tableId: selected.id, fieldId: field.id, name, expectedRevision: selected.revision }); await load(selected) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '字段改名失败。') }
    finally { setBusy(false) }
  };
  const deleteField = async (field: Field) => {
    if (!selected || !window.confirm(`删除字段「${field.name}」及该列数据？`)) return;
    setBusy(true); setError('');
    try { await call('delete-field', { tableId: selected.id, fieldId: field.id, expectedRevision: selected.revision }); await load(selected) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '字段删除失败。') }
    finally { setBusy(false) }
  };
  return <section style={{ maxWidth: 900, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="tables">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>在线表格</h1>
    <p style={muted}>带类型的业务表与并发修订控制。CSV/Office 文件是独立文档，不会自动变成这里的业务表。</p>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>}
    <div style={{ ...card, marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>新建表格</h2>
      <label>名称<input value={draft.name} maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>字段（名称:类型，逗号分隔）<input value={draft.fields} onChange={event => setDraft({ ...draft, fields: event.target.value })} style={input} /></label>
      <button type="button" style={{ ...button, marginTop: 12 }} disabled={busy || !draft.name.trim()} onClick={() => void create()}>创建</button>
    </div>
    <div style={{ ...card, marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>从 CSV 导入新表</h2>
      <p style={muted}>一次性导入，生成新表并记录来源文件摘要；不会与原文件双向同步。</p>
      <input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.currentTarget.value = ''; if (file) void importCsv(file);
      }} />
    </div>
    {(tables?.length ?? 0) === 0 ? <p role="status">{tables ? '还没有表格。' : '正在读取表格…'}</p>
      : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {tables?.map(table => <button key={table.id} type="button" style={{ ...button, fontWeight: table.id === selected?.id ? 600 : 400 }} onClick={() => void load(table)}>{table.name}</button>)}
      </div>}
    {selected && <div style={card}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>{selected.name} <span style={muted}>修订 {selected.revision}</span></h2>
      {selected.source && <p style={muted}>来源 {selected.source.filename} · {selected.source.bytes} bytes · SHA-256 {selected.source.sha256.slice(0, 16)}…</p>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead><tr>{selected.fields.map(field => <th key={field.id} style={{ textAlign: 'left', padding: 8, borderBottom: '1px solid var(--dsw-alias-border-l2)' }}>
            {field.name}<span style={muted}> · {field.type}</span>
            <button type="button" style={{ ...button, padding: '1px 6px', marginLeft: 6 }} disabled={busy} onClick={() => void renameField(field)}>改名</button>
            <button type="button" style={{ ...button, padding: '1px 6px', marginLeft: 4 }} disabled={busy} onClick={() => void deleteField(field)}>删除</button>
          </th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>{selected.fields.map(field => <td key={field.id} style={{ padding: 8, borderBottom: '1px solid var(--dsw-alias-border-l2)' }}>{render(row.values[field.id])}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {rows.length === 0 && <p style={muted}>暂无记录。</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8, marginTop: 12 }}>
        {selected.fields.map(field => <label key={field.id}>{field.name}
          {field.type === 'boolean'
            ? <select value={rowDraft[field.id] ?? ''} onChange={event => setRowDraft({ ...rowDraft, [field.id]: event.target.value })} style={input}><option value="">未填</option><option value="true">是</option><option value="false">否</option></select>
            : <input type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'} value={rowDraft[field.id] ?? ''} onChange={event => setRowDraft({ ...rowDraft, [field.id]: event.target.value })} style={input} />}
        </label>)}
      </div>
      <button type="button" style={{ ...button, marginTop: 12 }} disabled={busy} onClick={() => void addRow()}>新增记录</button>
    </div>}
  </section>;
}

function render(value: string | number | boolean | null | undefined): string {
  return value === null || value === undefined ? '' : typeof value === 'boolean' ? (value ? '是' : '否') : String(value);
}

export const name = 'workdsh-plugin-tables-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-tables', label: '在线表格', order: 22 }, Tables));
}
