/**
 * Compatibility inspection over the DSH 0.2.2 public Session Controller.
 *
 * The former `sessionController.inspect()` returned the full header and event
 * log. DSH 0.2.2 exposes the same facts only through `list()` (header facts) and
 * message-aligned `events()` pages, so this helper folds those pages back into
 * one chronological read without resuming an Agent.
 */

export interface SessionInspectionMeta {
  readonly id: string;
  readonly cwd?: string;
  readonly origin?: 'subagent';
}

export interface SessionInspection<E = unknown> {
  readonly meta: SessionInspectionMeta;
  readonly events: readonly E[];
}

export interface SessionInspectionPort {
  list(request: { readonly cursor?: string }, signal: AbortSignal): Promise<{
    readonly items: readonly { readonly sessionId: unknown; readonly cwd?: string; readonly origin?: 'subagent' }[];
  }>;
  events(request: {
    readonly address: { readonly kind: 'session'; readonly sessionId: unknown };
    readonly maxMessages?: number;
    readonly beforeSeq?: number;
  }, signal: AbortSignal): Promise<{
    readonly records: readonly { readonly event: unknown }[];
    readonly hasMore: boolean;
  }>;
}

/** Read one Session's header facts and complete committed log, oldest first. */
export async function inspectSession<E = unknown>(
  port: SessionInspectionPort,
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionInspection<E>> {
  const lifetime = signal ?? AbortSignal.timeout(60_000);
  const listing = await port.list({}, lifetime);
  const row = listing.items.find(item => String(item.sessionId) === sessionId);
  if (!row) {
    const error = new Error('session/not-found') as Error & { code: string };
    error.code = 'session/not-found';
    throw error;
  }
  const pages: E[][] = [];
  let beforeSeq: number | undefined;
  for (;;) {
    lifetime.throwIfAborted();
    const page = await port.events({
      address: { kind: 'session', sessionId },
      maxMessages: 1000,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    }, lifetime);
    pages.push(page.records.map(record => record.event as E));
    if (!page.hasMore) break;
    const oldest = (page.records[0]?.event as { readonly seq?: number } | undefined)?.seq;
    if (oldest === undefined || oldest === 0) break;
    beforeSeq = oldest;
  }
  const events = pages.reverse().flat();
  return {
    meta: {
      id: String(row.sessionId),
      ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
      ...(row.origin === undefined ? {} : { origin: row.origin }),
    },
    events,
  };
}
