import type { Db } from '#/db/client.ts';
import { workRepository } from '../repository.ts';

// Rows woken a cron run; the rest wait for the next one (every few minutes).
const WAKE_LIMIT = 500;

// Cron: what is due (refreshes, rechecks, rested keywords) becomes ready. `sweep` (once an hour: it reads every row
// with work) also gives up leases that ran out on their last attempt.
export async function wakeDueWorkUseCase(db: Db, now = Date.now(), sweep = true) {
  const at = new Date(now).toISOString();
  return {
    failed: sweep
      ? (await workRepository.failExpired(db, 'item', at)) + (await workRepository.failExpired(db, 'keyword', at))
      : 0,
    woken:
      (await workRepository.wakeDue(db, 'item', at, WAKE_LIMIT)) +
      (await workRepository.wakeDue(db, 'keyword', at, WAKE_LIMIT)),
  };
}
