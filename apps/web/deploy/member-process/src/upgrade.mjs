import { spawn as spawnChild } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { accountEnvironment } from './accounts.mjs';
import { fail } from './errors.mjs';
import { assertReadOnlyRuntime, readCurrentRelease, resolveRelease, writeCurrentRelease } from './runtime.mjs';
import { allocateLoopbackPort, probeHealth } from './supervisor.mjs';

function canaryLayout() {
  const root = mkdtempSync(join(tmpdir(), 'workdsh-member-canary-'));
  const layout = { root };
  for (const name of ['home', 'agents', 'config', 'cache', 'data', 'tmp', 'credentials', 'files']) {
    layout[name] = join(root, name);
    mkdirSync(layout[name], { recursive: true, mode: 0o700 });
    chmodSync(layout[name], 0o700);
  }
  chmodSync(root, 0o700);
  layout.key = 'canary';
  return layout;
}

/**
 * Starts the candidate release once with an isolated home before any member is
 * moved. A release that cannot become healthy never reaches the pointer.
 */
export async function probeRelease(release, {
  spawn = spawnChild,
  nodeExecutable = process.execPath,
  baseEnv = process.env,
  timeoutMs = 30_000,
  heapMb = 2_048,
} = {}) {
  assertReadOnlyRuntime(release);
  const layout = canaryLayout();
  const port = await allocateLoopbackPort();
  const child = spawn(nodeExecutable, [
    `--max-old-space-size=${heapMb}`,
    release.launcher,
    '--profile',
    release.profile,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--no-open',
  ], {
    cwd: layout.files,
    env: accountEnvironment(layout, baseEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.stderr?.resume();
  child.stdout?.resume();
  child.once('error', () => {});
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        fail('upgrade/probe', 'Candidate release exited before its health check');
      }
      try {
        await probeHealth(baseUrl, { timeoutMs: 2_000 });
        return release;
      } catch {
        await delay(100);
      }
    }
    fail('upgrade/probe', 'Candidate release did not become healthy');
  } finally {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    await Promise.race([exited, delay(2_000)]);
    rmSync(layout.root, { recursive: true, force: true });
  }
}

async function moveAccounts(supervisor, running) {
  for (const accountId of running) {
    const lease = await supervisor.acquire(accountId);
    lease.release();
  }
}

/**
 * Upgrades to another installed revision of the same pinned DSH version:
 * probe, drain, switch, restart the accounts that were running, and only then
 * commit current.json. Any failure restores the previous revision and restarts
 * those accounts on it. A DSH version change ships a new image and lock file;
 * it is not an in-place revision switch.
 */
export async function upgradeRuntime({ runtimeRoot, stateRoot = runtimeRoot, lock, supervisor, revision, probe = probeRelease }) {
  const current = readCurrentRelease(stateRoot);
  if (!current?.revision) fail('upgrade/state', 'No active release is recorded');
  if (current.revision === revision) fail('upgrade/revision', 'Release revision is already active');
  const target = resolveRelease(runtimeRoot, lock, revision);
  assertReadOnlyRuntime(target);
  await probe(target);

  const running = supervisor.runningAccountIds();
  const previous = resolveRelease(runtimeRoot, lock, current.revision);
  await supervisor.setRuntime(target);
  try {
    await moveAccounts(supervisor, running);
  } catch (error) {
    await supervisor.setRuntime(previous);
    for (const accountId of running) {
      try {
        const lease = await supervisor.acquire(accountId);
        lease.release();
      } catch {
        /* reported through the next request */
      }
    }
    fail('upgrade/rollback', 'Upgrade failed while restarting member processes; previous release restored', { cause: error });
  }
  try {
    writeCurrentRelease(stateRoot, {
      revision: target.revision,
      version: target.version,
      previous: current.revision,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    await supervisor.setRuntime(previous);
    fail('upgrade/state', 'Cannot record the new release; previous release restored', { cause: error });
  }
  return { revision: target.revision, version: target.version, previous: current.revision, restarted: running.length };
}

/** Returns to the revision recorded before the last upgrade. */
export async function rollbackRuntime({ runtimeRoot, stateRoot = runtimeRoot, lock, supervisor, probe = probeRelease }) {
  const current = readCurrentRelease(stateRoot);
  if (!current?.previous) fail('rollback/state', 'No previous release is recorded');
  const target = resolveRelease(runtimeRoot, lock, current.previous);
  assertReadOnlyRuntime(target);
  await probe(target);
  const running = supervisor.runningAccountIds();
  await supervisor.setRuntime(target);
  await moveAccounts(supervisor, running);
  try {
    writeCurrentRelease(stateRoot, {
      revision: target.revision,
      version: target.version,
      previous: current.revision,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    const restore = resolveRelease(runtimeRoot, lock, current.revision);
    await supervisor.setRuntime(restore);
    for (const accountId of running) {
      try {
        const lease = await supervisor.acquire(accountId);
        lease.release();
      } catch {
        /* reported through the next request */
      }
    }
    fail('rollback/state', 'Cannot record the rollback; active release restored', { cause: error });
  }
  return { revision: target.revision, version: target.version, previous: current.revision, restarted: running.length };
}
