import { accessSync, chmodSync, constants, existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fail } from './errors.mjs';

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RELEASE_MANIFEST = 'node_modules/@deepseek-ai/dsh/package.json';

function inside(parent, child) {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !path.startsWith(`..${sep}`);
}

export function readRuntimeLock(directory) {
  const path = join(directory, 'runtime.lock.json');
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail('runtime/lock', 'Cannot read runtime.lock.json', { cause: error });
  }
  return parseRuntimeLock(value);
}

export function parseRuntimeLock(value) {
  if (!value || typeof value !== 'object') fail('runtime/lock', 'Invalid runtime lock');
  if (typeof value.dshVersion !== 'string' || !VERSION_PATTERN.test(value.dshVersion)) fail('runtime/lock', 'Invalid DSH version');
  if (typeof value.profile !== 'string' || !value.profile.trim()) fail('runtime/lock', 'Invalid profile name');
  if (typeof value.launcher !== 'string' || isAbsolute(value.launcher) || relative('.', value.launcher).startsWith('..')) {
    fail('runtime/lock', 'Launcher must be a relative path inside the release');
  }
  return Object.freeze({ dshVersion: value.dshVersion, profile: value.profile, launcher: value.launcher, node: value.node });
}

/** The Web runtime, the Web workspace and the Desktop carrier must pin one exact official version. */
export function assertVersionAlignment(lock, { webDependency, upstreamVersion, carrierDependency } = {}) {
  if (webDependency !== undefined && webDependency !== lock.dshVersion) fail('runtime/version', 'Web workspace DSH version does not match the member runtime lock');
  if (upstreamVersion !== undefined && upstreamVersion !== lock.dshVersion) fail('runtime/version', 'upstream.json DSH version does not match the member runtime lock');
  if (carrierDependency !== undefined && carrierDependency !== lock.dshVersion) fail('runtime/version', 'Desktop carrier DSH version does not match the member runtime lock');
  return lock.dshVersion;
}

export function releaseDirectory(runtimeRoot, revision) {
  if (typeof revision !== 'string' || !REVISION_PATTERN.test(revision)) fail('runtime/revision', 'Invalid release revision');
  return join(resolve(runtimeRoot), 'releases', revision);
}

export function readCurrentRelease(stateRoot) {
  const path = join(resolve(stateRoot), 'current.json');
  if (!existsSync(path)) return undefined;
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail('runtime/state', 'Cannot read current.json', { cause: error });
  }
  if (typeof value?.revision !== 'string' || !REVISION_PATTERN.test(value.revision)) fail('runtime/state', 'Invalid current.json');
  return value;
}

export function writeCurrentRelease(stateRoot, state) {
  const root = resolve(stateRoot);
  const path = join(root, 'current.json');
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
  renameSync(temporary, path);
}

function readReleaseDescriptor(root) {
  const path = join(root, 'release.json');
  if (!existsSync(path)) return undefined;
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail('runtime/release', 'Cannot read release.json', { cause: error });
  }
  if (!value || typeof value !== 'object') fail('runtime/release', 'Invalid release descriptor');
  return value;
}

/**
 * Resolves one immutable release revision. DSH versions are pinned across the
 * image: an upgrade switches revisions, never the official version. A release
 * outside the runtime root, a version mismatch or a missing launcher fails
 * closed; nothing is repaired in place.
 */
export function resolveRelease(runtimeRoot, lock, revision) {
  if (typeof revision !== 'string') fail('runtime/state', 'No active release is recorded');
  const root = releaseDirectory(runtimeRoot, revision);
  if (!existsSync(root)) fail('runtime/release', 'Release directory is missing');
  const releasesRoot = join(resolve(runtimeRoot), 'releases');
  if (!inside(realpathSync(releasesRoot), realpathSync(root))) fail('runtime/release', 'Release escapes the runtime root');
  const manifestPath = join(root, RELEASE_MANIFEST);
  if (!existsSync(manifestPath)) fail('runtime/release', 'Release has no official DSH manifest');
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail('runtime/release', 'Cannot read the official DSH manifest', { cause: error });
  }
  if (manifest.version !== lock.dshVersion) fail('runtime/version', 'Release version does not match the runtime lock');
  const descriptor = readReleaseDescriptor(root);
  if (descriptor) {
    if (descriptor.revision !== revision) fail('runtime/release', 'Release descriptor names a different revision');
    if (descriptor.dshVersion !== manifest.version) fail('runtime/version', 'Release descriptor version does not match its manifest');
    if (descriptor.profile !== lock.profile) fail('runtime/release', 'Release profile does not match the runtime lock');
  }
  const launcher = join(root, descriptor?.launcher ?? lock.launcher);
  if (isAbsolute(descriptor?.launcher ?? '') || !existsSync(launcher) || !statSync(launcher).isFile()) fail('runtime/release', 'Release launcher is missing');
  if (!inside(realpathSync(root), realpathSync(launcher))) fail('runtime/release', 'Launcher escapes the release');
  let profileRoot;
  if (descriptor?.profileRoot !== undefined) {
    if (typeof descriptor.profileRoot !== 'string' || isAbsolute(descriptor.profileRoot)) fail('runtime/release', 'Invalid profile path');
    profileRoot = join(root, descriptor.profileRoot);
    if (!existsSync(profileRoot) || !statSync(profileRoot).isDirectory() || !existsSync(join(profileRoot, 'package.json'))) {
      fail('runtime/release', 'Release profile is missing');
    }
    if (!inside(realpathSync(root), realpathSync(profileRoot))) fail('runtime/release', 'Profile escapes the release');
  }
  return Object.freeze({ revision, version: manifest.version, root, launcher, profile: lock.profile, profileRoot });
}

/** The shared runtime must not be writable by the service account. */
export function assertReadOnlyRuntime(release) {
  for (const path of [release.root, release.launcher]) {
    try {
      accessSync(path, constants.W_OK);
    } catch {
      continue;
    }
    fail('runtime/writable', 'Shared runtime is writable by the service account');
  }
  return release;
}

/** Test/installation helper: remove every write bit from an assembled release tree. */
export function markReleaseReadOnly(release) {
  for (const entry of readdirSync(release.root, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    if (entry.isDirectory()) chmodSync(path, 0o555);
    else chmodSync(path, statSync(path).mode & 0o111 ? 0o555 : 0o444);
  }
  chmodSync(release.root, 0o555);
  return release;
}
