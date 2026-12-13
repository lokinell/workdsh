import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { IdentityService } from 'workdsh-contracts';
import type { Actor, FieldType, TableStore } from './store.js';
import { tablesManagementPath } from './management-path.js';

declare module '@deepseek-ai/cordis' { interface Context { workdshIdentity: IdentityService } }
export { tablesManagementPath };

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } });

export function registerTablesConnection(ctx: Context, store: TableStore): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const unregister = connection.fetch.register({
    path: tablesManagementPath, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        const actor = await ctx.workdshIdentity.resolve(undefined, request.signal) as unknown as Actor;
        const body = await request.json() as { endpoint?: unknown, payload?: Record<string, unknown> };
        const payload = body?.payload ?? {};
        const endpoint = body?.endpoint;
        if (endpoint === 'list') return Response.json(ok(store.list(actor)));
        if (endpoint === 'create' && Array.isArray(payload.fields)) {
          return Response.json(ok(await store.createTable(actor, { name: String(payload.name ?? ''), fields: payload.fields as Array<{ name: string, type: FieldType }> })));
        }
        if (endpoint === 'import' && typeof payload.name === 'string' && typeof payload.filename === 'string' && typeof payload.content === 'string') {
          return Response.json(ok(await store.importCsv(actor, { name: payload.name, filename: payload.filename, content: payload.content })));
        }
        if (endpoint === 'rows' && typeof payload.tableId === 'string') return Response.json(ok(store.rows(actor, payload.tableId)));
        if (endpoint === 'add-row' && typeof payload.tableId === 'string' && status(payload.values)) {
          return Response.json(ok(await store.addRow(actor, payload.tableId, payload.values)));
        }
        if (endpoint === 'update-row' && typeof payload.tableId === 'string' && typeof payload.rowId === 'string'
          && status(payload.values) && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.updateRow(actor, payload.tableId, payload.rowId, payload.values, Number(payload.expectedRevision))));
        }
        if (endpoint === 'delete-row' && typeof payload.tableId === 'string' && typeof payload.rowId === 'string' && Number.isInteger(payload.expectedRevision)) {
          await store.deleteRow(actor, payload.tableId, payload.rowId, Number(payload.expectedRevision));
          return Response.json(ok({ deleted: true }));
        }
        if (endpoint === 'add-field' && typeof payload.tableId === 'string' && Number.isInteger(payload.expectedRevision)
          && status(payload.field) && typeof payload.field.name === 'string' && typeof payload.field.type === 'string') {
          return Response.json(ok(await store.addField(actor, payload.tableId,
            { name: payload.field.name, type: payload.field.type as FieldType }, Number(payload.expectedRevision))));
        }
        if (endpoint === 'rename-field' && typeof payload.tableId === 'string' && typeof payload.fieldId === 'string'
          && typeof payload.name === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.renameField(actor, payload.tableId, payload.fieldId, payload.name, Number(payload.expectedRevision))));
        }
        if (endpoint === 'delete-field' && typeof payload.tableId === 'string' && typeof payload.fieldId === 'string' && Number.isInteger(payload.expectedRevision)) {
          return Response.json(ok(await store.deleteField(actor, payload.tableId, payload.fieldId, Number(payload.expectedRevision))));
        }
        return Response.json(fail('tables/invalid-request', '表格请求无效。'), { status: 400 });
      } catch (cause) {
        const code = cause instanceof Error && cause.message.startsWith('tables/') ? cause.message : 'tables/internal';
        const known: Record<string, string> = {
          'tables/not-found': '表格或记录不存在。', 'tables/revision-conflict': '数据已被更新，请刷新后重试。',
          'tables/invalid-name': '表格名称无效。', 'tables/invalid-fields': '字段定义无效。',
          'tables/invalid-field': '字段名无效。', 'tables/invalid-field-type': '字段类型无效。',
          'tables/duplicate-field': '字段名重复。', 'tables/too-many-fields': '字段数量超过限制。',
          'tables/unknown-field': '记录包含未知字段。', 'tables/invalid-values': '记录值类型不正确。',
          'tables/invalid-import': 'CSV 内容无效或超过限制。', 'tables/too-many-rows': '导入记录数超过限制。',
        };
        return Response.json(fail(code, known[code] ?? '表格操作失败。'),
          { status: code === 'tables/revision-conflict' ? 409 : code === 'tables/internal' ? 500 : 400 });
      }
    },
  });
  ctx.effect(() => unregister, 'workdsh.tables.fetch');
}

function status(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
