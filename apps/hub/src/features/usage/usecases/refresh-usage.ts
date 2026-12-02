import type { Db } from '#/db/client.ts';
import { fetchD1Usage } from '#/platform/d1-analytics.ts';
import { usageRepository } from '../repository.ts';
import { utcDay } from '../schema.ts';

// Cron: today's D1 rows for the whole account. Without a token there is no reading and no budget guard.
export async function refreshUsageUseCase(db: Db, account: { id: string; token?: string }, now = Date.now()) {
  if (!account.token) return { skipped: true };
  const day = utcDay(now);
  const used = await fetchD1Usage(account.id, account.token, day);
  await usageRepository.save(db, { day, ...used, checkedAt: new Date(now).toISOString() });
  return { skipped: false, ...used };
}
