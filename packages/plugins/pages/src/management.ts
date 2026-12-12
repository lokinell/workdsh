import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { IdentityService } from 'workdsh-contracts';
import type { Actor, PageStore, TableSource } from './store.js';
import { pagesManagementPath } from './management-path.js';

declare module '@deepseek-ai/cordis' { interface Context { workdshIdentity: IdentityService, workdshTables: TableSource } }
export { pagesManagementPath };

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } });

export function registerPagesConnection(ctx: Context, store: PageStore): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const unregister = connection.fetch.register({
    path: pagesManagementPath, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        const actor = await ctx.workdshIdentity.resolve(undefined, request.signal) as unknown as Actor;
        const body = await request.json() as { endpoint?: unknown, payload?: Record<string, unknown> };
        const payload = body?.payload ?? {};
        const endpoint = body?.endpoint;
        if (endpoint === 'list') return Response.json(ok(store.list(actor)));
        if (endpoint === 'create') return Response.json(ok(await store.create(actor, {
          name: String(payload.name ?? ''), ...(typeof payload.content === 'string' ? { content: payload.content } : {}),
          ...(Array.isArray(payload.tableIds) ? { tableIds: payload.tableIds as string[] } : {}),
        })));
        if (endpoint === 'get' && typeof payload.pageId === 'string') return Response.json(ok(store.get(actor, payload.pageId)));
        if (endpoint === 'revisions' && typeof payload.pageId === 'string') return Response.json(ok(store.revisions(actor, payload.pageId)));
        if (endpoint === 'update' && typeof payload.pageId === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.update(actor, payload.pageId, {
            ...(typeof payload.name === 'string' ? { name: payload.name } : {}),
            ...(typeof payload.content === 'string' ? { content: payload.content } : {}),
            ...(Array.isArray(payload.tableIds) ? { tableIds: payload.tableIds as string[] } : {}),
          }, Number(payload.expectedRevision))));
        }
        if (endpoint === 'publish' && typeof payload.pageId === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.publish(actor, payload.pageId, ctx.workdshTables, Number(payload.expectedRevision))));
        }
        if (endpoint === 'revoke' && typeof payload.pageId === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.revoke(actor, payload.pageId, Number(payload.expectedRevision))));
        }
        return Response.json(fail('pages/invalid-request', '页面请求无效。'), { status: 400 });
      } catch (cause) {
        const code = cause instanceof Error && cause.message.startsWith('pages/') ? cause.message : 'pages/internal';
        const known: Record<string, string> = {
          'pages/not-found': '页面不存在。', 'pages/revision-conflict': '页面已被更新，请刷新后重试。',
          'pages/invalid-name': '页面名称无效。', 'pages/invalid-content': '页面内容无效。',
          'pages/invalid-bindings': '数据绑定无效。', 'pages/tables-unavailable': '表格插件未加载，无法发布绑定页面。',
          'pages/table-not-found': '绑定的表格不存在或无权访问。',
        };
        return Response.json(fail(code, known[code] ?? '页面操作失败。'),
          { status: code === 'pages/revision-conflict' ? 409 : code === 'pages/internal' ? 500 : 400 });
      }
    },
  });
  ctx.effect(() => unregister, 'workdsh.pages.fetch');
}
