import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deploymentRoot } from './helpers/runtime.mjs';

const dockerfile = readFileSync(join(deploymentRoot, 'Dockerfile'), 'utf8');
const compose = readFileSync(join(deploymentRoot, 'docker-compose.yml'), 'utf8');
const lock = JSON.parse(readFileSync(join(deploymentRoot, 'runtime.lock.json'), 'utf8'));

test('the image runs as the unprivileged member account with one pinned DSH version', () => {
  assert.match(dockerfile, /^ARG DSH_VERSION=0\.2\.2-rc\.5$/m);
  assert.match(dockerfile, /^COPY package\.json runtime\.lock\.json/m);
  assert.equal(lock.dshVersion, '0.2.2-rc.5');
  assert.match(dockerfile, /^USER 10001:10001$/m);
  assert.match(dockerfile, /useradd --uid 10001/);
  assert.match(dockerfile, /chmod -R a-w \/opt\/workdsh\/runtime/);
  assert.match(dockerfile, /chmod -R a-w \/opt\/workdsh\/member-process/);
  assert.match(dockerfile, /DSH_VERSION does not match runtime\.lock\.json/);
  assert.doesNotMatch(dockerfile, /MEMBER_PROCESS_TICKET_SECRET=/);
});

test('the image has a health check and a profile mount point, and starts the gateway', () => {
  assert.match(dockerfile, /HEALTHCHECK[\s\S]*cli\.mjs", "health"/);
  assert.match(dockerfile, /ENTRYPOINT \["node", "\/opt\/workdsh\/member-process\/src\/cli\.mjs", "serve"\]/);
  assert.match(dockerfile, /mkdir -p "\$release\/profile"/);
  assert.match(dockerfile, /"profileRoot":"profile"/);
  assert.match(dockerfile, /MEMBER_PROCESS_STATE_ROOT=\/var\/lib\/workdsh\/state/);
});

test('compose isolates the container and keeps member data on separate volumes', () => {
  assert.match(compose, /read_only: true/);
  assert.match(compose, /user: "10001:10001"/);
  assert.match(compose, /cap_drop:\s*\n\s*- ALL/);
  assert.match(compose, /no-new-privileges:true/);
  assert.match(compose, /member-accounts:\/var\/lib\/workdsh\/members/);
  assert.match(compose, /member-state:\/var\/lib\/workdsh\/state/);
  assert.match(compose, /\.\/profile:\/opt\/workdsh\/runtime\/releases\/r1\/profile:ro/);
  assert.match(compose, /MEMBER_PROCESS_TICKET_SECRET_FILE: \/run\/secrets\/member_ticket_secret/);
  assert.match(compose, /tmpfs:/);
  assert.doesNotMatch(compose, /MEMBER_PROCESS_TICKET_SECRET:\s/);
});
