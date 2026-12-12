import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

export type RunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface AutomationRule {
  readonly id: string
  readonly name: string
  readonly everyMinutes: number
  readonly timeZone: string
  readonly prompt: string
  readonly cwd: string
  readonly enabled: boolean
  readonly nextRunAt: number
  readonly createdAt: number
  readonly revision: number
}

export interface AutomationRun {
  readonly id: string
  readonly ruleId: string
  readonly scheduledFor: number
  readonly status: RunStatus
  readonly startedAt: number
  readonly finishedAt?: number
  readonly sessionId?: string
  readonly error?: string
}

export interface RuleInput {
  readonly name: string
  readonly everyMinutes: number
  readonly timeZone: string
  readonly prompt: string
  readonly cwd: string
  readonly enabled?: boolean
}

export interface AutomationsSessions {
  create(request: { cwd: string, reusable: (sessionId: string) => boolean }): Promise<{ sessionId: string } | string>
  prompt(request: { requestId: string, sessionId: string, mode: 'queue', content: ReadonlyArray<{ type: 'text', text: string }>, clientTimeZone?: string }): Promise<unknown>
}

interface Stored {
  version: 1
  rules: AutomationRule[]
  runs: AutomationRun[]
}

const MAX_RUNS = 200;
const MAX_PROMPT = 20_000;

/**
 * File-backed scheduler. A due occurrence is persisted as a run before any Session is
 * created, so a crash costs one interrupted run and can never re-execute that occurrence.
 */
export class AutomationScheduler {
  private tickChain: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private closed = false;
  private constructor(private readonly file: string, private state: Stored,
    private readonly sessions: AutomationsSessions, private readonly tickMs: number) {}

  static async open(options: { file: string, sessions: AutomationsSessions, tickMs?: number }): Promise<AutomationScheduler> {
    if (!isAbsolute(options.file)) throw new Error('Automations dataFile must be absolute');
    let state: Stored
    try {
      state = parseState(JSON.parse(await readFile(options.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = { version: 1, rules: [], runs: [] };
    }
    // A process that died while a run was in flight consumed its occurrence.
    state.runs = state.runs.map(run => run.status === 'running'
      ? { ...run, status: 'interrupted', finishedAt: Date.now() } : run);
    const scheduler = new AutomationScheduler(options.file, state, options.sessions, options.tickMs ?? 30_000);
    await scheduler.persist();
    if (scheduler.tickMs > 0) {
      scheduler.timer = setInterval(() => { void scheduler.tick() }, scheduler.tickMs);
      scheduler.timer.unref?.();
    }
    return scheduler;
  }

  list(): readonly AutomationRule[] { return this.state.rules.map(rule => ({ ...rule })); }
  runs(ruleId?: string): readonly AutomationRun[] {
    return this.state.runs.filter(run => ruleId === undefined || run.ruleId === ruleId).map(run => ({ ...run }));
  }

  async createRule(input: RuleInput, now = Date.now()): Promise<AutomationRule> {
    const rule = validate(input, now, randomUUID());
    this.state = { ...this.state, rules: [...this.state.rules, rule] };
    await this.persist();
    return { ...rule };
  }

  async setEnabled(id: string, enabled: boolean, now = Date.now()): Promise<AutomationRule> {
    const rule = this.state.rules.find(row => row.id === id);
    if (!rule) throw new Error('automations/not-found');
    const next: AutomationRule = { ...rule, enabled, revision: rule.revision + 1, nextRunAt: enabled ? now + rule.everyMinutes * 60_000 : rule.nextRunAt };
    this.state = { ...this.state, rules: this.state.rules.map(row => row.id === id ? next : row) };
    await this.persist();
    return { ...next };
  }

  /** Cancels a run that has not finished. An already-accepted official prompt is not retracted. */
  async cancelRun(id: string, now = Date.now()): Promise<AutomationRun | undefined> {
    const run = this.state.runs.find(row => row.id === id && row.status === 'running');
    if (!run) return undefined;
    return this.finish({ ...run, status: 'cancelled', finishedAt: now });
  }

  /** One scheduling pass; tests call this with an explicit clock. */
  tick(now = Date.now()): Promise<readonly AutomationRun[]> {
    const next = this.tickChain.then(() => this.pass(now));
    this.tickChain = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    await this.tickChain.catch(() => undefined);
  }

  private async pass(now: number): Promise<readonly AutomationRun[]> {
    if (this.closed) return [];
    const started: AutomationRun[] = [];
    for (const rule of [...this.state.rules]) {
      if (!rule.enabled || rule.nextRunAt > now) continue;
      const scheduledFor = rule.nextRunAt;
      // Skip every missed period instead of replaying them in a burst.
      const everyMs = rule.everyMinutes * 60_000;
      const nextRunAt = scheduledFor + (Math.floor((now - scheduledFor) / everyMs) + 1) * everyMs;
      const advanced: AutomationRule = { ...rule, nextRunAt, revision: rule.revision + 1 };
      this.state = { ...this.state, rules: this.state.rules.map(row => row.id === rule.id ? advanced : row) };
      const existing = this.state.runs.find(run => run.ruleId === rule.id && run.scheduledFor === scheduledFor);
      if (!existing) {
        const run: AutomationRun = { id: randomUUID(), ruleId: rule.id, scheduledFor, status: 'running', startedAt: now };
        this.state = { ...this.state, runs: trimRuns([...this.state.runs, run]) };
        started.push(run);
      }
      // Persist the claim before any external call: a crash leaves one interrupted run.
      await this.persist();
    }
    for (const run of started) {
      const rule = this.state.rules.find(row => row.id === run.ruleId);
      if (!rule) continue;
      try {
        const created = await this.sessions.create({ cwd: rule.cwd, reusable: () => false });
        const sessionId = typeof created === 'string' ? created : String(created.sessionId);
        if (!sessionId || sessionId === 'undefined') throw new Error('session controller returned no Session identity');
        await this.sessions.prompt({
          requestId: `automation-${run.id}`,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: rule.prompt }],
          clientTimeZone: rule.timeZone,
        });
        await this.finish({ ...run, status: 'succeeded', finishedAt: Date.now(), sessionId });
      } catch (error) {
        await this.finish({ ...run, status: 'failed', finishedAt: Date.now(), error: message(error) });
      }
    }
    return started;
  }

  private async finish(run: AutomationRun): Promise<AutomationRun> {
    const existing = this.state.runs.find(row => row.id === run.id);
    // A cancelled record is final even when the accepted prompt later returns.
    if (existing?.status === 'cancelled' && run.status !== 'cancelled') return { ...existing };
    this.state = { ...this.state, runs: this.state.runs.map(row => row.id === run.id ? run : row) };
    await this.persist();
    return { ...run };
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

function validate(input: RuleInput, now: number, id: string): AutomationRule {
  const name = input?.name?.trim() ?? '';
  const prompt = input?.prompt?.trim() ?? '';
  if (!name || name.length > 120) throw new Error('automations/invalid-name');
  if (!prompt || prompt.length > MAX_PROMPT) throw new Error('automations/invalid-prompt');
  if (!Number.isInteger(input.everyMinutes) || input.everyMinutes < 1 || input.everyMinutes > 525_600) throw new Error('automations/invalid-interval');
  if (!validTimeZone(input.timeZone)) throw new Error('automations/invalid-time-zone');
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') && input.cwd.length <= 4096 ? input.cwd : '';
  if (!cwd) throw new Error('automations/invalid-cwd');
  return Object.freeze({
    id, name, prompt,
    everyMinutes: input.everyMinutes,
    timeZone: input.timeZone,
    cwd,
    enabled: input.enabled ?? true,
    nextRunAt: now + input.everyMinutes * 60_000,
    createdAt: now,
    revision: 1,
  });
}

function validTimeZone(value: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return typeof value === 'string' && value.length > 0 && value.length <= 64; }
  catch { return false; }
}

function parseState(value: unknown): Stored {
  if (!value || typeof value !== 'object' || (value as Stored).version !== 1
    || !Array.isArray((value as Stored).rules) || !Array.isArray((value as Stored).runs)) {
    throw new Error('Automations data file is invalid');
  }
  return value as Stored;
}

function trimRuns(runs: AutomationRun[]): AutomationRun[] {
  return runs.slice(-MAX_RUNS);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : 'automation run failed';
}
