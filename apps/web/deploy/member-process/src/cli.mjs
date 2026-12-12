#!/usr/bin/env node
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readServiceConfig } from './config.mjs';
import { createControlServer, sendControl } from './control.mjs';
import { MemberProcessError } from './errors.mjs';
import { createMemberGateway } from './gateway.mjs';
import { assertReadOnlyRuntime, readCurrentRelease, readRuntimeLock, resolveRelease } from './runtime.mjs';
import { MemberProcessSupervisor } from './supervisor.mjs';
import { TicketAuthority } from './tickets.mjs';
import { rollbackRuntime, upgradeRuntime } from './upgrade.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const deploymentRoot = resolve(here, '..');

function log(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

function failAndExit(error) {
  const code = error instanceof MemberProcessError ? error.code : (error.code ?? 'error');
  process.stderr.write(`${JSON.stringify({ error: code, message: error.message })}\n`);
  process.exitCode = 1;
}

function currentlyRunning(stateRoot, runtimeRoot, lock) {
  const current = readCurrentRelease(stateRoot);
  if (!current?.revision) throw new MemberProcessError('runtime/state', 'No active release is recorded');
  return assertReadOnlyRuntime(resolveRelease(runtimeRoot, lock, current.revision));
}

async function serve(config) {
  const lock = readRuntimeLock(deploymentRoot);
  const runtime = currentlyRunning(config.stateRoot, config.runtimeRoot, lock);
  const tickets = new TicketAuthority(config.secret);
  const supervisor = new MemberProcessSupervisor({
    runtime,
    accountsRoot: config.accountsRoot,
    idleMs: config.idleMs,
    heapMb: config.heapMb,
    requireSharedProfile: true,
    readyTimeoutMs: config.readyTimeoutMs,
    healthTimeoutMs: config.healthTimeoutMs,
    restartBaseDelayMs: config.restartBaseDelayMs,
    restartMaxDelayMs: config.restartMaxDelayMs,
    restartWindowMs: config.restartWindowMs,
    maxRestartsInWindow: config.maxRestartsInWindow,
    logger: log,
  });
  mkdirSync(config.accountsRoot, { recursive: true, mode: 0o700 });
  chmodSync(config.accountsRoot, 0o700);
  const gateway = createMemberGateway({ supervisor, tickets, logger: log });
  const address = await gateway.listen(config.port, config.host);
  const socketPath = config.controlSocket;
  let control;
  if (socketPath) {
    let busy = false;
    control = createControlServer({
      socketPath,
      logger: log,
      handler: async request => {
        if (request.command === 'status') {
          return { revision: supervisor.runtime.revision, version: supervisor.runtime.version, accounts: supervisor.status() };
        }
        if (request.command !== 'upgrade' && request.command !== 'rollback') {
          return { error: 'control/unknown' };
        }
        if (busy) return { error: 'control/busy' };
        busy = true;
        try {
          if (request.command === 'upgrade') {
            if (typeof request.revision !== 'string') return { error: 'control/revision' };
            return await upgradeRuntime({ runtimeRoot: config.runtimeRoot, stateRoot: config.stateRoot, lock, supervisor, revision: request.revision });
          }
          return await rollbackRuntime({ runtimeRoot: config.runtimeRoot, stateRoot: config.stateRoot, lock, supervisor });
        } finally {
          busy = false;
        }
      },
    });
    await control.listen();
  }
  log({ event: 'listening', host: config.host, port: address.port, revision: supervisor.runtime.revision, version: supervisor.runtime.version, control: socketPath ?? null });

  let closing = false;
  const shutdown = async signal => {
    if (closing) return;
    closing = true;
    log({ event: 'stopping', signal });
    await Promise.allSettled([gateway.close(), control?.close(), supervisor.dispose()]);
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown(signal));
}

async function health(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  log({ url, status: response.status, body: await response.json().catch(() => null) });
  if (!response.ok) process.exitCode = 1;
}

async function controlCommand(config, payload) {
  if (!config.controlSocket) throw new MemberProcessError('control/disabled', 'The operator control socket is disabled');
  const reply = await sendControl(config.controlSocket, payload);
  log(reply);
}

async function main() {
  const [command = 'serve', ...rest] = process.argv.slice(2);
  const options = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      revision: { type: 'string' },
      url: { type: 'string', default: 'http://127.0.0.1:8080/healthz' },
      account: { type: 'string' },
      login: { type: 'string' },
      ttl: { type: 'string', default: '3600' },
    },
  }).values;

  if (command === 'health') return health(options.url);

  const config = readServiceConfig();
  if (command === 'serve') return serve(config);
  if (command === 'status') return controlCommand(config, { command: 'status' });
  if (command === 'upgrade') {
    if (!options.revision) throw new MemberProcessError('cli/revision', '--revision is required');
    return controlCommand(config, { command: 'upgrade', revision: options.revision });
  }
  if (command === 'rollback') return controlCommand(config, { command: 'rollback' });
  if (command === 'ticket') {
    if (!options.account) throw new MemberProcessError('cli/account', '--account is required');
    if (!options.login) throw new MemberProcessError('cli/login', '--login is required');
    const ttl = Number(options.ttl);
    if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new MemberProcessError('cli/ttl', '--ttl must be a positive integer');
    const token = new TicketAuthority(config.secret).mint({ accountId: options.account, loginId: options.login, ttlMs: ttl * 1_000 });
    process.stdout.write(`${token}\n`);
    return undefined;
  }
  throw new MemberProcessError('cli/unknown', `Unknown command: ${command}`);
}

main().catch(failAndExit);
