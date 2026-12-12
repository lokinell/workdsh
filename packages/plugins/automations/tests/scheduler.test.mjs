import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutomationScheduler } from '../dist/scheduler.js';

const MINUTE = 60_000;
const rule = { name: 'daily report', everyMinutes: 60, timeZone: 'Asia/Shanghai', cwd: '/tmp/workspace', prompt: '生成日报' };

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'automations-'));
  const calls = [];
  const sessions = {
    async create(request) { calls.push(['create', request]); return { sessionId: 'session-a' }; },
    async prompt(request) { calls.push(['prompt', request]); },
  };
  return { directory, file: join(directory, 'automations.json'), calls, sessions,
    close: () => rm(directory, { recursive: true, force: true }) };
}

test('a due occurrence runs once, persists its claim, and advances without replaying missed periods', async () => {
  const f = await fixture(); const start = Date.parse('2026-01-01T00:00:00Z');
  const scheduler = await AutomationScheduler.open({ file: f.file, sessions: f.sessions, tickMs: 0 });
  try {
    const created = await scheduler.createRule(rule, start);
    assert.equal(created.nextRunAt, start + 60 * MINUTE);
    assert.deepEqual(await scheduler.tick(start + 59 * MINUTE), []);
    const [run] = await scheduler.tick(start + 5 * 60 * MINUTE);
    assert.equal(run.status, 'running');
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1][1].content[0].text, '生成日报');
    assert.equal(f.calls[1][1].clientTimeZone, 'Asia/Shanghai');
    const stored = JSON.parse(await readFile(f.file, 'utf8'));
    assert.equal(stored.runs[0].status, 'succeeded');
    assert.equal(stored.rules[0].nextRunAt, start + 6 * 60 * MINUTE);
    assert.deepEqual(await scheduler.tick(start + 5 * 60 * MINUTE), []);
    assert.equal(f.calls.length, 2);
    assert.equal(scheduler.runs()[0].status, 'succeeded');
  } finally { await scheduler.close(); await f.close(); }
});

test('a restart marks an in-flight run interrupted and never repeats its occurrence', async () => {
  const f = await fixture(); const start = Date.parse('2026-01-01T00:00:00Z');
  const first = await AutomationScheduler.open({ file: f.file, sessions: f.sessions, tickMs: 0 });
  await first.createRule(rule, start);
  await first.tick(start + 60 * MINUTE);
  // Simulate a crash after the claim but before completion.
  await first.close();
  const crashed = JSON.parse(await readFile(f.file, 'utf8'));
  crashed.runs[0] = { ...crashed.runs[0], status: 'running' };
  delete crashed.runs[0].finishedAt;
  crashed.rules[0].nextRunAt = start + 60 * MINUTE;
  await writeFile(f.file, JSON.stringify(crashed));
  const before = f.calls.length;
  const second = await AutomationScheduler.open({ file: f.file, sessions: f.sessions, tickMs: 0 });
  try {
    assert.equal(second.runs()[0].status, 'interrupted');
    assert.deepEqual(await second.tick(start + 61 * MINUTE), []);
    assert.equal(f.calls.length, before);
    assert.equal(second.runs().length, 1);
  } finally { await second.close(); await f.close(); }
});

test('disabled rules do not run, failures are recorded, and stale revisions are validated', async () => {
  const f = await fixture(); const start = Date.parse('2026-01-01T00:00:00Z');
  f.sessions.prompt = async () => { throw new Error('upstream unavailable'); };
  const scheduler = await AutomationScheduler.open({ file: f.file, sessions: f.sessions, tickMs: 0 });
  try {
    const created = await scheduler.createRule(rule, start);
    await scheduler.setEnabled(created.id, false, start);
    assert.deepEqual(await scheduler.tick(start + 120 * MINUTE), []);
    await scheduler.setEnabled(created.id, true, start + 120 * MINUTE);
    const [run] = await scheduler.tick(start + 181 * MINUTE);
    assert.equal(run.status, 'running');
    assert.equal(scheduler.runs()[0].status, 'failed');
    assert.match(scheduler.runs()[0].error, /upstream unavailable/);
    await assert.rejects(scheduler.createRule({ ...rule, everyMinutes: 0 }, start), /interval/);
    await assert.rejects(scheduler.createRule({ ...rule, timeZone: 'Mars/Base' }, start), /time-zone/);
    await assert.rejects(scheduler.createRule({ ...rule, prompt: '  ' }, start), /prompt/);
  } finally { await scheduler.close(); await f.close(); }
});

test('cancelRun stops a running record without retracting an accepted prompt', async () => {
  const f = await fixture(); const start = Date.parse('2026-01-01T00:00:00Z');
  let release;
  f.sessions.prompt = () => new Promise(resolve => { release = resolve; });
  const scheduler = await AutomationScheduler.open({ file: f.file, sessions: f.sessions, tickMs: 0 });
  try {
    const created = await scheduler.createRule(rule, start);
    const pending = scheduler.tick(start + 60 * MINUTE);
    while (!release) await new Promise(resolve => setTimeout(resolve, 5));
    const run = scheduler.runs().find(row => row.ruleId === created.id);
    const cancelled = await scheduler.cancelRun(run.id, start + 61 * MINUTE);
    assert.equal(cancelled.status, 'cancelled');
    release();
    await pending;
    assert.equal(scheduler.runs().find(row => row.id === run.id).status, 'cancelled');
    assert.equal(await scheduler.cancelRun(run.id), undefined);
  } finally { await scheduler.close(); await f.close(); }
});
