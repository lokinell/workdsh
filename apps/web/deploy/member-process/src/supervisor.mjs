import { spawn as spawnChild } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  accountEnvironment,
  assertDisjointAccountLayouts,
  createAccountLayout,
  readAccountMetadata,
  writeAccountMetadata,
} from './accounts.mjs';
import { fail } from './errors.mjs';

const STDERR_LIMIT = 8 * 1024;

export function allocateLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : undefined;
      server.close(() => (port ? resolve(port) : reject(new Error('No loopback port'))));
    });
  });
}

export async function probeHealth(baseUrl, { timeoutMs = 2_000 } = {}) {
  const response = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`Health check returned ${response.status}`);
  return response;
}

function isAlive(child) {
  return Boolean(child) && child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

/**
 * One official DSH process per account. Multiple logins for the same account
 * share the same process; different accounts never do. Every process runs with
 * its own private home/config/data/credential/file directories and a read-only
 * shared runtime.
 */
export class MemberProcessSupervisor {
  #runtime;
  #accountsRoot;
  #baseEnv;
  #spawn;
  #portAllocator;
  #healthProbe;
  #healthTimeoutMs;
  #heapMb;
  #idleMs;
  #readyTimeoutMs;
  #restartBaseDelayMs;
  #restartMaxDelayMs;
  #restartWindowMs;
  #maxRestartsInWindow;
  #nodeExecutable;
  #logger;
  #now;
  #requireSharedProfile;
  #retiredProfileRoots = new Set();
  #entries = new Map();
  #layouts = [];
  #closed = false;

  constructor({
    runtime,
    accountsRoot,
    baseEnv = process.env,
    spawn = spawnChild,
    portAllocator = allocateLoopbackPort,
    healthProbe = probeHealth,
    healthTimeoutMs = 2_000,
    heapMb = 2_048,
    idleMs = 10 * 60_000,
    readyTimeoutMs = 90_000,
    restartBaseDelayMs = 1_000,
    restartMaxDelayMs = 30_000,
    restartWindowMs = 60_000,
    maxRestartsInWindow = 5,
    nodeExecutable = process.execPath,
    requireSharedProfile = false,
    logger = () => {},
    now = () => Date.now(),
  }) {
    if (!runtime?.launcher || !runtime?.profile || !runtime?.version) fail('supervisor/runtime', 'A resolved runtime release is required');
    if (requireSharedProfile && !runtime.profileRoot) fail('runtime/profile', 'A shared read-only profile is required');
    this.#runtime = runtime;
    this.#requireSharedProfile = requireSharedProfile;
    this.#accountsRoot = accountsRoot;
    this.#baseEnv = baseEnv;
    this.#spawn = spawn;
    this.#portAllocator = portAllocator;
    this.#healthProbe = healthProbe;
    this.#healthTimeoutMs = healthTimeoutMs;
    this.#heapMb = Number(heapMb);
    if (!Number.isSafeInteger(this.#heapMb) || this.#heapMb < 256) fail('supervisor/heap', 'heapMb must be an integer of at least 256');
    this.#idleMs = idleMs;
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#restartBaseDelayMs = restartBaseDelayMs;
    this.#restartMaxDelayMs = restartMaxDelayMs;
    this.#restartWindowMs = restartWindowMs;
    this.#maxRestartsInWindow = maxRestartsInWindow;
    this.#nodeExecutable = nodeExecutable;
    this.#logger = logger;
    this.#now = now;
  }

  get runtime() {
    return this.#runtime;
  }

  /**
   * Obtains a lease on the account process, starting it on demand. Two logins
   * for one account receive two leases on one process.
   */
  async acquire(accountId) {
    if (this.#closed) fail('supervisor/closed', 'Supervisor is closed');
    const entry = this.#entry(accountId);
    entry.refs += 1;
    entry.lastUsedAt = this.#now();
    this.#clearIdle(entry);
    try {
      await this.#ensureReady(entry);
    } catch (error) {
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs === 0 && isAlive(entry.child)) this.#scheduleIdle(entry);
      throw error;
    }
    let released = false;
    return Object.freeze({
      accountId,
      key: entry.layout.key,
      baseUrl: `http://127.0.0.1:${entry.port}`,
      pid: entry.child?.pid,
      release: () => {
        if (released) return;
        released = true;
        this.#release(entry);
      },
    });
  }

  #entry(accountId) {
    const layout = createAccountLayout(this.#accountsRoot, accountId);
    const existing = this.#entries.get(layout.key);
    if (existing) {
      if (existing.layout.accountId !== accountId) fail('supervisor/collision', 'Account key collision');
      return existing;
    }
    const metadata = readAccountMetadata(layout);
    if (metadata && metadata.accountId !== accountId) fail('supervisor/collision', 'Account metadata does not match the requested account');
    if (!metadata) writeAccountMetadata(layout);
    assertDisjointAccountLayouts([...this.#layouts, layout]);
    this.#layouts.push(layout);
    const entry = {
      layout,
      refs: 0,
      state: 'stopped',
      port: undefined,
      child: undefined,
      starting: undefined,
      exitPromise: undefined,
      idleTimer: undefined,
      restartTimer: undefined,
      restarts: [],
      nextRestartAt: 0,
      failedAt: 0,
      error: undefined,
      stderr: '',
      lastUsedAt: this.#now(),
      stopping: false,
    };
    this.#entries.set(layout.key, entry);
    return entry;
  }

  async #ensureReady(entry) {
    if (entry.state === 'failed' && this.#now() - entry.failedAt >= this.#restartWindowMs) {
      entry.state = 'stopped';
      entry.restarts = [];
      entry.error = undefined;
    }
    if (entry.state === 'failed') fail('supervisor/unavailable', entry.error ?? 'Account process is unavailable');
    if (entry.state === 'ready' && isAlive(entry.child)) return;
    if (entry.starting) return entry.starting;
    entry.starting = this.#start(entry).finally(() => {
      entry.starting = undefined;
    });
    return entry.starting;
  }

  /**
   * The profile is read-only and shared; each account only receives a symlink
   * inside its own home. An existing real directory or a foreign target is
   * refused rather than overwritten.
   */
  #prepareProfile(entry) {
    const { profile, profileRoot } = this.#runtime;
    if (!profileRoot) return;
    const profiles = join(entry.layout.home, 'profiles');
    mkdirSync(profiles, { recursive: true, mode: 0o700 });
    chmodSync(profiles, 0o700);
    const link = join(profiles, profile);
    let stats;
    try {
      stats = lstatSync(link);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const desired = realpathSync(profileRoot);
    if (stats) {
      if (!stats.isSymbolicLink()) fail('account/profile', 'Account profile is not a link to the shared read-only profile');
      const current = realpathSync(link);
      if (current === desired) return;
      if (!this.#retiredProfileRoots.has(current)) fail('account/profile', 'Account profile points outside the shared runtime');
      const temporary = `${link}.${process.pid}.tmp`;
      rmSync(temporary, { force: true });
      symlinkSync(profileRoot, temporary, 'dir');
      renameSync(temporary, link);
    } else {
      symlinkSync(profileRoot, link, 'dir');
    }
    if (realpathSync(link) !== desired) fail('account/profile', 'Account profile does not resolve to the shared profile');
  }

  async #start(entry) {
    if (entry.nextRestartAt > this.#now()) await delay(entry.nextRestartAt - this.#now());
    if (this.#closed) fail('supervisor/closed', 'Supervisor is closed');
    entry.state = 'starting';
    entry.error = undefined;
    entry.stderr = '';
    try {
      this.#prepareProfile(entry);
    } catch (error) {
      entry.state = 'stopped';
      throw error;
    }
    const port = await this.#portAllocator();
    const args = [
      `--max-old-space-size=${this.#heapMb}`,
      this.#runtime.launcher,
      '--profile',
      this.#runtime.profile,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--no-open',
    ];
    const child = this.#spawn(this.#nodeExecutable, args, {
      cwd: entry.layout.files,
      env: accountEnvironment(entry.layout, this.#baseEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    entry.child = child;
    entry.port = port;
    entry.exitPromise = new Promise(resolve => child.once('exit', resolve));
    child.stderr?.on('data', chunk => {
      entry.stderr = `${entry.stderr}${chunk}`.slice(-STDERR_LIMIT);
    });
    child.stdout?.resume();
    child.once('exit', (code, signal) => this.#onExit(entry, child, code, signal));
    child.once('error', error => {
      entry.error = `spawn failed: ${error.code ?? error.name}`;
    });

    const deadline = this.#now() + this.#readyTimeoutMs;
    const baseUrl = `http://127.0.0.1:${port}`;
    while (this.#now() < deadline) {
      if (!isAlive(child)) {
        this.#noteRestart(entry);
        entry.state = 'stopped';
        fail('supervisor/not-ready', `Account process exited before becoming ready${entry.stderr ? ': process reported a startup failure' : ''}`);
      }
      try {
        await this.#healthProbe(baseUrl, { timeoutMs: this.#healthTimeoutMs });
        entry.state = 'ready';
        this.#logger({ event: 'ready', key: entry.layout.key, port });
        return;
      } catch {
        await delay(100);
      }
    }
    await this.#stopChild(entry);
    this.#noteRestart(entry);
    entry.state = 'stopped';
    fail('supervisor/not-ready', 'Account process did not become ready before the timeout');
  }

  #noteRestart(entry) {
    entry.restarts = entry.restarts.filter(stamp => this.#now() - stamp < this.#restartWindowMs);
    entry.restarts.push(this.#now());
  }

  #onExit(entry, child, code, signal) {
    if (entry.child !== child) return;
    entry.child = undefined;
    if (entry.stopping) {
      entry.state = 'stopped';
      return;
    }
    if (entry.state === 'starting') return;
    entry.error = `Account process exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})`;
    this.#logger({ event: 'exit', key: entry.layout.key, code, signal });
    if (entry.refs === 0) {
      entry.state = 'stopped';
      return;
    }
    entry.restarts = entry.restarts.filter(stamp => this.#now() - stamp < this.#restartWindowMs);
    entry.restarts.push(this.#now());
    if (entry.restarts.length > this.#maxRestartsInWindow) {
      entry.state = 'failed';
      entry.failedAt = this.#now();
      entry.error = 'Account process restarted too often';
      return;
    }
    entry.state = 'crashed';
    const wait = Math.min(this.#restartBaseDelayMs * 2 ** (entry.restarts.length - 1), this.#restartMaxDelayMs);
    entry.nextRestartAt = this.#now() + wait;
    this.#clearRestart(entry);
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = undefined;
      if (entry.refs > 0 && !this.#closed) this.#ensureReady(entry).catch(() => {});
    }, wait);
    entry.restartTimer.unref?.();
  }

  #release(entry) {
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastUsedAt = this.#now();
    if (entry.refs === 0 && isAlive(entry.child) && entry.state === 'ready') this.#scheduleIdle(entry);
  }

  #scheduleIdle(entry) {
    this.#clearIdle(entry);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      if (entry.refs === 0) void this.#stopEntry(entry);
    }, this.#idleMs);
    entry.idleTimer.unref?.();
  }

  #clearIdle(entry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  #clearRestart(entry) {
    if (entry.restartTimer) clearTimeout(entry.restartTimer);
    entry.restartTimer = undefined;
  }

  async #stopEntry(entry) {
    this.#clearIdle(entry);
    this.#clearRestart(entry);
    entry.stopping = true;
    entry.state = 'stopping';
    try {
      await this.#stopChild(entry);
    } finally {
      entry.stopping = false;
      entry.state = 'stopped';
      entry.port = undefined;
    }
  }

  async #stopChild(entry) {
    const child = entry.child;
    if (!child) return;
    if (isAlive(child)) {
      this.#signal(child, 'SIGTERM');
      const exited = await Promise.race([
        entry.exitPromise.then(() => true),
        delay(5_000).then(() => false),
      ]);
      if (!exited && isAlive(child)) {
        this.#signal(child, 'SIGKILL');
        await Promise.race([entry.exitPromise, delay(2_000)]);
      }
    }
    if (entry.child === child) entry.child = undefined;
  }

  #signal(child, signal) {
    if (!child?.pid) return;
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        /* already gone */
      }
    }
  }

  /** Stops every account process; used before switching releases and on shutdown. */
  async drain() {
    const entries = [...this.#entries.values()];
    await Promise.all(entries.map(entry => this.#stopEntry(entry)));
  }

  /** Switches the release used for all future starts; running processes must be drained first. */
  async setRuntime(runtime) {
    await this.drain();
    if (!runtime?.launcher || !runtime?.profile || !runtime?.version) fail('supervisor/runtime', 'A resolved runtime release is required');
    if (this.#requireSharedProfile && !runtime.profileRoot) fail('runtime/profile', 'A shared read-only profile is required');
    if (this.#runtime?.profileRoot) this.#retiredProfileRoots.add(realpathSync(this.#runtime.profileRoot));
    this.#runtime = runtime;
  }

  /** Account identifiers whose process is running now; used to re-verify them across an upgrade. */
  runningAccountIds() {
    return [...this.#entries.values()]
      .filter(entry => isAlive(entry.child) || entry.refs > 0)
      .map(entry => entry.layout.accountId);
  }

  status() {
    return [...this.#entries.values()].map(entry => ({
      key: entry.layout.key,
      state: entry.state,
      refs: entry.refs,
      port: entry.port,
      pid: entry.child?.pid,
      restarts: entry.restarts.length,
      error: entry.error,
    }));
  }

  async dispose() {
    this.#closed = true;
    await this.drain();
  }
}
