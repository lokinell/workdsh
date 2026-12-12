import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import { ApplicationStore } from './store.js';
import { registerApplicationsConnection } from './management.js';

export const name = 'workdsh-plugin-applications';
export const inject = ['connection', 'workdshIdentity', 'sessionController'];
export interface ApplicationsOptions { readonly dataFile?: string }

export async function apply(ctx: Context, options: ApplicationsOptions = {}): Promise<void> {
  const dataFile = options.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'applications.json');
  const store = await ApplicationStore.open(dataFile);
  registerApplicationsConnection(ctx, store);
}
