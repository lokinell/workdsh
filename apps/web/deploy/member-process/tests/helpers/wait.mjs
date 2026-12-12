import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(predicate, { timeoutMs = 5_000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = predicate();
      if (await last) return last;
    } catch {
      /* retry */
    }
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
