import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markReleaseReadOnly, parseRuntimeLock, releaseDirectory, resolveRelease, writeCurrentRelease } from '../../src/runtime.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const deploymentRoot = resolve(here, '../..');
export const webRoot = resolve(deploymentRoot, '../..');
export const repositoryRoot = resolve(webRoot, '../..');
export const fixtureLauncher = join(deploymentRoot, 'tests/fixtures/fake-dsh.mjs');
export const launcherRelative = 'node_modules/@deepseek-ai/dsh/lib/bin.js';

export function removeTree(path) {
  if (!existsSync(path)) return;
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
    const target = join(entry.parentPath ?? entry.path, entry.name);
    try {
      chmodSync(target, entry.isDirectory() ? 0o700 : 0o600);
    } catch {
      /* best effort */
    }
  }
  chmodSync(path, 0o700);
  rmSync(path, { recursive: true, force: true });
}

/**
 * Builds immutable fixture releases. Every revision shares the pinned DSH
 * version; `broken` revisions exit before listening so rollback can be tested.
 */
export function makeRuntime({ revisions = ['r1'], broken = [], version = '0.2.2-rc.5', current = revisions[0], profile = false } = {}) {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'member-runtime-'));
  mkdirSync(join(runtimeRoot, 'releases'), { recursive: true, mode: 0o700 });
  for (const revision of revisions) {
    const root = releaseDirectory(runtimeRoot, revision);
    const packageRoot = join(root, 'node_modules/@deepseek-ai/dsh');
    mkdirSync(join(packageRoot, 'lib'), { recursive: true, mode: 0o700 });
    writeFileSync(join(packageRoot, 'package.json'), `${JSON.stringify({ name: '@deepseek-ai/dsh', version }, null, 2)}\n`);
    const launcher = join(root, launcherRelative);
    if (broken.includes(revision)) writeFileSync(launcher, '#!/usr/bin/env node\nprocess.exit(3);\n', { mode: 0o755 });
    else {
      copyFileSync(fixtureLauncher, launcher);
      chmodSync(launcher, 0o755);
    }
    const descriptor = { revision, dshVersion: version, profile: 'preview', launcher: launcherRelative };
    if (profile) {
      mkdirSync(join(root, 'profile'), { recursive: true, mode: 0o700 });
      writeFileSync(join(root, 'profile/package.json'), `${JSON.stringify({ name: `workdsh-profile-${revision}`, private: true }, null, 2)}\n`);
      descriptor.profileRoot = 'profile';
    }
    writeFileSync(join(root, 'release.json'), `${JSON.stringify(descriptor, null, 2)}\n`);
  }
  const lock = parseRuntimeLock({ dshVersion: version, profile: 'preview', launcher: launcherRelative });
  for (const revision of revisions) markReleaseReadOnly(resolveRelease(runtimeRoot, lock, revision));
  writeCurrentRelease(runtimeRoot, { revision: current, version });
  return {
    runtimeRoot,
    lock,
    current,
    release(revision = current) {
      return resolveRelease(runtimeRoot, lock, revision);
    },
    cleanup() {
      removeTree(runtimeRoot);
    },
  };
}

export function fileMode(path) {
  return statSync(path).mode & 0o777;
}
