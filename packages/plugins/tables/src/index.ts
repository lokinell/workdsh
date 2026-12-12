import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import { TableStore } from './store.js';
import { registerTablesConnection } from './management.js';

export const name = 'workdsh-plugin-tables';
export const inject = ['connection', 'workdshIdentity'];
export interface TablesOptions { readonly dataFile?: string }

export async function apply(ctx: Context, options: TablesOptions = {}): Promise<void> {
  const dataFile = options.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'tables.json');
  const store = await TableStore.open(dataFile);
  ctx.provide('workdshTables', store);
  registerTablesConnection(ctx, store);
}
