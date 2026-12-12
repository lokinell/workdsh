import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface Actor { readonly organizationId: string, readonly principalId: string }
export interface Application {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly presetId: string | null
  readonly skillIds: readonly string[]
  readonly connectorIds: readonly string[]
  readonly prompt: string
  readonly ownerOrganizationId: string
  readonly ownerPrincipalId: string
  readonly revision: number
  readonly createdAt: number
  readonly updatedAt: number
}
export interface ApplicationInput {
  readonly name: string
  readonly description?: string
  readonly presetId?: string | null
  readonly skillIds?: readonly string[]
  readonly connectorIds?: readonly string[]
  readonly prompt?: string
}

interface Stored { schemaVersion: 1, applications: Application[] }
const MAX_REFERENCES = 50;
const MAX_PROMPT = 20_000;

/** References are stored as stable ids; uninstalling a referenced plugin keeps the composition. */
export class ApplicationStore {
  private constructor(private readonly file: string, private state: Stored) {}

  static async open(file: string): Promise<ApplicationStore> {
    let state: Stored;
    try {
      state = parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = { schemaVersion: 1, applications: [] };
    }
    return new ApplicationStore(file, state);
  }

  list(actor: Actor): readonly Application[] {
    return this.state.applications.filter(row => owned(row, actor)).map(row => ({ ...row }));
  }

  get(actor: Actor, id: string): Application {
    return { ...this.require(actor, id) };
  }

  async create(actor: Actor, input: ApplicationInput): Promise<Application> {
    const now = Date.now();
    const application: Application = {
      id: randomUUID(), name: text(input?.name, 120, 'applications/invalid-name'),
      description: description(input?.description), presetId: preset(input?.presetId),
      skillIds: references(input?.skillIds, 'skills'), connectorIds: references(input?.connectorIds, 'connectors'),
      prompt: prompt(input?.prompt), ownerOrganizationId: actor.organizationId, ownerPrincipalId: actor.principalId,
      revision: 1, createdAt: now, updatedAt: now,
    };
    this.state = { ...this.state, applications: [...this.state.applications, application] };
    await this.persist();
    return { ...application };
  }

  async update(actor: Actor, id: string, input: ApplicationInput, expectedRevision: number): Promise<Application> {
    const application = this.require(actor, id);
    if (application.revision !== expectedRevision) throw new Error('applications/revision-conflict');
    const next: Application = { ...application,
      name: text(input?.name ?? application.name, 120, 'applications/invalid-name'),
      description: input?.description === undefined ? application.description : description(input.description),
      presetId: input?.presetId === undefined ? application.presetId : preset(input.presetId),
      skillIds: input?.skillIds === undefined ? application.skillIds : references(input.skillIds, 'skills'),
      connectorIds: input?.connectorIds === undefined ? application.connectorIds : references(input.connectorIds, 'connectors'),
      prompt: input?.prompt === undefined ? application.prompt : prompt(input.prompt),
      revision: application.revision + 1, updatedAt: Date.now() };
    this.state = { ...this.state, applications: this.state.applications.map(row => row.id === id ? next : row) };
    await this.persist();
    return { ...next };
  }

  async duplicate(actor: Actor, id: string): Promise<Application> {
    const application = this.require(actor, id);
    return this.create(actor, { ...application, name: `${application.name} 副本` });
  }

  async remove(actor: Actor, id: string, expectedRevision: number): Promise<void> {
    const application = this.require(actor, id);
    if (application.revision !== expectedRevision) throw new Error('applications/revision-conflict');
    this.state = { ...this.state, applications: this.state.applications.filter(row => row.id !== id) };
    await this.persist();
  }

  private require(actor: Actor, id: string): Application {
    const application = this.state.applications.find(row => row.id === id && owned(row, actor));
    if (!application) throw new Error('applications/not-found');
    return application;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

const owned = (row: Application, actor: Actor) => row.ownerOrganizationId === actor.organizationId && row.ownerPrincipalId === actor.principalId;
function text(value: unknown, max: number, code: string): string { const next = typeof value === 'string' ? value.trim() : ''; if (!next || next.length > max) throw new Error(code); return next; }
function description(value: unknown): string { if (value === undefined) return ''; if (typeof value !== 'string' || value.length > 2000) throw new Error('applications/invalid-description'); return value.trim(); }
function prompt(value: unknown): string { if (value === undefined) return ''; if (typeof value !== 'string' || value.length > MAX_PROMPT) throw new Error('applications/invalid-prompt'); return value; }
function preset(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 160) throw new Error('applications/invalid-preset');
  return value;
}
function references(value: unknown, field: 'skills' | 'connectors'): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_REFERENCES
    || value.some(id => typeof id !== 'string' || !id.trim() || id.length > 160)) throw new Error(`applications/invalid-${field}`);
  return [...new Set((value as string[]).map(id => id.trim()))];
}
function parse(value: unknown): Stored {
  const stored = value as Stored;
  if (!stored || stored.schemaVersion !== 1 || !Array.isArray(stored.applications)) throw new Error('Applications data file is invalid');
  return stored;
}
