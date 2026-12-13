import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { applicationsManagementPath } from './management-path.js';
import { unresolvedReferences } from './reference-hints.js';

type Application = {
  id: string, name: string, description: string, presetId: string | null,
  skillIds: string[], connectorIds: string[], prompt: string, revision: number,
}

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };
const card = { padding: 20, borderRadius: 14, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' };
const button = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'inherit', font: 'inherit', cursor: 'pointer' };
const input = { width: '100%', padding: 8, marginTop: 4 };
const empty = { name: '', description: '', presetId: '', skillIds: '', connectorIds: '', prompt: '', cwd: '' };

function Applications(_props: PropsRuntime<'settings.section'>) {
  const [applications, setApplications] = useState<Application[]>();
  const [selected, setSelected] = useState<Application>();
  const [draft, setDraft] = useState(empty);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<{ skills?: Set<string>, connectors?: Set<string> }>({});
  const call = useCallback(async (endpoint: string, payload: Record<string, unknown> = {}) => {
    const response = await fetch(applicationsManagementPath, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }), signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json() as { ok?: boolean, value?: unknown, error?: { message?: string } };
    if (!response.ok || result.ok !== true) throw new Error(result.error?.message ?? '应用操作失败。');
    return result.value;
  }, []);
  const load = useCallback(async () => {
    try {
      const list = await call('list') as Application[];
      setApplications(list); setError('');
      const current = list.find(row => row.id === selected?.id) ?? list[0];
      if (current) open(current); else { setSelected(undefined); setDraft(empty) }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '应用读取失败。') }
  }, [call, selected?.id]);
  const open = (application: Application) => {
    setSelected(application);
    setDraft({ name: application.name, description: application.description, presetId: application.presetId ?? '', cwd: draft.cwd,
      skillIds: application.skillIds.join(', '), connectorIds: application.connectorIds.join(', '), prompt: application.prompt });
  };
  useEffect(() => { void load() }, []);
  useEffect(() => { void (async () => {
    const inventory = async (path: string, field: 'name' | 'id') => {
      try {
        const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: 'list', payload: {} }), signal: AbortSignal.timeout(10_000) });
        if (!response.ok) return undefined;
        const result = await response.json() as { value?: unknown };
        if (!Array.isArray(result.value)) return undefined;
        return new Set(result.value.map(row => (row as Record<string, unknown>)?.[field]).filter((value): value is string => typeof value === 'string'));
      } catch { return undefined }
    };
    const [skills, connectors] = await Promise.all([inventory('/api/workdsh-skills', 'name'), inventory('/api/workdsh-connectors', 'id')]);
    setAvailable({ skills, connectors });
  })() }, []);
  const payload = () => ({
    name: draft.name, description: draft.description, presetId: draft.presetId || null,
    skillIds: parseIds(draft.skillIds), connectorIds: parseIds(draft.connectorIds), prompt: draft.prompt,
  });
  const act = async (endpoint: string, extra: Record<string, unknown>) => {
    setBusy(true); setError('');
    try { await call(endpoint, { ...payload(), ...extra }); await load(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : '应用操作失败。'); return false }
    finally { setBusy(false) }
  };
  const save = async () => {
    if (selected) { if (await act('update', { id: selected.id, expectedRevision: selected.revision })) setSelected(undefined) }
    else if (await act('create', {})) { setSelected(undefined); setDraft(empty) }
  };
  return <section style={{ maxWidth: 900, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="applications">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>行业应用</h1>
    <p style={muted}>把专家预设、技能和连接器组合成一个命名场景。引用保存为稳定 ID；卸载被引用插件不会删掉组合。应用不是 Profile，也不改变已有任务绑定。</p>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>}
    {(applications?.length ?? 0) === 0 ? <p role="status">{applications ? '还没有应用。' : '正在读取应用…'}</p>
      : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {applications?.map(application => <button key={application.id} type="button" style={{ ...button, fontWeight: application.id === selected?.id ? 600 : 400 }} onClick={() => open(application)}>{application.name}</button>)}
      </div>}
    <div style={card}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>{selected ? '编辑应用' : '新建应用'}</h2>
      <label>名称<input value={draft.name} maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>说明<input value={draft.description} maxLength={2000} onChange={event => setDraft({ ...draft, description: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>专家预设 ID<input value={draft.presetId} onChange={event => setDraft({ ...draft, presetId: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>技能 ID（逗号分隔）<input value={draft.skillIds} onChange={event => setDraft({ ...draft, skillIds: event.target.value })} style={input} /></label>
      {available.skills && unresolvedReferences(parseIds(draft.skillIds), available.skills).length > 0 && <p style={{ ...muted, color: '#985d08' }}>未安装或不存在的技能：{unresolvedReferences(parseIds(draft.skillIds), available.skills).join(', ')}</p>}
      <label style={{ display: 'block', marginTop: 10 }}>连接器 ID（逗号分隔）<input value={draft.connectorIds} onChange={event => setDraft({ ...draft, connectorIds: event.target.value })} style={input} /></label>
      {available.connectors && unresolvedReferences(parseIds(draft.connectorIds), available.connectors).length > 0 && <p style={{ ...muted, color: '#985d08' }}>未安装或不存在的连接器：{unresolvedReferences(parseIds(draft.connectorIds), available.connectors).join(', ')}</p>}
      <label style={{ display: 'block', marginTop: 10 }}>默认提示<textarea value={draft.prompt} rows={4} maxLength={20000} onChange={event => setDraft({ ...draft, prompt: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>启动工作目录（绝对路径）<input value={draft.cwd} onChange={event => setDraft({ ...draft, cwd: event.target.value })} style={input} /></label>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button type="button" style={button} disabled={busy || !draft.name.trim()} onClick={() => void save()}>{selected ? '保存' : '创建'}</button>
        {selected && <button type="button" style={button} disabled={busy} onClick={() => void act('duplicate', { id: selected.id })}>复制</button>}
        {selected && <button type="button" style={button} disabled={busy || !draft.prompt.trim() || !draft.cwd.trim()} onClick={() => void act('launch', { id: selected.id, cwd: draft.cwd })}>启动</button>}
        {selected && <button type="button" style={button} disabled={busy} onClick={() => { if (window.confirm('删除这个应用？已创建的会话不受影响。')) void act('remove', { id: selected.id, expectedRevision: selected.revision }) }}>删除</button>}
      </div>
      {selected && <p style={muted}>修订 {selected.revision}。启动会用专家预设新建会话并提交默认提示。</p>}
    </div>
  </section>;
}

function parseIds(value: string): string[] {
  return [...new Set(value.split(',').map(part => part.trim()).filter(Boolean))];
}

export const name = 'workdsh-plugin-applications-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-applications', label: '行业应用', order: 24 }, Applications));
}
