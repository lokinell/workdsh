import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertVersionAlignment, readRuntimeLock, resolveRelease } from '../src/runtime.mjs';
import { deploymentRoot, removeTree, repositoryRoot, webRoot, launcherRelative } from './helpers/runtime.mjs';

const lock = readRuntimeLock(deploymentRoot);

test('member runtime pins the same official DSH version as the Web workspace and the product lock', () => {
  const web = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8'));
  const upstream = JSON.parse(readFileSync(join(repositoryRoot, 'upstream.json'), 'utf8'));
  assert.equal(lock.dshVersion, '0.2.2-rc.5');
  assert.equal(web.devDependencies['@deepseek-ai/dsh'], lock.dshVersion);
  assert.equal(upstream.version, lock.dshVersion);
  assert.equal(assertVersionAlignment(lock, {
    webDependency: web.devDependencies['@deepseek-ai/dsh'],
    upstreamVersion: upstream.version,
  }), lock.dshVersion);
  assert.throws(() => assertVersionAlignment(lock, { upstreamVersion: '0.2.1-rc.4' }), { code: 'runtime/version' });
});

test('a release whose manifest version differs from the lock is refused', () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'member-runtime-mismatch-'));
  const root = join(runtimeRoot, 'releases', 'r1');
  mkdirSync(join(root, 'node_modules/@deepseek-ai/dsh/lib'), { recursive: true });
  writeFileSync(join(root, 'node_modules/@deepseek-ai/dsh/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.1-rc.4' }));
  writeFileSync(join(root, launcherRelative), '');
  writeFileSync(join(root, 'release.json'), JSON.stringify({ revision: 'r1', dshVersion: lock.dshVersion, profile: lock.profile, launcher: launcherRelative }));
  try {
    assert.throws(() => resolveRelease(runtimeRoot, lock, 'r1'), { code: 'runtime/version' });
  } finally {
    removeTree(runtimeRoot);
  }
});
