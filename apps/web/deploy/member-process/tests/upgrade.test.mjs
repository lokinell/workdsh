import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCurrentRelease } from '../src/runtime.mjs';
import { MemberProcessSupervisor } from '../src/supervisor.mjs';
import { rollbackRuntime, upgradeRuntime } from '../src/upgrade.mjs';
import { makeRuntime, removeTree } from './helpers/runtime.mjs';

function setup(t, options) {
  const runtime = makeRuntime(options);
  const accountsRoot = mkdtempSync(join(tmpdir(), 'member-accounts-'));
  const supervisor = new MemberProcessSupervisor({
    runtime: runtime.release(),
    accountsRoot,
    idleMs: 10_000,
    readyTimeoutMs: 5_000,
    healthTimeoutMs: 1_000,
    logger: () => {},
  });
  t.after(async () => {
    await supervisor.dispose();
    runtime.cleanup();
    removeTree(accountsRoot);
  });
  return { runtime, supervisor };
}

test('upgrade moves running accounts to the new revision and rollback returns them', async t => {
  const { runtime, supervisor } = setup(t, { revisions: ['r1', 'r2'], profile: true });
  const lease = await supervisor.acquire('member-a');
  assert.equal(await (await fetch(`${lease.baseUrl}/revision`)).text(), 'r1');
  lease.release();

  const upgraded = await upgradeRuntime({ runtimeRoot: runtime.runtimeRoot, lock: runtime.lock, supervisor, revision: 'r2' });
  assert.equal(upgraded.revision, 'r2');
  assert.equal(upgraded.restarted, 1);
  assert.equal(readCurrentRelease(runtime.runtimeRoot).revision, 'r2');
  const afterUpgrade = await supervisor.acquire('member-a');
  try {
    assert.equal(await (await fetch(`${afterUpgrade.baseUrl}/revision`)).text(), 'r2');
  } finally {
    afterUpgrade.release();
  }

  const rolledBack = await rollbackRuntime({ runtimeRoot: runtime.runtimeRoot, lock: runtime.lock, supervisor });
  assert.equal(rolledBack.revision, 'r1');
  assert.equal(readCurrentRelease(runtime.runtimeRoot).revision, 'r1');
  const afterRollback = await supervisor.acquire('member-a');
  try {
    assert.equal(await (await fetch(`${afterRollback.baseUrl}/revision`)).text(), 'r1');
  } finally {
    afterRollback.release();
  }
});

test('a candidate revision that fails its health check never becomes active', async t => {
  const { runtime, supervisor } = setup(t, { revisions: ['r1', 'broken'], broken: ['broken'] });
  const lease = await supervisor.acquire('member-a');
  lease.release();
  const before = readCurrentRelease(runtime.runtimeRoot);
  await assert.rejects(
    upgradeRuntime({ runtimeRoot: runtime.runtimeRoot, lock: runtime.lock, supervisor, revision: 'broken' }),
    error => error.code === 'upgrade/probe',
  );
  assert.deepEqual(readCurrentRelease(runtime.runtimeRoot), before);
  const stillServing = await supervisor.acquire('member-a');
  try {
    assert.equal(await (await fetch(`${stillServing.baseUrl}/revision`)).text(), 'r1');
  } finally {
    stillServing.release();
  }
});

test('a runtime that is writable by the service account is refused', async t => {
  const { runtime, supervisor } = setup(t, { revisions: ['r1', 'r2'] });
  const release = runtime.release('r2');
  const { chmodSync } = await import('node:fs');
  chmodSync(release.root, 0o755);
  await assert.rejects(
    upgradeRuntime({ runtimeRoot: runtime.runtimeRoot, lock: runtime.lock, supervisor, revision: 'r2' }),
    error => error.code === 'runtime/writable',
  );
});
