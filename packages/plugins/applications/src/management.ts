import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { IdentityService } from 'workdsh-contracts';
import type { Actor, ApplicationInput, ApplicationStore } from './store.js';
import { applicationsManagementPath } from './management-path.js';
import { randomUUID } from 'node:crypto';

interface Sessions {
  create(request: { cwd: string, agentPreset?: string, reusable: (sessionId: string) => boolean }): Promise<{ sessionId: string } | string>
  prompt(request: { requestId: string, sessionId: string, mode: 'queue', content: ReadonlyArray<{ type: 'text', text: string }> }): Promise<unknown>
}

declare module '@deepseek-ai/cordis' { interface Context { workdshIdentity: IdentityService, sessionController: Sessions } }
export { applicationsManagementPath };

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } });

export function registerApplicationsConnection(ctx: Context, store: ApplicationStore): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const unregister = connection.fetch.register({
    path: applicationsManagementPath, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        const actor = await ctx.workdshIdentity.resolve(undefined, request.signal) as unknown as Actor;
        const body = await request.json() as { endpoint?: unknown, payload?: Record<string, unknown> };
        const payload = body?.payload ?? {};
        const endpoint = body?.endpoint;
        if (endpoint === 'list') return Response.json(ok(store.list(actor)));
        if (endpoint === 'get' && typeof payload.id === 'string') return Response.json(ok(store.get(actor, payload.id)));
        if (endpoint === 'create') return Response.json(ok(await store.create(actor, input(payload))));
        if (endpoint === 'update' && typeof payload.id === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.update(actor, payload.id, input(payload), Number(payload.expectedRevision))));
        }
        if (endpoint === 'duplicate' && typeof payload.id === 'string') return Response.json(ok(await store.duplicate(actor, payload.id)));
        if (endpoint === 'launch' && typeof payload.id === 'string' && typeof payload.cwd === 'string') {
          const application = store.get(actor, payload.id);
          if (!application.prompt.trim()) throw new Error('applications/invalid-prompt');
          if (!payload.cwd.startsWith('/') || payload.cwd.length > 4096) throw new Error('applications/invalid-cwd');
          const created = await ctx.sessionController.create({
            cwd: payload.cwd, reusable: () => false,
            ...(application.presetId === null ? {} : { agentPreset: application.presetId }),
          });
          const sessionId = typeof created === 'string' ? created : String(created.sessionId);
          if (!sessionId || sessionId === 'undefined') throw new Error('applications/internal');
          await ctx.sessionController.prompt({ requestId: `application-${randomUUID()}`, sessionId, mode: 'queue',
            content: [{ type: 'text', text: application.prompt }] });
          return Response.json(ok({ sessionId }));
        }
        if (endpoint === 'remove' && typeof payload.id === 'string' && Number.isInteger(payload.expectedRevision)) {
          await store.remove(actor, payload.id, Number(payload.expectedRevision));
          return Response.json(ok({ removed: true }));
        }
        return Response.json(fail('applications/invalid-request', '应用请求无效。'), { status: 400 });
      } catch (cause) {
        const code = cause instanceof Error && cause.message.startsWith('applications/') ? cause.message : 'applications/internal';
        const known: Record<string, string> = {
          'applications/not-found': '应用不存在。', 'applications/revision-conflict': '应用已被更新，请刷新后重试。',
          'applications/invalid-name': '应用名称无效。', 'applications/invalid-description': '应用说明无效。',
          'applications/invalid-preset': '专家预设无效。', 'applications/invalid-skills': '技能引用无效。',
          'applications/invalid-connectors': '连接器引用无效。', 'applications/invalid-prompt': '默认提示无效。',
          'applications/invalid-cwd': '工作目录必须是绝对路径。',
        };
        return Response.json(fail(code, known[code] ?? '应用操作失败。'),
          { status: code === 'applications/revision-conflict' ? 409 : code === 'applications/internal' ? 500 : 400 });
      }
    },
  });
  ctx.effect(() => unregister, 'workdsh.applications.fetch');
}

function input(payload: Record<string, unknown>): ApplicationInput {
  return {
    name: String(payload.name ?? ''),
    ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
    ...(payload.presetId === null || typeof payload.presetId === 'string' ? { presetId: payload.presetId as string | null } : {}),
    ...(Array.isArray(payload.skillIds) ? { skillIds: payload.skillIds as string[] } : {}),
    ...(Array.isArray(payload.connectorIds) ? { connectorIds: payload.connectorIds as string[] } : {}),
    ...(typeof payload.prompt === 'string' ? { prompt: payload.prompt } : {}),
  };
}
