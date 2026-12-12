import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountKey, createAccountLayout } from '../src/accounts.mjs';
import { MemberProcessSupervisor } from '../src/supervisor.mjs';
import { makeRuntime, removeTree } from './helpers/runtime.mjs';
import { waitFor } from './helpers/wait.mjs';

function setup(t, { revisions = ['r1'], broken = [], overrides = {}, profile = false } = {}) {
  const runtime = makeRuntime({ revisions, broken, profile });
  const accountsRoot = mkdtempSync(join(tmpdir(), 'member-accounts-'));
  const supervisor = new MemberProcessSupervisor({
    runtime: runtime.release(),
    accountsRoot,
    baseEnv: { PATH: process.env.PATH, MEMBER_PROCESS_TICKET_SECRET: 'service-secret-value' },
    idleMs: 150,
    readyTimeoutMs: 5_000,
    healthTimeoutMs: 1_000,
    restartBaseDelayMs: 50,
    restartMaxDelayMs: 100,
    restartWindowMs: 5_000,
    maxRestartsInWindow: 4,
    logger: () => {},
    ...overrides,
  });
  t.after(async () => {
    await supervisor.dispose();
    runtime.cleanup();
    removeTree(accountsRoot);
  });
  return { supervisor, runtime, accountsRoot };
}

function entryFor(supervisor, accountId) {
  const key = accountKey(accountId);
  return supervisor.status().find(entry => entry.key === key);
}

test('one account reuses one process for multiple logins; another account gets its own', async t => {
  const { supervisor, accountsRoot } = setup(t);
  const first = await supervisor.acquire('member-a');
  const second = await supervisor.acquire('member-a');
  const other = await supervisor.acquire('member-b');
  try {
    assert.equal(first.pid, second.pid);
    assert.equal(first.baseUrl, second.baseUrl);
    assert.notEqual(first.pid, other.pid);
    assert.notEqual(first.baseUrl, other.baseUrl);

    const environment = await (await fetch(`${first.baseUrl}/env?names=HOME,DSH_HOME,DSH_AGENTS_HOME,MEMBER_PROCESS_TICKET_SECRET`)).json();
    assert.equal(environment.HOME, join(accountsRoot, accountKey('member-a'), 'home'));
    assert.equal(environment.DSH_HOME, join(accountsRoot, accountKey('member-a'), 'home'));
    assert.equal(environment.DSH_AGENTS_HOME, join(accountsRoot, accountKey('member-a'), 'agents'));
    assert.equal(environment.MEMBER_PROCESS_TICKET_SECRET, null);
  } finally {
    first.release();
    second.release();
    other.release();
  }
});

test('files written by one account are invisible to another', async t => {
  const { supervisor } = setup(t);
  const a = await supervisor.acquire('member-a');
  const b = await supervisor.acquire('member-b');
  try {
    const write = await fetch(`${a.baseUrl}/write?name=secret.txt&body=only-a`);
    assert.equal(write.status, 200);
    const readB = await fetch(`${b.baseUrl}/read?name=secret.txt`);
    assert.equal(readB.status, 404);
    const listB = await (await fetch(`${b.baseUrl}/list`)).json();
    assert.deepEqual(listB.files, []);
    const readA = await fetch(`${a.baseUrl}/read?name=secret.txt`);
    assert.equal(await readA.text(), 'only-a');
  } finally {
    a.release();
    b.release();
  }
});

test('the account process stops after the last login goes idle', async t => {
  const { supervisor } = setup(t);
  const first = await supervisor.acquire('member-idle');
  const second = await supervisor.acquire('member-idle');
  first.release();
  second.release();
  await waitFor(() => entryFor(supervisor, 'member-idle')?.state === 'stopped', { label: 'idle stop' });
  const status = entryFor(supervisor, 'member-idle');
  assert.equal(status.port, undefined);
});

test('a crashed account process restarts with its persisted state', async t => {
  const { supervisor } = setup(t);
  const lease = await supervisor.acquire('member-crash');
  const firstPid = lease.pid;
  try {
    assert.equal((await fetch(`${lease.baseUrl}/write?name=state.json&body=persisted`)).status, 200);
    await fetch(`${lease.baseUrl}/crash`);
    await waitFor(() => {
      const entry = entryFor(supervisor, 'member-crash');
      return entry?.state === 'ready' && entry.pid !== firstPid;
    }, { label: 'restart after crash' });
    const restarted = await supervisor.acquire('member-crash');
    try {
      const response = await fetch(`${restarted.baseUrl}/read?name=state.json`);
      assert.equal(await response.text(), 'persisted');
    } finally {
      restarted.release();
    }
  } finally {
    lease.release();
  }
});

test('each account links the shared profile read-only inside its own home', async t => {
  const { supervisor, runtime, accountsRoot } = setup(t, { profile: true });
  const lease = await supervisor.acquire('member-profile');
  try {
    const link = join(accountsRoot, accountKey('member-profile'), 'home/profiles/preview');
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(realpathSync(link), realpathSync(runtime.release().profileRoot));
  } finally {
    lease.release();
  }
});

test('a real profile directory in the account home is refused instead of overwritten', async t => {
  const { supervisor, accountsRoot } = setup(t, { profile: true });
  const layout = createAccountLayout(accountsRoot, 'member-conflict');
  mkdirSync(join(layout.home, 'profiles/preview'), { recursive: true });
  await assert.rejects(supervisor.acquire('member-conflict'), error => error.code === 'account/profile');
});

test('a release that never becomes ready fails with a bounded error', async t => {
  const { supervisor } = setup(t, { revisions: ['broken'], broken: ['broken'], overrides: { readyTimeoutMs: 800, maxRestartsInWindow: 1 } });
  await assert.rejects(supervisor.acquire('member-x'), error => error.code === 'supervisor/not-ready');
  assert.equal(entryFor(supervisor, 'member-x')?.state, 'stopped');
});
