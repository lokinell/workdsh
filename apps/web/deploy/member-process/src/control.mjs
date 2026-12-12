import { chmodSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';

const MAX_REQUEST = 8 * 1024;

/**
 * Operator control lives on a Unix socket inside the private accounts root, so
 * upgrade and rollback do not need a second network listener or a shared
 * password. Filesystem permissions are the authentication boundary.
 */
export function createControlServer({ socketPath, handler, logger = () => {} }) {
  rmSync(socketPath, { force: true });
  const server = createServer(socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST) {
        socket.end(`${JSON.stringify({ error: 'control/too-large' })}\n`);
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      buffer = '';
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        socket.end(`${JSON.stringify({ error: 'control/invalid' })}\n`);
        return;
      }
      Promise.resolve()
        .then(() => handler(request))
        .then(reply => socket.end(`${JSON.stringify(reply)}\n`))
        .catch(error => {
          logger({ event: 'control-failed', code: error.code ?? error.name });
          socket.end(`${JSON.stringify({ error: error.code ?? 'control/error' })}\n`);
        });
    });
  });
  return {
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, () => {
          chmodSync(socketPath, 0o600);
          resolve(socketPath);
        });
      });
    },
    close() {
      return new Promise(resolve => server.close(() => {
        rmSync(socketPath, { force: true });
        resolve();
      }));
    },
  };
}

export function sendControl(socketPath, payload, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Control request timed out'));
    }, timeoutMs);
    timer.unref?.();
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(payload)}\n`));
    socket.on('data', chunk => {
      buffer += chunk;
    });
    socket.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      try {
        const reply = JSON.parse(buffer.trim() || '{}');
        if (reply.error) reject(Object.assign(new Error(reply.error), { code: reply.error }));
        else resolve(reply);
      } catch {
        reject(new Error('Invalid control reply'));
      }
    });
  });
}
