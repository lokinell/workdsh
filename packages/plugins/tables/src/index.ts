import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-tools';
import { join } from 'node:path';
import { TableStore } from './store.js';
import { registerTablesConnection } from './management.js';

export const name = 'workdsh-plugin-tables';
export const inject = ['connection', 'workdshIdentity', 'tools'];
export interface TablesOptions { readonly dataFile?: string }

const output = { schema: { type: 'object' as const, additionalProperties: false,
  properties: { data_json: { type: 'string' as const, required: true as const } } },
  render: (_args: unknown, value: { data_json: string }) => [{ type: 'text' as const, text: value.data_json }] };

export async function apply(ctx: Context, options: TablesOptions = {}): Promise<void> {
  const dataFile = options.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'tables.json');
  const store = await TableStore.open(dataFile);
  ctx.provide('workdshTables', store);
  registerTablesConnection(ctx, store);
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_tables_list',
    description: 'List the current member\'s business tables and their typed fields. Read-only; returns table IDs used by workdsh_tables_rows.',
    parameters: {}, output,
    async execute(_args, exec) {
      const actor = await ctx.workdshIdentity.resolve(undefined, exec.signal);
      return { data_json: JSON.stringify(store.list(actor).map(table => ({ id: table.id, name: table.name, revision: table.revision, fields: table.fields }))) };
    },
  })));
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_tables_rows',
    description: 'Read rows of one business table owned by the current member. Read-only; values are keyed by field ID.',
    parameters: { table_id: { type: 'string', required: true, description: 'Table ID returned by workdsh_tables_list.' } }, output,
    async execute(args, exec) {
      const actor = await ctx.workdshIdentity.resolve(undefined, exec.signal);
      return { data_json: JSON.stringify(store.rows(actor, args.table_id)) };
    },
  })));
}
