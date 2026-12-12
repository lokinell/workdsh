import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ACCOUNT_DIRECTORIES,
  accountEnvironment,
  accountKey,
  accountLayout,
  assertDisjointAccountLayouts,
  createAccountLayout,
  readAccountMetadata,
  verifyAccountLayout,
  writableDirectories,
} from '../src/accounts.mjs';
import { removeTree } from './helpers/runtime.mjs';

function accountsRoot() {
  return mkdtempSync(join(tmpdir(), 'member-accounts-'));
}

test('two accounts receive disjoint private directories and no shared writable path', t => {
  const root = accountsRoot();
  t.after(() => removeTree(root));
  const a = createAccountLayout(root, 'member-a@example.com');
  const b = createAccountLayout(root, 'member-b@example.com');
  assert.notEqual(a.key, b.key);
  assert.notEqual(a.root, b.root);
  assert.equal(accountKey('member-a@example.com'), a.key);
  for (const layout of [a, b]) {
    for (const name of ACCOUNT_DIRECTORIES) {
      const path = layout[name];
      assert.ok(resolve(path).startsWith(`${layout.root}/`), `${name} belongs to its account`);
      assert.equal(lstatSync(path).mode & 0o777, 0o700);
    }
    assert.equal(JSON.parse(readFileSync(join(layout.root, 'account.json'), 'utf8')).accountId, layout.accountId);
    assert.equal(readAccountMetadata(layout).accountId, layout.accountId);
  }
  assertDisjointAccountLayouts([a, b]);
  const all = new Set([...writableDirectories(a), ...writableDirectories(b)]);
  assert.equal(all.size, ACCOUNT_DIRECTORIES.length * 2);
});

test('account metadata records the real identifier while directory names stay opaque', t => {
  const root = accountsRoot();
  t.after(() => removeTree(root));
  const layout = createAccountLayout(root, 'member-42');
  assert.ok(!layout.root.includes('member-42'));
  assert.equal(readAccountMetadata(layout).accountId, 'member-42');
});

test('the child environment carries only the account paths and never the service secret', t => {
  const root = accountsRoot();
  t.after(() => removeTree(root));
  const layout = createAccountLayout(root, 'member-env');
  const environment = accountEnvironment(layout, {
    PATH: '/usr/bin',
    MEMBER_PROCESS_TICKET_SECRET: 'service-secret-value',
    HOME: '/home/other',
    AWS_SECRET_ACCESS_KEY: 'cloud-secret',
  });
  assert.equal(environment.HOME, layout.home);
  assert.equal(environment.DSH_HOME, layout.home);
  assert.equal(environment.DSH_AGENTS_HOME, layout.agents);
  assert.equal(environment.XDG_CONFIG_HOME, layout.config);
  assert.equal(environment.TMPDIR, layout.tmp);
  assert.equal(environment.PATH, '/usr/bin');
  assert.equal(environment.MEMBER_PROCESS_TICKET_SECRET, undefined);
  assert.equal(environment.AWS_SECRET_ACCESS_KEY, undefined);
});

test('a symlinked account directory is refused instead of followed', t => {
  const root = accountsRoot();
  t.after(() => removeTree(root));
  const a = createAccountLayout(root, 'member-a');
  createAccountLayout(root, 'member-b');
  const target = join(root, 'elsewhere');
  rmSync(a.home, { recursive: true, force: true });
  symlinkSync(target, a.home);
  assert.throws(() => verifyAccountLayout(root, 'member-a'), { code: 'account/layout' });
});

test('shared or nested writable directories are refused', t => {
  const root = accountsRoot();
  t.after(() => removeTree(root));
  const a = accountLayout(root, 'member-a');
  const shared = { ...accountLayout(root, 'member-b'), home: a.home };
  assert.throws(() => assertDisjointAccountLayouts([a, shared]), { code: 'account/shared-write' });
  const nested = { ...accountLayout(root, 'member-c'), home: join(a.home, 'nested') };
  assert.throws(() => assertDisjointAccountLayouts([a, nested]), { code: 'account/shared-write' });
});

test('invalid identifiers never become a path', () => {
  for (const value of ['', 'a\u0000b', 'x'.repeat(201), 42, null]) {
    assert.throws(() => accountKey(value), { code: 'account/id' });
  }
  const root = accountsRoot();
  try {
    const layout = accountLayout(root, '../escape');
    assert.equal(layout.root, join(root, accountKey('../escape')));
    assert.ok(!layout.root.includes('escape'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
