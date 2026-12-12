import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { automationsManagementPath } from './management-path.js';

type Rule = { id: string, name: string, everyMinutes: number, timeZone: string, prompt: string, enabled: boolean, nextRunAt: number }
type Run = { id: string, ruleId: string, scheduledFor: number, status: string, finishedAt?: number, sessionId?: string, error?: string }
type Snapshot = { rules: Rule[], runs: Run[] }

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };
const card = { padding: 20, borderRadius: 14, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' };
const button = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'inherit', font: 'inherit', cursor: 'pointer' };

function Automations(_props: PropsRuntime<'settings.section'>) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ name: '', everyMinutes: 60, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', cwd: '', prompt: '' });
  const call = useCallback(async (endpoint: string, payload: Record<string, unknown> = {}) => {
    const response = await fetch(automationsManagementPath, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }), signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json() as { ok?: boolean, value?: unknown, error?: { message?: string } };
    if (!response.ok || result.ok !== true) throw new Error(result.error?.message ?? '自动化操作失败。');
    return result.value;
  }, []);
  const refresh = useCallback(async () => {
    try { setSnapshot(await call('list') as Snapshot); setError('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : '自动化读取失败。') }
  }, [call]);
  useEffect(() => {
    const lifetime = new AbortController();
    void refresh();
    const timer = setInterval(() => { if (!lifetime.signal.aborted) void refresh() }, 15_000);
    return () => { clearInterval(timer); lifetime.abort() };
  }, [refresh]);
  const act = async (endpoint: string, payload: Record<string, unknown>) => {
    setBusy(true); setError('');
    try { await call(endpoint, payload); await refresh(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : '自动化操作失败。'); return false }
    finally { setBusy(false) }
  };
  const create = async () => {
    if (await act('create', { ...draft })) setDraft({ ...draft, name: '', prompt: '' });
  };
  return <section style={{ maxWidth: 720, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="automations">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>自动化</h1>
    <p style={muted}>周期任务由本机 Host 按持久规则执行；Host 停机时不会运行，重启后只补下一个未来周期，不重放错过的周期。</p>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>}
    <div style={{ ...card, marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>新建周期任务</h2>
      <label>名称<input value={draft.name} maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })} style={{ display: 'block', width: '100%', padding: 8, marginTop: 4 }} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>周期（分钟）<input type="number" min={1} max={525600} value={draft.everyMinutes} onChange={event => setDraft({ ...draft, everyMinutes: Number(event.target.value) })} style={{ display: 'block', width: '100%', padding: 8, marginTop: 4 }} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>时区<input value={draft.timeZone} onChange={event => setDraft({ ...draft, timeZone: event.target.value })} style={{ display: 'block', width: '100%', padding: 8, marginTop: 4 }} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>工作目录（绝对路径）<input value={draft.cwd} onChange={event => setDraft({ ...draft, cwd: event.target.value })} style={{ display: 'block', width: '100%', padding: 8, marginTop: 4 }} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>任务提示<textarea value={draft.prompt} maxLength={20000} rows={4} onChange={event => setDraft({ ...draft, prompt: event.target.value })} style={{ display: 'block', width: '100%', padding: 8, marginTop: 4 }} /></label>
      <button type="button" style={{ ...button, marginTop: 12 }} disabled={busy || !draft.name.trim() || !draft.prompt.trim() || !draft.cwd.trim()} onClick={() => void create()}>创建</button>
    </div>
    {(snapshot?.rules.length ?? 0) === 0 ? <p role="status">{snapshot ? '还没有周期任务。' : '正在读取自动化…'}</p>
      : snapshot?.rules.map(rule => <div key={rule.id} style={{ ...card, marginBottom: 12 }}>
        <strong>{rule.name}</strong> <span style={muted}>每 {rule.everyMinutes} 分钟 · {rule.timeZone} · 下次 {new Date(rule.nextRunAt).toLocaleString()}</span>
        <p style={{ ...muted, marginBottom: 8 }}>{rule.prompt}</p>
        <button type="button" style={button} disabled={busy} onClick={() => void act(rule.enabled ? 'disable' : 'enable', { id: rule.id })}>{rule.enabled ? '停用' : '启用'}</button>
        {snapshot.runs.filter(run => run.ruleId === rule.id).slice(0, 5).map(run => <p key={run.id} style={{ ...muted, marginBottom: 0 }}>
          {new Date(run.scheduledFor).toLocaleString()} · {run.status}{run.error ? ` · ${run.error}` : ''}
          {run.status === 'running' && <button type="button" style={{ ...button, marginLeft: 8 }} disabled={busy} onClick={() => void act('cancel', { runId: run.id })}>取消</button>}
        </p>)}
      </div>)}
  </section>;
}

export const name = 'workdsh-plugin-automations-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-automations', label: '自动化', order: 21 }, Automations));
}
