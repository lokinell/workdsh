import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface Actor { readonly organizationId: string, readonly principalId: string }
export type ReviewStatus = 'draft' | 'pending' | 'approved' | 'rejected'
export interface Page {
  readonly id: string
  readonly name: string
  readonly ownerOrganizationId: string
  readonly ownerPrincipalId: string
  readonly content: string
  readonly tableIds: readonly string[]
  readonly revision: number
  readonly publishedRevision: number | null
  readonly reviewRequired: boolean
  readonly reviewStatus: ReviewStatus
  readonly reviewRevision: number | null
  readonly approvedRevision: number | null
  readonly updatedAt: number
  readonly createdAt: number
}
export interface TableSnapshot { readonly tableId: string, readonly name: string, readonly rows: ReadonlyArray<Record<string, string | number | boolean | null>> }
export interface PageRevision {
  readonly id: string
  readonly pageId: string
  readonly revision: number
  readonly content: string
  readonly tableIds: readonly string[]
  readonly snapshots: readonly TableSnapshot[]
  readonly publishedAt: number
}
export interface PageReview {
  readonly id: string
  readonly pageId: string
  readonly revision: number
  readonly reviewerPrincipalId: string
  readonly decision: 'approved' | 'rejected'
  readonly comment: string
  readonly createdAt: number
}

/** Structural view of the tables plugin; pages never import its package. */
export interface TableSource {
  rows(actor: Actor, tableId: string): ReadonlyArray<{ values: Readonly<Record<string, string | number | boolean | null>> }>
  list(actor: Actor): ReadonlyArray<{ id: string, name: string }>
}

interface Stored { schemaVersion: 2, pages: Page[], revisions: PageRevision[], reviews: PageReview[] }

export class PageStore {
  private constructor(private readonly file: string, private state: Stored) {}

  static async open(file: string): Promise<PageStore> {
    let state: Stored;
    try {
      state = parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = { schemaVersion: 2, pages: [], revisions: [], reviews: [] };
    }
    return new PageStore(file, state);
  }

  list(actor: Actor): readonly Page[] {
    return this.state.pages.filter(page => owned(page, actor)).map(page => ({ ...page }));
  }

  get(actor: Actor, pageId: string): Page {
    return { ...this.require(actor, pageId) };
  }

  revisions(actor: Actor, pageId: string): readonly PageRevision[] {
    this.require(actor, pageId);
    return this.state.revisions.filter(revision => revision.pageId === pageId).sort((a, b) => b.revision - a.revision).map(revision => ({ ...revision }));
  }

  async create(actor: Actor, input: { name: string, content?: string, tableIds?: readonly string[] }): Promise<Page> {
    const now = Date.now();
    const page: Page = { id: randomUUID(), name: text(input?.name, 120, 'pages/invalid-name'),
      ownerOrganizationId: actor.organizationId, ownerPrincipalId: actor.principalId,
      content: content(input?.content), tableIds: tableIds(input?.tableIds),
      revision: 1, publishedRevision: null, reviewRequired: false, reviewStatus: 'draft',
      reviewRevision: null, approvedRevision: null, createdAt: now, updatedAt: now };
    this.state = { ...this.state, pages: [...this.state.pages, page] };
    await this.persist();
    return { ...page };
  }

  async update(actor: Actor, pageId: string, input: { name?: string, content?: string, tableIds?: readonly string[], reviewRequired?: boolean }, expectedRevision: number): Promise<Page> {
    const page = this.requireOwner(actor, pageId);
    if (page.revision !== expectedRevision) throw new Error('pages/revision-conflict');
    const next: Page = { ...page,
      ...(input?.name === undefined ? {} : { name: text(input.name, 120, 'pages/invalid-name') }),
      ...(input?.content === undefined ? {} : { content: content(input.content) }),
      ...(input?.tableIds === undefined ? {} : { tableIds: tableIds(input.tableIds) }),
      ...(input?.reviewRequired === undefined ? {} : { reviewRequired: input.reviewRequired }),
      revision: page.revision + 1, reviewStatus: 'draft', reviewRevision: null, approvedRevision: null,
      updatedAt: Date.now() };
    this.state = { ...this.state, pages: this.state.pages.map(row => row.id === page.id ? next : row) };
    await this.persist();
    return { ...next };
  }

  /** Publishes an immutable revision with a snapshot of every bound table. */
  async publish(actor: Actor, pageId: string, tableSource: TableSource | undefined, expectedRevision: number): Promise<PageRevision> {
    const page = this.requireOwner(actor, pageId);
    if (page.revision !== expectedRevision) throw new Error('pages/revision-conflict');
    if ((page.reviewRequired || page.reviewStatus === 'pending') && page.approvedRevision !== page.revision) throw new Error('pages/review-required');
    if (page.tableIds.length > 0 && !tableSource) throw new Error('pages/tables-unavailable');
    const tables = new Map((tableSource?.list(actor) ?? []).map(table => [table.id, table.name]));
    const snapshots: TableSnapshot[] = page.tableIds.map(tableId => {
      const name = tables.get(tableId);
      if (!name) throw new Error('pages/table-not-found');
      return { tableId, name, rows: tableSource!.rows(actor, tableId).map(row => ({ ...row.values })) };
    });
    const revision: PageRevision = { id: randomUUID(), pageId, revision: page.revision,
      content: page.content, tableIds: page.tableIds, snapshots, publishedAt: Date.now() };
    const next: Page = { ...page, publishedRevision: page.revision, updatedAt: revision.publishedAt };
    this.state = { ...this.state, pages: this.state.pages.map(row => row.id === page.id ? next : row),
      revisions: [...this.state.revisions.filter(row => !(row.pageId === pageId && row.revision === revision.revision)), revision] };
    await this.persist();
    return { ...revision };
  }

  /** Revoking only drops the published pointer; immutable revisions stay readable. */
  async revoke(actor: Actor, pageId: string, expectedRevision: number): Promise<Page> {
    const page = this.requireOwner(actor, pageId);
    if (page.revision !== expectedRevision) throw new Error('pages/revision-conflict');
    const next: Page = { ...page, publishedRevision: null, revision: page.revision + 1, updatedAt: Date.now() };
    this.state = { ...this.state, pages: this.state.pages.map(row => row.id === page.id ? next : row) };
    await this.persist();
    return { ...next };
  }

  reviews(actor: Actor, pageId: string): readonly PageReview[] {
    this.require(actor, pageId);
    return this.state.reviews.filter(review => review.pageId === pageId).sort((a, b) => b.createdAt - a.createdAt).map(review => ({ ...review }));
  }

  /** The submitter asks for review of the current revision; it does not bump the revision. */
  async requestReview(actor: Actor, pageId: string, expectedRevision: number): Promise<Page> {
    const page = this.requireOwner(actor, pageId);
    if (page.revision !== expectedRevision) throw new Error('pages/revision-conflict');
    const next: Page = { ...page, reviewStatus: 'pending', reviewRevision: page.revision, approvedRevision: null, updatedAt: Date.now() };
    this.state = { ...this.state, pages: this.state.pages.map(row => row.id === page.id ? next : row) };
    await this.persist();
    return { ...next };
  }

  /** Only another organization member may approve or reject; the decision is append-only. */
  async review(actor: Actor, pageId: string, decision: 'approved' | 'rejected', comment: string, expectedRevision: number): Promise<PageReview> {
    const page = this.require(actor, pageId);
    if (page.revision !== expectedRevision) throw new Error('pages/revision-conflict');
    if (page.ownerPrincipalId === actor.principalId) throw new Error('pages/self-review');
    if (page.reviewStatus !== 'pending' || page.reviewRevision !== page.revision) throw new Error('pages/review-not-pending');
    const review: PageReview = { id: randomUUID(), pageId, revision: page.revision, reviewerPrincipalId: actor.principalId,
      decision, comment: reviewComment(comment), createdAt: Date.now() };
    const next: Page = { ...page, reviewStatus: decision, approvedRevision: decision === 'approved' ? page.revision : null, updatedAt: review.createdAt };
    this.state = { ...this.state, pages: this.state.pages.map(row => row.id === page.id ? next : row), reviews: [...this.state.reviews, review] };
    await this.persist();
    return { ...review };
  }

  private require(actor: Actor, pageId: string): Page {
    const page = this.state.pages.find(row => row.id === pageId && owned(row, actor));
    if (!page) throw new Error('pages/not-found');
    return page;
  }

  private requireOwner(actor: Actor, pageId: string): Page {
    const page = this.require(actor, pageId);
    if (page.ownerPrincipalId !== actor.principalId) throw new Error('pages/not-owner');
    return page;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

const owned = (page: Page, actor: Actor) => page.ownerOrganizationId === actor.organizationId;
const MAX_CONTENT = 200_000;
function text(value: unknown, max: number, code: string): string { const next = typeof value === 'string' ? value.trim() : ''; if (!next || next.length > max) throw new Error(code); return next; }
function content(value: unknown): string { if (value === undefined) return ''; if (typeof value !== 'string' || value.length > MAX_CONTENT) throw new Error('pages/invalid-content'); return value; }
function reviewComment(value: unknown): string { if (value === undefined || value === null) return ''; if (typeof value !== 'string' || value.length > 2000) throw new Error('pages/invalid-comment'); return value.trim(); }
function tableIds(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20 || value.some(id => typeof id !== 'string' || !id)) throw new Error('pages/invalid-bindings');
  return [...new Set(value as string[])];
}
function parse(value: unknown): Stored {
  const stored = value as { schemaVersion?: unknown, pages?: unknown, revisions?: unknown, reviews?: unknown };
  if (!stored || (stored.schemaVersion !== 1 && stored.schemaVersion !== 2) || !Array.isArray(stored.pages) || !Array.isArray(stored.revisions)) throw new Error('Pages data file is invalid');
  const pages = (stored.pages as Page[]).map(page => ({ ...page, reviewRequired: page.reviewRequired ?? false,
    reviewStatus: page.reviewStatus ?? 'draft', reviewRevision: page.reviewRevision ?? null, approvedRevision: page.approvedRevision ?? null }));
  return { schemaVersion: 2, pages, revisions: stored.revisions as PageRevision[],
    reviews: Array.isArray(stored.reviews) ? stored.reviews as PageReview[] : [] };
}
