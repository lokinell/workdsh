import { createHmac, timingSafeEqual } from 'node:crypto';
import { fail } from './errors.mjs';

const MAX_TOKEN_LENGTH = 4096;
const PREFIX = 'v1';

function encode(value) {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function sign(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest();
}

/**
 * The ingress (admin gateway or SSO proxy) authenticates a member and mints a
 * short-lived ticket. The member gateway trusts only this signature, never an
 * account header supplied by the browser.
 */
export class TicketAuthority {
  #secret;
  #now;

  constructor(secret, { now = () => Date.now() } = {}) {
    if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) fail('ticket/secret', 'A ticket secret of at least 32 bytes is required');
    this.#secret = Buffer.from(secret, 'utf8');
    this.#now = now;
  }

  mint({ accountId, loginId, ttlMs = 60 * 60_000 }) {
    if (typeof accountId !== 'string' || !accountId) fail('ticket/account', 'accountId is required');
    if (typeof loginId !== 'string' || !loginId) fail('ticket/login', 'loginId is required');
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) fail('ticket/ttl', 'ttlMs must be a positive integer');
    const payload = encode(JSON.stringify({ a: accountId, l: loginId, e: this.#now() + ttlMs }));
    return `${PREFIX}.${payload}.${sign(this.#secret, payload).toString('base64url')}`;
  }

  verify(token) {
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) fail('ticket/invalid', 'Invalid ticket');
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== PREFIX) fail('ticket/invalid', 'Invalid ticket');
    const [, payload, signature] = parts;
    let supplied;
    try {
      supplied = Buffer.from(signature, 'base64url');
    } catch {
      fail('ticket/invalid', 'Invalid ticket');
    }
    const expected = sign(this.#secret, payload);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) fail('ticket/invalid', 'Invalid ticket');
    let claims;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      fail('ticket/invalid', 'Invalid ticket');
    }
    if (!claims || typeof claims.a !== 'string' || typeof claims.l !== 'string' || !Number.isFinite(claims.e)) fail('ticket/invalid', 'Invalid ticket');
    if (claims.e <= this.#now()) fail('ticket/expired', 'Ticket expired');
    return Object.freeze({ accountId: claims.a, loginId: claims.l, expiresAt: claims.e });
  }
}
