import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountKey } from '../src/accounts.mjs';
import { createMemberGateway } from '../src/gateway.mjs';
import { MemberProcessSupervisor } from '../src/supervisor.mjs';
import { TicketAuthority } from '../src/tickets.mjs';
import { makeRuntime, removeTree } from './helpers/runtime.mjs';

const secret = `test-secret-${'x'.repeat(48)}`;

async function setup(t) {
  const runtime = makeRuntime();
  const accountsRoot = mkdtempSync(join(tmpdir(), 'member-accounts-'));
  const supervisor = new MemberProcessSupervisor({
    runtime: runtime.release(),
    accountsRoot,
    idleMs: 5_000,
    readyTimeoutMs: 5_000,
    healthTimeoutMs: 1_000,
    logger: () => {},
  });
  const tickets = new TicketAuthority(secret);
  const gateway = createMemberGateway({ supervisor, tickets });
  const address = await gateway.listen(0, '127.0.0.1');
  t.after(async () => {
    await gateway.close();
    await supervisor.dispose();
    runtime.cleanup();
    removeTree(accountsRoot);
  });
  return {
    supervisor,
    tickets,
    url: `http://127.0.0.1:${address.port}`,
    token: (accountId, loginId = 'login-1') => tickets.mint({ accountId, loginId }),
  };
}

function auth(token, extra = {}) {
  return { authorization: `Bearer ${token}`, ...extra };
}

test('the gateway refuses missing, forged and expired tickets', async t => {
  const { url, token, tickets } = await setup(t);
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  assert.equal((await fetch(`${url}/list`)).status, 401);
  assert.equal((await fetch(`${url}/list`, { headers: auth('v1.forged.token') })).status, 401);
  const expired = new TicketAuthority(secret, { now: () => Date.now() - 120_000 }).mint({ accountId: 'member-a', loginId: 'old', ttlMs: 1_000 });
  assert.equal((await fetch(`${url}/list`, { headers: auth(expired) })).status, 401);
  assert.equal((await fetch(`${url}/list`, { headers: auth(token('member-a')) })).status, 200);
  void tickets;
});

test('two logins for one account share a process; another account cannot see its files', async t => {
  const { url, token } = await setup(t);
  const a1 = token('member-a', 'laptop');
  const a2 = token('member-a', 'phone');
  const b = token('member-b', 'laptop');
  const pid1 = await (await fetch(`${url}/pid`, { headers: auth(a1) })).text();
  const pid2 = await (await fetch(`${url}/pid`, { headers: auth(a2) })).text();
  const pidB = await (await fetch(`${url}/pid`, { headers: auth(b) })).text();
  assert.equal(pid1, pid2);
  assert.notEqual(pid1, pidB);

  assert.equal((await fetch(`${url}/write?name=notes.txt&body=member-a-only`, { headers: auth(a1) })).status, 200);
  assert.equal((await fetch(`${url}/read?name=notes.txt`, { headers: auth(b) })).status, 404);
  assert.deepEqual((await (await fetch(`${url}/list`, { headers: auth(b) })).json()).files, []);
  assert.equal(await (await fetch(`${url}/read?name=notes.txt`, { headers: auth(a2) })).text(), 'member-a-only');
});

test('a forged account header never changes the routed account, and the ticket is not forwarded', async t => {
  const { url, token } = await setup(t);
  const a = token('member-a');
  const account = await (await fetch(`${url}/account`, {
    headers: auth(a, { 'x-workdsh-account': 'member-b', 'x-workdsh-account-key': 'forged', cookie: `theme=dark; workdsh_member=${a}` }),
  })).text();
  assert.equal(account, accountKey('member-a'));
  const headers = await (await fetch(`${url}/headers`, { headers: auth(a) })).json();
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['x-workdsh-account'], undefined);
  assert.equal(headers.cookie, undefined);
});

test('a WebSocket upgrade is authenticated and bound to the ticket account', async t => {
  const { url, token } = await setup(t);
  const port = Number(new URL(url).port);
  const response = await new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('websocket timeout'));
    }, 5_000);
    socket.setEncoding('latin1');
    socket.on('connect', () => {
      socket.write([
        'GET /ws HTTP/1.1',
        'Host: member.test',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==',
        `Cookie: workdsh_member=${token('member-a')}`,
        '', '',
      ].join('\r\n'));
    });
    socket.on('data', chunk => {
      data += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
  assert.match(response, /^HTTP\/1\.1 101/);
  assert.ok(response.includes(`account:${accountKey('member-a')}`));
});

test('an unauthenticated WebSocket upgrade is rejected before any account process starts', async t => {
  const { url, supervisor } = await setup(t);
  const port = Number(new URL(url).port);
  const response = await new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.setEncoding('latin1');
    socket.on('connect', () => {
      socket.write('GET /ws HTTP/1.1\r\nHost: member.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    });
    socket.on('data', chunk => {
      data += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => resolve(data));
  });
  assert.match(response, /^HTTP\/1\.1 401/);
  assert.deepEqual(supervisor.status(), []);
});
