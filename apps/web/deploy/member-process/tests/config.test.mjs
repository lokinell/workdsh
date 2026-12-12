import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readServiceConfig } from '../src/config.mjs';
import { removeTree } from './helpers/runtime.mjs';

const secret = 'c'.repeat(48);

test('defaults keep the control socket inside the private accounts root', () => {
  const config = readServiceConfig({ MEMBER_PROCESS_TICKET_SECRET: secret });
  assert.equal(config.accountsRoot, '/var/lib/workdsh/members');
  assert.equal(config.stateRoot, '/var/lib/workdsh/state');
  assert.equal(config.runtimeRoot, '/opt/workdsh/runtime');
  assert.equal(config.controlSocket, '/var/lib/workdsh/members/.control.sock');
  assert.equal(config.port, 8080);
  assert.equal(config.heapMb, 2_048);
});

test('a secret file is accepted and a short secret or a socket outside the accounts root is refused', t => {
  const root = mkdtempSync(join(tmpdir(), 'member-config-'));
  t.after(() => removeTree(root));
  const secretFile = join(root, 'secret');
  writeFileSync(secretFile, `${secret}\n`);
  const config = readServiceConfig({
    MEMBER_PROCESS_TICKET_SECRET_FILE: secretFile,
    MEMBER_PROCESS_ACCOUNTS_ROOT: join(root, 'members'),
  });
  assert.equal(config.secret, secret);
  assert.equal(config.controlSocket, join(root, 'members', '.control.sock'));

  assert.throws(() => readServiceConfig({ MEMBER_PROCESS_TICKET_SECRET: 'short' }), { code: 'config/secret' });
  assert.throws(() => readServiceConfig({ MEMBER_PROCESS_TICKET_SECRET: secret, MEMBER_PROCESS_TICKET_SECRET_FILE: secretFile }), { code: 'config/secret' });
  assert.throws(() => readServiceConfig({
    MEMBER_PROCESS_TICKET_SECRET: secret,
    MEMBER_PROCESS_ACCOUNTS_ROOT: join(root, 'members'),
    MEMBER_PROCESS_CONTROL_SOCKET: join(root, 'outside.sock'),
  }), { code: 'config/socket' });
  assert.throws(() => readServiceConfig({ MEMBER_PROCESS_TICKET_SECRET: secret, MEMBER_PROCESS_HEAP_MB: '12' }), { code: 'config/number' });
  assert.throws(() => readServiceConfig({ MEMBER_PROCESS_TICKET_SECRET: secret, MEMBER_PROCESS_IDLE_MS: 'soon' }), { code: 'config/number' });
});
