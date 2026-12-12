import * as React from 'react';
import { useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { parseModelPolicy, type ModelPolicyView } from './summary.js';

const muted = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 };

function Policy(_props: PropsRuntime<'settings.section'>) {
  const [policy, setPolicy] = useState<ModelPolicyView>();
  const [error, setError] = useState('');
  useEffect(() => {
    const lifetime = new AbortController();
    fetch('/api/member/model-policy', { credentials: 'same-origin', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]) })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 401 || response.status === 404 ? '模型策略只在企业登录后可用。' : '模型策略读取失败，请稍后重试。');
        const value = parseModelPolicy(await response.json());
        if (!lifetime.signal.aborted) { setPolicy(value); setError(''); }
      })
      .catch(cause => { if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '模型策略读取失败。'); });
    return () => lifetime.abort();
  }, []);
  return <section style={{ maxWidth: 560, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' }} data-testid="model-policy">
    <h1 style={{ fontSize: 24, marginTop: 0 }}>模型策略</h1>
    <p style={muted}>组织模型网关只接受下方允许的模型；未启用的策略不显示为“受管”。</p>
    {error ? <p role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p>
      : !policy ? <p role="status">正在读取模型策略…</p>
      : <div style={{ padding: 24, borderRadius: 16, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)' }}>
        <p style={{ marginTop: 0 }}><strong>{policy.enforced ? '已启用，由网关强制执行' : '未启用（当前不受模型白名单管理）'}</strong></p>
        {policy.allowedModels.length === 0
          ? <p style={{ ...muted, marginBottom: 0 }}>未设置允许列表。</p>
          : <ul style={{ margin: 0, paddingLeft: 20 }}>{policy.allowedModels.map(model => <li key={model}><code>{model}</code></li>)}</ul>}
        <p style={{ ...muted, marginBottom: 0 }}>策略修订 {policy.revision}。个人自定义模型仍由官方设置页管理，不会绕过网关策略。</p>
      </div>}
  </section>;
}

export const name = 'workdsh-plugin-model-policy-client';
export const inject = ['slots'];
export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'workdsh-model-policy', label: '模型策略', order: 20 }, Policy));
}
