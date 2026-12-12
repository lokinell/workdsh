import test from 'node:test';
import assert from 'node:assert/strict';
import { TicketAuthority } from '../src/tickets.mjs';

const secret = `ticket-secret-${'y'.repeat(48)}`;

test('tickets carry the account and login and verify only with the same secret', () => {
  const authority = new TicketAuthority(secret);
  const laptop = authority.mint({ accountId: 'member-a', loginId: 'laptop', ttlMs: 60_000 });
  const phone = authority.mint({ accountId: 'member-a', loginId: 'phone', ttlMs: 60_000 });
  assert.notEqual(laptop, phone);
  assert.deepEqual(authority.verify(laptop).accountId, 'member-a');
  assert.equal(authority.verify(phone).loginId, 'phone');
  assert.throws(() => new TicketAuthority(`other-${'z'.repeat(48)}`).verify(laptop), { code: 'ticket/invalid' });
  assert.throws(() => authority.verify(`${laptop}x`), { code: 'ticket/invalid' });
  assert.throws(() => authority.verify(''), { code: 'ticket/invalid' });
  assert.throws(() => new TicketAuthority('short'), { code: 'ticket/secret' });
});

test('expired tickets are refused', () => {
  let now = 1_000_000;
  const authority = new TicketAuthority(secret, { now: () => now });
  const token = authority.mint({ accountId: 'member-a', loginId: 'laptop', ttlMs: 1_000 });
  now += 999;
  assert.equal(authority.verify(token).accountId, 'member-a');
  now += 1;
  assert.throws(() => authority.verify(token), { code: 'ticket/expired' });
});
