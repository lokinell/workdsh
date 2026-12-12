import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type FieldType = 'text' | 'number' | 'boolean' | 'date';
export type CellValue = string | number | boolean | null;

export interface Field { readonly id: string, readonly name: string, readonly type: FieldType }
export interface Table { readonly id: string, readonly name: string, readonly ownerOrganizationId: string, readonly ownerPrincipalId: string, readonly revision: number, readonly fields: readonly Field[], readonly createdAt: number }
export interface Row { readonly id: string, readonly tableId: string, readonly values: Readonly<Record<string, CellValue>>, readonly revision: number, readonly updatedAt: number }
export interface Actor { readonly organizationId: string, readonly principalId: string }
export interface Owner { readonly organizationId: string, readonly principalId: string }

interface Stored { schemaVersion: 1, tables: Table[], rows: Row[] }
const MAX_FIELDS = 50;
const MAX_TEXT = 10_000;

/** One-process table store: typed fields, per-row revisions, atomic file replacement. */
export class TableStore {
  private constructor(private readonly file: string, private state: Stored) {}

  static async open(file: string): Promise<TableStore> {
    let state: Stored;
    try {
      state = parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = { schemaVersion: 1, tables: [], rows: [] };
    }
    return new TableStore(file, state);
  }

  list(actor: Actor): readonly Table[] {
    return this.state.tables.filter(table => owned(table, actor)).map(table => ({ ...table }));
  }

  async createTable(actor: Actor, input: { name: string, fields: ReadonlyArray<{ name: string, type: FieldType }> }): Promise<Table> {
    const name = text(input?.name, 120, 'tables/invalid-name');
    const fields = validateFields(input?.fields);
    const table: Table = { id: randomUUID(), name, ownerOrganizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId, revision: 1, fields, createdAt: Date.now() };
    this.state = { ...this.state, tables: [...this.state.tables, table] };
    await this.persist();
    return { ...table };
  }

  async addField(actor: Actor, tableId: string, input: { name: string, type: FieldType }, expectedRevision: number): Promise<Table> {
    const table = this.require(actor, tableId);
    if (table.revision !== expectedRevision) throw new Error('tables/revision-conflict');
    if (table.fields.length >= MAX_FIELDS) throw new Error('tables/too-many-fields');
    const field: Field = { id: randomUUID(), name: text(input?.name, 60, 'tables/invalid-field'), type: type(input?.type) };
    if (table.fields.some(row => row.name === field.name)) throw new Error('tables/duplicate-field');
    const next: Table = { ...table, fields: [...table.fields, field], revision: table.revision + 1 };
    this.state = { ...this.state, tables: this.state.tables.map(row => row.id === table.id ? next : row) };
    await this.persist();
    return { ...next };
  }

  rows(actor: Actor, tableId: string): readonly Row[] {
    this.require(actor, tableId);
    return this.state.rows.filter(row => row.tableId === tableId).map(row => ({ ...row }));
  }

  async addRow(actor: Actor, tableId: string, values: Record<string, unknown>): Promise<Row> {
    const table = this.require(actor, tableId);
    const row: Row = { id: randomUUID(), tableId, values: validateValues(table, values), revision: 1, updatedAt: Date.now() };
    this.state = { ...this.state, rows: [...this.state.rows, row] };
    await this.persist();
    return { ...row };
  }

  async updateRow(actor: Actor, tableId: string, rowId: string, values: Record<string, unknown>, expectedRevision: number): Promise<Row> {
    const table = this.require(actor, tableId);
    const row = this.requireRow(tableId, rowId);
    if (row.revision !== expectedRevision) throw new Error('tables/revision-conflict');
    const next: Row = { ...row, values: validateValues(table, values), revision: row.revision + 1, updatedAt: Date.now() };
    this.state = { ...this.state, rows: this.state.rows.map(entry => entry.id === row.id ? next : entry) };
    await this.persist();
    return { ...next };
  }

  async deleteRow(actor: Actor, tableId: string, rowId: string, expectedRevision: number): Promise<void> {
    this.require(actor, tableId);
    const row = this.requireRow(tableId, rowId);
    if (row.revision !== expectedRevision) throw new Error('tables/revision-conflict');
    this.state = { ...this.state, rows: this.state.rows.filter(entry => entry.id !== row.id) };
    await this.persist();
  }

  private require(actor: Actor, tableId: string): Table {
    const table = this.state.tables.find(row => row.id === tableId && owned(row, actor));
    if (!table) throw new Error('tables/not-found');
    return table;
  }

  private requireRow(tableId: string, rowId: string): Row {
    const row = this.state.rows.find(entry => entry.id === rowId && entry.tableId === tableId);
    if (!row) throw new Error('tables/not-found');
    return row;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

function owned(table: Table, actor: Actor): boolean {
  return table.ownerOrganizationId === actor.organizationId && table.ownerPrincipalId === actor.principalId;
}

function validateFields(fields: ReadonlyArray<{ name: string, type: FieldType }> | undefined): readonly Field[] {
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > MAX_FIELDS) throw new Error('tables/invalid-fields');
  const seen = new Set<string>();
  return fields.map(field => {
    const name = text(field?.name, 60, 'tables/invalid-field');
    if (seen.has(name)) throw new Error('tables/duplicate-field');
    seen.add(name);
    return { id: randomUUID(), name, type: type(field?.type) };
  });
}

function validateValues(table: Table, values: Record<string, unknown> | undefined): Record<string, CellValue> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('tables/invalid-values');
  const known = new Map(table.fields.map(field => [field.id, field]));
  const result: Record<string, CellValue> = {};
  for (const [key, raw] of Object.entries(values)) {
    const field = known.get(key);
    if (!field) throw new Error('tables/unknown-field');
    result[key] = cell(field.type, raw);
  }
  return result;
}

function cell(valueType: FieldType, value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (valueType === 'text') return text(value, MAX_TEXT, 'tables/invalid-values');
  if (valueType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('tables/invalid-values');
    return value;
  }
  if (valueType === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('tables/invalid-values');
    return value;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new Error('tables/invalid-values');
  return value;
}

function text(value: unknown, max: number, code: string): string {
  const next = typeof value === 'string' ? value.trim() : '';
  if (!next || next.length > max) throw new Error(code);
  return next;
}

function type(value: unknown): FieldType {
  if (value !== 'text' && value !== 'number' && value !== 'boolean' && value !== 'date') throw new Error('tables/invalid-field-type');
  return value;
}

function parse(value: unknown): Stored {
  const stored = value as Stored;
  if (!stored || stored.schemaVersion !== 1 || !Array.isArray(stored.tables) || !Array.isArray(stored.rows)) throw new Error('Tables data file is invalid');
  return stored;
}
