import * as React from 'react';
import { useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { parseMemberUsage, remaining, type MemberUsage } from './summary.js';

const style = { maxWidth: 560, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' };
const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };

function Usage(_props: PropsRuntime<'settings.section'>) {
  const [usage, setUsage] = useState<MemberUsage>();
  const [error, setError] = useState('');
  useEffect(() => {
    const lifetime = new AbortController();
    fetch('/api/member/model-usage', { credentials: 'same-origin', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]) })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 401 || response.status === 404 ? '用量统计只在企业登录后可用。' : '用量读取失败，请稍后重试。');
        const value = parseMemberUsage(await response.json());
        if (!lifetime.signal.aborted) { setUsage(value); setError(''); }
      })
      .catch(cause => { if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '用量读取失败。'); });
    return () => lifetime.abort();
  }, []);
  return <section style={style} data-testid="member-usage">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>用量与配额</h1>
    <p style={muted}>显示当前成员在公司模型网关上已归属的调用。配额由后台网关执行；此处显示的是记录，不代表已强制限制。</p>
    {error ? <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>
      : !usage ? <p role="status">正在读取用量…</p>
      : <div style={{ padding: 24, borderRadius: 16, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' }}>
        <dl style={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: 14, margin: 0 }}>
          <dt>已归属调用</dt><dd style={{ margin: 0 }}>{usage.requests}</dd>
          <dt>已报告 Token</dt><dd style={{ margin: 0 }}>{usage.tokens === null ? '未知' : usage.tokens}</dd>
          <dt>未知 Token 调用</dt><dd style={{ margin: 0 }}>{usage.unknownTokenRequests} 次</dd>
          <dt>生效配额</dt><dd style={{ margin: 0 }}>{usage.quotaScope === null ? '未设置' : scopeLabel(usage.quotaScope)}</dd>
          <dt>Token 预算</dt><dd style={{ margin: 0 }}>{usage.tokenLimit === null ? '未设置' : `${usage.tokens ?? '未知'} / ${usage.tokenLimit}（剩余 ${remaining(usage.tokenLimit, usage.tokens) ?? '未知'}）`}</dd>
          <dt>调用预算</dt><dd style={{ margin: 0 }}>{usage.requestLimit === null ? '未设置' : `${usage.requests} / ${usage.requestLimit}（剩余 ${remaining(usage.requestLimit, usage.requests)}）`}</dd>
        </dl>
        {usage.unknownTokenRequests > 0 && <p style={{ ...muted, marginBottom: 0 }}>部分调用没有上游用量，合计 Token 只算已报告部分；未知不等于 0。</p>}
      </div>}
  </section>;
}

function scopeLabel(scope: NonNullable<MemberUsage['quotaScope']>): string {
  return { MEMBER: '成员配额', PROJECT: '项目配额', ORGANIZATION: '组织配额' }[scope];
}

export const name = 'workdsh-plugin-usage-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-usage', label: '用量与配额', order: 19 }, Usage));
}
