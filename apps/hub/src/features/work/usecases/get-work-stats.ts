import type { Db } from '#/db/client.ts';
import type { WriteBudget } from '#/features/usage/schema.ts';
import { getBudgetUseCase } from '#/features/usage/usecases/get-budget.ts';
import { workRepository } from '../repository.ts';

// The work waiting or running by step, and today's D1 budget, for the admin page. Reads only the work index.
export async function getWorkStatsUseCase(db: Db, budget: WriteBudget, now = Date.now()) {
  const open: Record<string, { ready: number; leased: number }> = {};
  for (const table of ['keyword', 'item'] as const) {
    for (const r of await workRepository.openCounts(db, table)) {
      open[r.step] = { ready: 0, leased: 0, ...open[r.step], [r.status]: r.n };
    }
  }
  return { open, budget: { ...budget, ...(await getBudgetUseCase(db, budget, now)) } };
}
