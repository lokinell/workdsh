import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { AutomationScheduler, RuleInput } from './scheduler.js';
import { automationsManagementPath } from './management-path.js';
import type { IdentityService } from 'workdsh-contracts';

declare module '@deepseek-ai/cordis' { interface Context { workdshIdentity: IdentityService } }

export { automationsManagementPath };
const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } });

export function registerAutomationsConnection(ctx: Context, scheduler: AutomationScheduler): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const unregister = connection.fetch.register({
    path: automationsManagementPath, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        await ctx.workdshIdentity.resolve(undefined, request.signal);
        const body = await request.json() as { endpoint?: unknown, payload?: Record<string, unknown> };
        const payload = body?.payload ?? {};
        const endpoint = body?.endpoint;
        if (endpoint === 'list') return Response.json(ok({ rules: scheduler.list(), runs: scheduler.runs().slice(-50).reverse() }));
        if (endpoint === 'create') {
          const input: RuleInput = {
            name: text(payload.name, 120), prompt: text(payload.prompt, 20_000),
            everyMinutes: Number(payload.everyMinutes), timeZone: text(payload.timeZone, 64),
            ...(typeof payload.workspaceId === 'string' && payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
            ...(typeof payload.cwd === 'string' && payload.cwd ? { cwd: payload.cwd } : {}),
          };
          return Response.json(ok(await scheduler.createRule(input)));
        }
        if ((endpoint === 'enable' || endpoint === 'disable') && typeof payload.id === 'string') {
          return Response.json(ok(await scheduler.setEnabled(payload.id, endpoint === 'enable')));
        }
        if (endpoint === 'cancel' && typeof payload.runId === 'string') {
          const run = await scheduler.cancelRun(payload.runId);
          return run ? Response.json(ok(run)) : Response.json(fail('automations/not-running', '该运行已结束。'), { status: 409 });
        }
        return Response.json(fail('automations/invalid-request', '自动化请求无效。'), { status: 400 });
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : '';
        if (message.startsWith('automations/')) {
          const known: Record<string, string> = {
            'automations/not-found': '规则不存在。', 'automations/invalid-name': '规则名称无效。',
            'automations/invalid-prompt': '任务提示无效。', 'automations/invalid-interval': '周期必须是 1 到 525600 分钟。',
            'automations/invalid-time-zone': '时区无效。',
          };
          return Response.json(fail(message, known[message] ?? '自动化请求无效。'), { status: 400 });
        }
        return Response.json(fail('automations/internal', '自动化操作失败。'), { status: 500 });
      }
    },
  });
  ctx.effect(() => unregister, 'workdsh.automations.fetch');
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('automations/invalid-request');
  return value.trim();
}
