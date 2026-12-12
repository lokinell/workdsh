import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { connect as connectSocket } from 'node:net';
import { MemberProcessError } from './errors.mjs';

const AUTH_COOKIE = 'workdsh_member';
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const IDENTITY_HEADERS = new Set([
  'x-workdsh-account',
  'x-workdsh-account-key',
  'x-workdsh-member',
  'x-workdsh-member-key',
  'x-forwarded-user',
  'x-auth-request-user',
]);

function parseCookies(header) {
  if (typeof header !== 'string') return {};
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      /* malformed cookie is ignored */
    }
  }
  return cookies;
}

function bearer(header) {
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer ([^\s]+)$/i.exec(header.trim());
  return match?.[1];
}

/** The only trusted identity is the signed ticket; browser-supplied account headers are dropped. */
export function requestTicket(req) {
  return bearer(req.headers.authorization) ?? parseCookies(req.headers.cookie)[AUTH_COOKIE];
}

function forwardedHeaders(headers) {
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || IDENTITY_HEADERS.has(lower) || lower === 'authorization') continue;
    result[name] = value;
  }
  if (typeof headers.cookie === 'string') {
    const kept = headers.cookie
      .split(';')
      .map(part => part.trim())
      .filter(part => part && !part.startsWith(`${AUTH_COOKIE}=`));
    if (kept.length) result.cookie = kept.join('; ');
    else delete result.cookie;
  }
  return result;
}

function send(res, status, body) {
  const payload = `${JSON.stringify(body)}\n`;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function failureStatus(error) {
  if (error instanceof MemberProcessError) {
    if (error.code.startsWith('ticket/')) return 401;
    if (error.code.startsWith('supervisor/')) return 503;
    if (error.code.startsWith('account/')) return 500;
  }
  return 500;
}

/**
 * Public member gateway. It authenticates the ticket, maps it to one account
 * process through the supervisor, and proxies HTTP and WebSocket traffic. The
 * gateway never forwards the ticket or any client account header.
 */
export function createMemberGateway({ supervisor, tickets, logger = () => {} }) {
  const server = createHttpServer(async (req, res) => {
    if (req.url === '/healthz') {
      send(res, 200, { status: 'ok' });
      return;
    }
    if (req.url === '/readyz') {
      const accounts = supervisor.status();
      const failed = accounts.filter(entry => entry.state === 'failed');
      send(res, failed.length ? 503 : 200, {
        status: failed.length ? 'degraded' : 'ok',
        version: supervisor.runtime.version,
        accounts: accounts.length,
        failed: failed.length,
      });
      return;
    }
    let lease;
    try {
      const claims = tickets.verify(requestTicket(req));
      lease = await supervisor.acquire(claims.accountId);
      proxyHttp(req, res, lease);
    } catch (error) {
      lease?.release();
      logger({ event: 'request-failed', code: error.code ?? error.name });
      if (!res.headersSent) send(res, failureStatus(error), { error: error.code ?? 'gateway/error' });
      else res.destroy();
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    let lease;
    try {
      const claims = tickets.verify(requestTicket(req));
      lease = await supervisor.acquire(claims.accountId);
    } catch (error) {
      logger({ event: 'upgrade-failed', code: error.code ?? error.name });
      socket.end(`HTTP/1.1 ${failureStatus(error) === 401 ? '401 Unauthorized' : '503 Service Unavailable'}\r\nconnection: close\r\n\r\n`);
      return;
    }
    const port = portOf(lease.baseUrl);
    const upstream = connectSocket(port, '127.0.0.1', () => {
      const headers = forwardedHeaders(req.headers);
      headers.connection = 'Upgrade';
      headers.upgrade = req.headers.upgrade ?? 'websocket';
      headers.host = `127.0.0.1:${port}`;
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [name, value] of Object.entries(headers)) {
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    const close = () => {
      lease.release();
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('error', close);
    upstream.on('close', close);
    socket.on('close', close);
    socket.on('error', close);
  });

  return {
    server,
    listen(port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise(resolve => server.close(() => resolve()));
    },
  };
}

function portOf(baseUrl) {
  return Number(new URL(baseUrl).port);
}

function proxyHttp(req, res, lease) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const headers = forwardedHeaders(req.headers);
  const port = portOf(lease.baseUrl);
  headers.host = `127.0.0.1:${port}`;
  const upstream = httpRequest({ host: '127.0.0.1', port, method: req.method, path: `${url.pathname}${url.search}`, headers });
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    lease.release();
  };
  upstream.on('response', response => {
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
    response.on('end', done);
    response.on('error', done);
  });
  upstream.on('error', () => {
    if (!res.headersSent) send(res, 502, { error: 'gateway/upstream' });
    else res.destroy();
    done();
  });
  res.on('close', () => {
    upstream.destroy();
    done();
  });
  req.on('aborted', () => {
    upstream.destroy();
    done();
  });
  req.pipe(upstream);
}

