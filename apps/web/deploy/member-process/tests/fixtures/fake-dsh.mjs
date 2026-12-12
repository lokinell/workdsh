#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
function arg(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}
const port = Number(arg('port'));
const host = arg('host') ?? '127.0.0.1';
if (!Number.isInteger(port) || port <= 0) {
  process.stderr.write('missing --port\n');
  process.exit(2);
}
const home = process.env.DSH_HOME;
const account = process.env.WORKDSH_MEMBER_ACCOUNT_KEY ?? 'unknown';
if (!home || !existsSync(home)) {
  process.stderr.write('missing DSH_HOME\n');
  process.exit(2);
}
const files = join(home, 'files');
mkdirSync(files, { recursive: true, mode: 0o700 });
const packagePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const releaseRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const version = JSON.parse(readFileSync(packagePath, 'utf8')).version;
let revision = 'unknown';
try {
  revision = JSON.parse(readFileSync(join(releaseRoot, 'release.json'), 'utf8')).revision;
} catch {
  /* fixture may run outside a release tree */
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function safeName(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9._-]/g, '');
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/healthz') return json(res, 200, { ok: true, version, account, pid: process.pid });
  if (url.pathname === '/pid') return res.writeHead(200).end(String(process.pid));
  if (url.pathname === '/account') return res.writeHead(200).end(account);
  if (url.pathname === '/version') return res.writeHead(200).end(version);
  if (url.pathname === '/revision') return res.writeHead(200).end(revision);
  if (url.pathname === '/env') {
    const names = String(url.searchParams.get('names') ?? '').split(',').filter(Boolean);
    return json(res, 200, Object.fromEntries(names.map(name => [name, process.env[name] ?? null])));
  }
  if (url.pathname === '/write') {
    const name = safeName(url.searchParams.get('name'));
    if (!name) return json(res, 400, { error: 'name' });
    writeFileSync(join(files, name), String(url.searchParams.get('body') ?? ''));
    return json(res, 200, { ok: true, name, account });
  }
  if (url.pathname === '/read') {
    const name = safeName(url.searchParams.get('name'));
    const path = join(files, name);
    if (!name || !existsSync(path)) return json(res, 404, { error: 'missing' });
    return res.writeHead(200).end(readFileSync(path));
  }
  if (url.pathname === '/list') return json(res, 200, { account, files: readdirSync(files).sort() });
  if (url.pathname === '/headers') return json(res, 200, req.headers);
  if (url.pathname === '/crash') {
    res.writeHead(202).end('crashing');
    setTimeout(() => process.exit(7), 20);
    return undefined;
  }
  return json(res, 404, { error: 'not-found' });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '', '',
  ].join('\r\n'));
  const payload = Buffer.from(`account:${account}`);
  const frame = Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  socket.write(frame);
  socket.end();
});

server.listen(port, host);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
