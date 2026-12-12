import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import type {} from '@deepseek-ai/dsh-client-connection';
import { join } from 'node:path';
import { AutomationScheduler, type AutomationsSessions } from './scheduler.js';
import { registerAutomationsConnection } from './management.js';

export const name = 'workdsh-plugin-automations';
export const inject = ['sessionController', 'connection', 'workdshIdentity'];
export interface AutomationsOptions {
  /** Absolute path to the durable rules/runs file. */
  readonly dataFile?: string
  /** How often to look for due rules; 0 disables the timer (tests drive tick directly). */
  readonly tickMs?: number
}

/**
 * The Host owns scheduling and execution: rules survive restarts, occurrences are
 * claimed before a Session is created, and an interrupted run is never retried.
 */
export async function apply(ctx: Context, options: AutomationsOptions): Promise<void> {
  const sessions = ctx.sessionController as unknown as AutomationsSessions;
  if (!sessions || typeof sessions.create !== 'function' || typeof sessions.prompt !== 'function') {
    throw new Error('Automations require the official session controller');
  }
  const dataFile = options?.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'automations.json');
  const scheduler = await AutomationScheduler.open({ file: dataFile, sessions, tickMs: options?.tickMs ?? 30_000 });
  ctx.effect(() => () => scheduler.close(), 'workdsh.automations.scheduler');
  registerAutomationsConnection(ctx, scheduler);
}
