import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-tools';
import { join } from 'node:path';
import { PageStore } from './store.js';
import { registerPagesConnection } from './management.js';

export const name = 'workdsh-plugin-pages';
export const inject = ['connection', 'workdshIdentity', 'workdshTables', 'tools'];
export interface PagesOptions { readonly dataFile?: string }

const output = { schema: { type: 'object' as const, additionalProperties: false,
  properties: { data_json: { type: 'string' as const, required: true as const } } },
  render: (_args: unknown, value: { data_json: string }) => [{ type: 'text' as const, text: value.data_json }] };

export async function apply(ctx: Context, options: PagesOptions = {}): Promise<void> {
  const dataFile = options.dataFile ?? join(process.env.DSH_HOME ?? process.cwd(), 'workdsh', 'pages.json');
  const store = await PageStore.open(dataFile);
  registerPagesConnection(ctx, store);
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_pages_list',
    description: 'List the current member\'s business pages with revision and published revision. Read-only.',
    parameters: {}, output,
    async execute(_args, exec) {
      const actor = await ctx.workdshIdentity.resolve(undefined, exec.signal);
      return { data_json: JSON.stringify(store.list(actor).map(page => ({ id: page.id, name: page.name, revision: page.revision, publishedRevision: page.publishedRevision, tableIds: page.tableIds }))) };
    },
  })));
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_pages_read',
    description: 'Read one business page and its published revisions, including table snapshots taken at publish time. Read-only.',
    parameters: { page_id: { type: 'string', required: true, description: 'Page ID returned by workdsh_pages_list.' } }, output,
    async execute(args, exec) {
      const actor = await ctx.workdshIdentity.resolve(undefined, exec.signal);
      return { data_json: JSON.stringify({ page: store.get(actor, args.page_id), revisions: store.revisions(actor, args.page_id) }) };
    },
  })));
}
