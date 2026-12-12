import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import { PageStore } from './store.js';
import { registerPagesConnection } from './management.js';

export const name = 'workdsh-plugin-pages';
export const inject = ['connection', 'workdshIdentity', 'workdshTables'];
export interface PagesOptions { readonly dataFile?: string }

export async function apply(ctx: Context, options: PagesOptions = {}): Promise<void> {
  const dataFile = options.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'pages.json');
  const store = await PageStore.open(dataFile);
  registerPagesConnection(ctx, store);
}
