import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createControlServer, sendControl } from '../src/control.mjs';
import { removeTree } from './helpers/runtime.mjs';

test('the operator control socket handles status and upgrade requests', async t => {
  const root = mkdtempSync(join(tmpdir(), 'member-control-'));
  const socketPath = join(root, 'control.sock');
  const server = createControlServer({
    socketPath,
    handler: request => {
      if (request.command === 'status') return { revision: 'r1', accounts: [] };
      if (request.command === 'upgrade') return { revision: request.revision, previous: 'r1' };
      return { error: 'control/unknown' };
    },
  });
  await server.listen();
  t.after(async () => {
    await server.close();
    removeTree(root);
  });
  assert.deepEqual(await sendControl(socketPath, { command: 'status' }), { revision: 'r1', accounts: [] });
  assert.deepEqual(await sendControl(socketPath, { command: 'upgrade', revision: 'r2' }), { revision: 'r2', previous: 'r1' });
  await assert.rejects(sendControl(socketPath, { command: 'explode' }), error => error.code === 'control/unknown');
  await server.close();
  assert.equal(existsSync(socketPath), false);
});
