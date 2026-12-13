import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { pagesManagementPath } from './management-path.js';

type Page = { id: string, name: string, content: string, tableIds: string[], revision: number, publishedRevision: number | null, reviewRequired: boolean, reviewStatus: 'draft' | 'pending' | 'approved' | 'rejected', approvedRevision: number | null }
type Revision = { id: string, revision: number, content: string, publishedAt: number, snapshots: Array<{ tableId: string, name: string, rows: Array<Record<string, string | number | boolean | null>> }> }
type Review = { id: string, revision: number, decision: 'approved' | 'rejected', comment: string, createdAt: number }

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };
const card = { padding: 20, borderRadius: 14, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' };
const button = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'inherit', font: 'inherit', cursor: 'pointer' };
const input = { width: '100%', padding: 8, marginTop: 4 };

function Pages(_props: PropsRuntime<'settings.section'>) {
  const [pages, setPages] = useState<Page[]>();
  const [selected, setSelected] = useState<Page>();
  const [draft, setDraft] = useState({ name: '', content: '', tableIds: '', reviewRequired: false });
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const call = useCallback(async (endpoint: string, payload: Record<string, unknown> = {}) => {
    const response = await fetch(pagesManagementPath, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }), signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json() as { ok?: boolean, value?: unknown, error?: { message?: string } };
    if (!response.ok || result.ok !== true) throw new Error(result.error?.message ?? '页面操作失败。');
    return result.value;
  }, []);
  const open = useCallback(async (page: Page) => {
    setSelected(page);
    setDraft({ name: page.name, content: page.content, tableIds: page.tableIds.join(', '), reviewRequired: page.reviewRequired });
    setRevisions(await call('revisions', { pageId: page.id }) as Revision[]);
    setReviews(await call('reviews', { pageId: page.id }) as Review[]);
  }, [call]);
  const load = useCallback(async () => {
    try {
      const list = await call('list') as Page[];
      setPages(list); setError('');
      const current = list.find(page => page.id === selected?.id) ?? list[0];
      if (current) await open(current); else setSelected(undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '页面读取失败。') }
  }, [call, open, selected?.id]);
  useEffect(() => { void load() }, []);
  const act = async (endpoint: string, payload: Record<string, unknown>) => {
    setBusy(true); setError('');
    try { await call(endpoint, payload); await load(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : '页面操作失败。'); return false }
    finally { setBusy(false) }
  };
  const create = async () => {
    if (await act('create', { name: draft.name, content: draft.content, tableIds: parseIds(draft.tableIds) })) {
      setDraft({ name: '', content: '', tableIds: '', reviewRequired: false });
    }
  };
  const save = async () => {
    if (selected) await act('update', { pageId: selected.id, name: draft.name, content: draft.content, tableIds: parseIds(draft.tableIds), reviewRequired: draft.reviewRequired, expectedRevision: selected.revision });
  };
  return <section style={{ maxWidth: 900, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="pages">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>业务页面</h1>
    <p style={muted}>页面内容是纯文本，按原样展示；绑定表格在发布时生成不可变快照。发布与导出文件是两件事。</p>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>}
    {(pages?.length ?? 0) === 0 ? <p role="status">{pages ? '还没有页面。' : '正在读取页面…'}</p>
      : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {pages?.map(page => <button key={page.id} type="button" style={{ ...button, fontWeight: page.id === selected?.id ? 600 : 400 }} onClick={() => void open(page)}>{page.name}{page.publishedRevision === null ? '' : ' · 已发布'}</button>)}
      </div>}
    <div style={{ ...card, marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>{selected ? '编辑页面' : '新建页面'}</h2>
      <label>名称<input value={draft.name} maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>绑定表格 ID（逗号分隔，可选）<input value={draft.tableIds} onChange={event => setDraft({ ...draft, tableIds: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}>内容<textarea value={draft.content} rows={8} maxLength={200000} onChange={event => setDraft({ ...draft, content: event.target.value })} style={input} /></label>
      <label style={{ display: 'block', marginTop: 10 }}><input type="checkbox" checked={draft.reviewRequired} onChange={event => setDraft({ ...draft, reviewRequired: event.target.checked })} /> 发布前需要另一位成员审阅通过</label>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button type="button" style={button} disabled={busy || !draft.name.trim()} onClick={() => void (selected ? save() : create())}>{selected ? '保存' : '创建'}</button>
        {selected && <button type="button" style={button} disabled={busy} onClick={() => void act('request-review', { pageId: selected.id, expectedRevision: selected.revision })}>提交审阅</button>}
        {selected && selected.reviewStatus === 'pending' && <>
          <button type="button" style={button} disabled={busy} onClick={() => { const comment = window.prompt('审阅意见（可留空）') ?? ''; void act('review', { pageId: selected.id, decision: 'approved', comment, expectedRevision: selected.revision }) }}>同意</button>
          <button type="button" style={button} disabled={busy} onClick={() => { const comment = window.prompt('拒绝原因') ?? ''; void act('review', { pageId: selected.id, decision: 'rejected', comment, expectedRevision: selected.revision }) }}>拒绝</button>
        </>}
        {selected && <button type="button" style={button} disabled={busy} onClick={() => void act('publish', { pageId: selected.id, expectedRevision: selected.revision })}>发布</button>}
        {selected && selected.publishedRevision !== null && <button type="button" style={button} disabled={busy} onClick={() => void act('revoke', { pageId: selected.id, expectedRevision: selected.revision })}>撤销发布</button>}
      </div>
      {selected && <p style={muted}>修订 {selected.revision} · {selected.publishedRevision === null ? '未发布' : `已发布修订 ${selected.publishedRevision}`} · 审阅 {reviewLabel(selected.reviewStatus)}{selected.reviewRequired ? '（发布必须审阅）' : ''}</p>}
      {selected && reviews.length > 0 && <div style={{ marginTop: 8 }}>
        {reviews.map(review => <p key={review.id} style={muted}>修订 {review.revision} · {review.decision === 'approved' ? '同意' : '拒绝'} · {new Date(review.createdAt).toLocaleString()}{review.comment ? ` · ${review.comment}` : ''}</p>)}
      </div>}
    </div>
    {selected && revisions.length > 0 && <div style={card}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>发布历史</h2>
      {revisions.map(revision => <details key={revision.id} style={{ marginBottom: 10 }}>
        <summary>修订 {revision.revision} · {new Date(revision.publishedAt).toLocaleString()}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', ...muted }}>{revision.content}</pre>
        {revision.snapshots.map(snapshot => <div key={snapshot.tableId}>
          <strong>{snapshot.name}</strong>
          <table style={{ borderCollapse: 'collapse', width: '100%', marginBottom: 8 }}>
            <tbody>{snapshot.rows.map((row, index) => <tr key={index}>{Object.values(row).map((value, column) => <td key={column} style={{ padding: 6, borderBottom: '1px solid var(--dsw-alias-border-l2)' }}>{String(value ?? '')}</td>)}</tr>)}</tbody>
          </table>
        </div>)}
      </details>)}
    </div>}
  </section>;
}

function parseIds(value: string): string[] {
  return [...new Set(value.split(',').map(part => part.trim()).filter(Boolean))];
}

function reviewLabel(status: Page['reviewStatus']): string {
  return status === 'pending' ? '待审阅' : status === 'approved' ? '已通过' : status === 'rejected' ? '已拒绝' : '草稿';
}

export const name = 'workdsh-plugin-pages-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-pages', label: '业务页面', order: 23 }, Pages));
}
