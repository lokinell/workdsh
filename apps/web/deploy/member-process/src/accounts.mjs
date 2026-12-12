import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fail } from './errors.mjs';

/** Private writable directories, one set per account. Nothing here is shared between accounts. */
export const ACCOUNT_DIRECTORIES = Object.freeze([
  'home',
  'agents',
  'config',
  'cache',
  'data',
  'tmp',
  'credentials',
  'files',
]);

const ACCOUNT_ID_PATTERN = /^[^\u0000-\u001f\u007f]{1,200}$/u;

/** Directory names never contain the raw member identifier; the key is a digest. */
export function accountKey(accountId) {
  assertAccountId(accountId);
  return createHash('sha256').update(accountId, 'utf8').digest('hex').slice(0, 32);
}

export function assertAccountId(accountId) {
  if (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId)) fail('account/id', 'Invalid account identifier');
  return accountId;
}

function assertOwnedPrivateDirectory(path) {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink() || !stats.isDirectory()) fail('account/layout', 'Account path must be a real directory');
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) fail('account/layout', 'Account directory must be owned by the service account');
  if ((stats.mode & 0o077) !== 0) fail('account/layout', 'Account directory must not be accessible by group or others');
}

function inside(parent, child) {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !path.startsWith(`..${sep}`);
}

export function accountLayout(accountsRoot, accountId) {
  const root = resolve(accountsRoot);
  const key = accountKey(accountId);
  const accountRoot = join(root, key);
  if (!inside(root, accountRoot)) fail('account/layout', 'Account directory escapes the accounts root');
  return Object.freeze({
    accountId,
    key,
    root: accountRoot,
    home: join(accountRoot, 'home'),
    agents: join(accountRoot, 'agents'),
    config: join(accountRoot, 'config'),
    cache: join(accountRoot, 'cache'),
    data: join(accountRoot, 'data'),
    tmp: join(accountRoot, 'tmp'),
    credentials: join(accountRoot, 'credentials'),
    files: join(accountRoot, 'files'),
  });
}

/**
 * Creates the private account layout. Any pre-existing symlink, foreign owner or
 * group/other permission fails instead of being repaired silently.
 */
export function createAccountLayout(accountsRoot, accountId) {
  const root = resolve(accountsRoot);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  assertOwnedPrivateDirectory(root);
  const layout = accountLayout(root, accountId);
  mkdirSync(layout.root, { recursive: true, mode: 0o700 });
  for (const name of ACCOUNT_DIRECTORIES) {
    const path = layout[name];
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
  }
  assertOwnedPrivateDirectory(layout.root);
  for (const name of ACCOUNT_DIRECTORIES) assertOwnedPrivateDirectory(layout[name]);
  if (realpathSync(layout.root) !== join(realpathSync(root), layout.key)) fail('account/layout', 'Account root must not resolve through a symlink');
  const metadata = readAccountMetadata(layout);
  if (!metadata) writeAccountMetadata(layout);
  else if (metadata.accountId !== accountId) fail('account/layout', 'Account metadata does not match the requested account');
  return layout;
}

/** Verifies an existing layout without creating or changing anything. */
export function verifyAccountLayout(accountsRoot, accountId) {
  const root = resolve(accountsRoot);
  const layout = accountLayout(root, accountId);
  if (!existsSync(layout.root)) fail('account/layout', 'Account directory is missing');
  assertOwnedPrivateDirectory(root);
  assertOwnedPrivateDirectory(layout.root);
  if (realpathSync(layout.root) !== join(realpathSync(root), layout.key)) fail('account/layout', 'Account root must not resolve through a symlink');
  for (const name of ACCOUNT_DIRECTORIES) {
    const path = layout[name];
    if (!existsSync(path)) fail('account/layout', `Account directory is missing: ${name}`);
    assertOwnedPrivateDirectory(path);
    if (!inside(layout.root, path)) fail('account/layout', 'Account path escapes its account root');
  }
  return layout;
}

/** Every writable directory for one account, checked pairwise by assertDisjointAccountLayouts. */
export function writableDirectories(layout) {
  return Object.freeze([layout.home, layout.agents, layout.config, layout.cache, layout.data, layout.tmp, layout.credentials, layout.files]);
}

/** Fails if two accounts would share or nest a writable directory. */
export function assertDisjointAccountLayouts(layouts) {
  const seen = new Map();
  for (const layout of layouts) {
    for (const directory of writableDirectories(layout)) {
      const real = existsSync(directory) ? realpathSync(directory) : directory;
      if (seen.has(real)) fail('account/shared-write', 'Two accounts share a writable directory');
      seen.set(real, layout.key);
      for (const [other, otherKey] of seen) {
        if (directory === other) continue;
        if (inside(other, real) || inside(real, other)) fail('account/shared-write', 'Account write directories are nested');
        void otherKey;
      }
    }
  }
}

/** Minimal child environment: no service secret, no inherited home or shared writable path. */
export function accountEnvironment(layout, baseEnv = process.env) {
  const environment = {
    HOME: layout.home,
    DSH_HOME: layout.home,
    DSH_AGENTS_HOME: layout.agents,
    XDG_CONFIG_HOME: layout.config,
    XDG_CACHE_HOME: layout.cache,
    XDG_DATA_HOME: layout.data,
    TMPDIR: layout.tmp,
    WORKDSH_MEMBER_ACCOUNT_KEY: layout.key,
  };
  for (const name of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
    if (baseEnv[name]) environment[name] = baseEnv[name];
  }
  return environment;
}

export function accountMetadataPath(layout) {
  return join(layout.root, 'account.json');
}

export function writeAccountMetadata(layout, createdAt = new Date().toISOString()) {
  const path = accountMetadataPath(layout);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ accountId: layout.accountId, key: layout.key, createdAt }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  chmodSync(path, 0o600);
}

export function readAccountMetadata(layout) {
  const path = accountMetadataPath(layout);
  if (!existsSync(path)) return undefined;
  const stats = statSync(path);
  if ((stats.mode & 0o077) !== 0) fail('account/layout', 'Account metadata must be private');
  return JSON.parse(readFileSync(path, 'utf8'));
}
