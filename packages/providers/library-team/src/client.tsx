import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { fileSize, parseAssets, parseRevisions, type AssetRevision, type AssetSummary } from './format.js';

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };
const card = { padding: 20, borderRadius: 14, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' };
const button = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'inherit', font: 'inherit', cursor: 'pointer' };

function TeamAssets(_props: PropsRuntime<'settings.section'>) {
  const [assets, setAssets] = useState<AssetSummary[]>();
  const [history, setHistory] = useState<Record<string, AssetRevision[]>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/member/assets', { credentials: 'same-origin', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 404 ? '团队资料只在企业登录后可用。' : '团队资料读取失败。');
      setAssets(parseAssets(await response.json())); setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '团队资料读取失败。') }
  }, []);
  useEffect(() => { void refresh() }, [refresh]);
  const upload = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) { setError('单个文件不能超过 5 MiB。'); return }
    setBusy(true); setError('');
    try {
      const base64 = await readBase64(file);
      const response = await fetch('/api/member/assets', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, mediaType: file.type || 'application/octet-stream', base64 }),
        signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error('上传失败，请检查登录和网络。');
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '上传失败。') }
    finally { setBusy(false) }
  };
  const download = async (asset: AssetSummary) => {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/member/assets/item?id=${encodeURIComponent(asset.id)}`, { credentials: 'same-origin', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error('下载失败，请检查登录和网络。');
      const value = await response.json() as { base64?: string };
      if (!value.base64) throw new Error('下载内容无效。');
      const bytes = Uint8Array.from(atob(value.base64), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: asset.mediaType }));
      const link = document.createElement('a'); link.href = url; link.download = asset.name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '下载失败。') }
    finally { setBusy(false) }
  };
  const remove = async (asset: AssetSummary) => {
    if (!window.confirm(`删除团队资料「${asset.name}」？`)) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/member/assets/item', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: asset.id }), signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(response.status === 403 ? '只有上传者或管理员可以删除。' : '删除失败。');
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '删除失败。') }
    finally { setBusy(false) }
  };
  const showHistory = async (asset: AssetSummary) => {
    if (history[asset.id]) { const next = { ...history }; delete next[asset.id]; setHistory(next); return }
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/member/assets/revisions?id=${encodeURIComponent(asset.id)}`, { credentials: 'same-origin', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error('读取历史失败。');
      setHistory({ ...history, [asset.id]: parseRevisions(await response.json()) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取历史失败。') }
    finally { setBusy(false) }
  };
  const downloadRevision = async (asset: AssetSummary, revision: AssetRevision) => {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/member/assets/revisions?id=${encodeURIComponent(asset.id)}&revision=${revision.revision}`, { credentials: 'same-origin', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error('下载历史版本失败。');
      const value = await response.json() as { base64?: string };
      if (!value.base64) throw new Error('下载内容无效。');
      const bytes = Uint8Array.from(atob(value.base64), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: revision.mediaType }));
      const link = document.createElement('a'); link.href = url; link.download = asset.name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '下载历史版本失败。') }
    finally { setBusy(false) }
  };
  return <section style={{ maxWidth: 720, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="team-assets">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>团队资料</h1>
    <p style={muted}>组织共享的原始文件存放在公司后台；上传、下载与删除都经过成员会话验证。个人资料库不会被自动复制。</p>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>}
    <div style={{ ...card, marginBottom: 16 }}>
      <label style={{ display: 'block', fontWeight: 600 }}>上传文件（≤ 5 MiB）
        <input type="file" disabled={busy} style={{ display: 'block', marginTop: 8 }} onChange={event => {
          const file = event.target.files?.[0]; event.currentTarget.value = ''; if (file) void upload(file);
        }} />
      </label>
    </div>
    {!assets ? <p role="status">正在读取团队资料…</p>
      : assets.length === 0 ? <p role="status">还没有团队资料。</p>
      : <div style={card}>{assets.map(asset => <div key={asset.id} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 0', borderBottom: '1px solid var(--dsw-alias-border-l2)' }}>
        <div style={{ flex: 1 }}>
          <strong>{asset.name}</strong>
          <p style={{ ...muted, margin: 0 }}>{fileSize(asset.size)} · {asset.mediaType} · 修订 {asset.revision} · {new Date(asset.updatedAt).toLocaleString()}</p>
          {history[asset.id] && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {history[asset.id].map(revision => <li key={revision.revision} style={muted}>
              修订 {revision.revision} · {fileSize(revision.size)} · {new Date(revision.createdAt).toLocaleString()}
              {' '}<button type="button" style={{ ...button, padding: '2px 8px' }} disabled={busy} onClick={() => void downloadRevision(asset, revision)}>下载</button>
            </li>)}
          </ul>}
        </div>
        <button type="button" style={button} disabled={busy} onClick={() => void download(asset)}>下载</button>
        <button type="button" style={button} disabled={busy} onClick={() => void showHistory(asset)}>{history[asset.id] ? '收起' : '历史'}</button>
        <button type="button" style={button} disabled={busy} onClick={() => void remove(asset)}>删除</button>
      </div>)}</div>}
  </section>;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取文件。'));
    reader.onload = () => {
      const value = String(reader.result ?? '');
      const index = value.indexOf(',');
      if (index < 0) reject(new Error('无法读取文件。')); else resolve(value.slice(index + 1));
    };
    reader.readAsDataURL(file);
  });
}

export const name = 'workdsh-provider-library-team-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-library-team', label: '团队资料', order: 25 }, TeamAssets));
}
