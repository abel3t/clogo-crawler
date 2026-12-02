import type { Db } from '#/db/client.ts';
import { usageRepository } from '../repository.ts';
import { utcDay, type WriteBudget } from '../schema.ts';

// How much of today's write budget is left, from the cron's last reading (refresh-usage.ts). No reading: ok.
export async function getBudgetUseCase(db: Db, budget: WriteBudget, now = Date.now()) {
  const used = await usageRepository.find(db, utcDay(now));
  const written = used?.rowsWritten ?? 0;
  const state = written >= budget.hard ? 'hard' : written >= budget.soft ? 'soft' : 'ok';
  return { state, rowsWritten: written, checkedAt: used?.checkedAt ?? null } as const;
}
