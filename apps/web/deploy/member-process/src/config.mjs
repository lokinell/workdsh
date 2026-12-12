import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fail } from './errors.mjs';

const DEFAULTS = Object.freeze({
  accountsRoot: '/var/lib/workdsh/members',
  stateRoot: '/var/lib/workdsh/state',
  runtimeRoot: '/opt/workdsh/runtime',
  host: '0.0.0.0',
  port: 8080,
  profile: undefined,
  idleMs: 10 * 60_000,
  heapMb: 2_048,
  readyTimeoutMs: 90_000,
  healthTimeoutMs: 2_000,
  restartBaseDelayMs: 1_000,
  restartMaxDelayMs: 30_000,
  restartWindowMs: 60_000,
  maxRestartsInWindow: 5,
});

function absolutePath(value, name) {
  if (typeof value !== 'string' || !value.trim() || !isAbsolute(value)) fail('config/path', `${name} must be an absolute path`);
  return resolve(value);
}

function positiveInteger(value, name, fallback) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) fail('config/number', `${name} must be a positive integer`);
  return parsed;
}

function readSecret(env) {
  const direct = env.MEMBER_PROCESS_TICKET_SECRET;
  const file = env.MEMBER_PROCESS_TICKET_SECRET_FILE;
  if (direct && file) fail('config/secret', 'Set only one of MEMBER_PROCESS_TICKET_SECRET or MEMBER_PROCESS_TICKET_SECRET_FILE');
  if (file) {
    let secret;
    try {
      secret = readFileSync(absolutePath(file, 'MEMBER_PROCESS_TICKET_SECRET_FILE'), 'utf8').trim();
    } catch (error) {
      fail('config/secret', 'Cannot read MEMBER_PROCESS_TICKET_SECRET_FILE', { cause: error });
    }
    return secret;
  }
  return direct;
}

/** Reads and validates the service environment. Secrets are never echoed back in errors. */
export function readServiceConfig(env = process.env) {
  const secret = readSecret(env);
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    fail('config/secret', 'A ticket secret of at least 32 bytes is required');
  }
  const host = env.MEMBER_PROCESS_HOST ?? DEFAULTS.host;
  if (typeof host !== 'string' || !host.trim()) fail('config/host', 'MEMBER_PROCESS_HOST must not be empty');
  const accountsRoot = absolutePath(env.MEMBER_PROCESS_ACCOUNTS_ROOT ?? DEFAULTS.accountsRoot, 'MEMBER_PROCESS_ACCOUNTS_ROOT');
  const socketSetting = env.MEMBER_PROCESS_CONTROL_SOCKET ?? join(accountsRoot, '.control.sock');
  let controlSocket;
  if (socketSetting !== 'off') {
    controlSocket = absolutePath(socketSetting, 'MEMBER_PROCESS_CONTROL_SOCKET');
    const socketRelative = relative(accountsRoot, controlSocket);
    if (socketRelative.startsWith('..') || socketRelative.startsWith(`${sep}`)) {
      fail('config/socket', 'The control socket must live inside the private accounts root');
    }
  }
  const heapMb = positiveInteger(env.MEMBER_PROCESS_HEAP_MB, 'MEMBER_PROCESS_HEAP_MB', DEFAULTS.heapMb);
  if (heapMb < 256) fail('config/number', 'MEMBER_PROCESS_HEAP_MB must be at least 256');
  return {
    accountsRoot,
    controlSocket,
    stateRoot: absolutePath(env.MEMBER_PROCESS_STATE_ROOT ?? DEFAULTS.stateRoot, 'MEMBER_PROCESS_STATE_ROOT'),
    runtimeRoot: absolutePath(env.MEMBER_PROCESS_RUNTIME_ROOT ?? DEFAULTS.runtimeRoot, 'MEMBER_PROCESS_RUNTIME_ROOT'),
    host,
    port: positiveInteger(env.MEMBER_PROCESS_PORT, 'MEMBER_PROCESS_PORT', DEFAULTS.port),
    profile: env.MEMBER_PROCESS_PROFILE ?? DEFAULTS.profile,
    secret,
    idleMs: positiveInteger(env.MEMBER_PROCESS_IDLE_MS, 'MEMBER_PROCESS_IDLE_MS', DEFAULTS.idleMs),
    heapMb,
    readyTimeoutMs: positiveInteger(env.MEMBER_PROCESS_READY_TIMEOUT_MS, 'MEMBER_PROCESS_READY_TIMEOUT_MS', DEFAULTS.readyTimeoutMs),
    healthTimeoutMs: positiveInteger(env.MEMBER_PROCESS_HEALTH_TIMEOUT_MS, 'MEMBER_PROCESS_HEALTH_TIMEOUT_MS', DEFAULTS.healthTimeoutMs),
    restartBaseDelayMs: positiveInteger(env.MEMBER_PROCESS_RESTART_BASE_MS, 'MEMBER_PROCESS_RESTART_BASE_MS', DEFAULTS.restartBaseDelayMs),
    restartMaxDelayMs: positiveInteger(env.MEMBER_PROCESS_RESTART_MAX_MS, 'MEMBER_PROCESS_RESTART_MAX_MS', DEFAULTS.restartMaxDelayMs),
    restartWindowMs: positiveInteger(env.MEMBER_PROCESS_RESTART_WINDOW_MS, 'MEMBER_PROCESS_RESTART_WINDOW_MS', DEFAULTS.restartWindowMs),
    maxRestartsInWindow: positiveInteger(env.MEMBER_PROCESS_MAX_RESTARTS, 'MEMBER_PROCESS_MAX_RESTARTS', DEFAULTS.maxRestartsInWindow),
  };
}
