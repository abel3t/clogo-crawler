import type { Db } from '#/db/client.ts';
import { agentsRepository } from '#/features/agents/repository.ts';
import type { WriteBudget } from '#/features/usage/schema.ts';
import { getBudgetUseCase } from '#/features/usage/usecases/get-budget.ts';
import { workRepository } from '../repository.ts';

// An agent asks for work at least every few minutes while it runs (its idle wait), so one quiet for longer is off.
const ONLINE_MS = 5 * 60_000;
// The people looking are in Vietnam: "today" starts at their midnight.
const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

// Everything the admin page shows, in one call: who is connected, how much work waits at each step, how the products
// are doing, the day's D1 budget, the last errors.
export async function getOverviewUseCase(db: Db, budget: WriteBudget, now = Date.now()) {
  const dayStart = new Date(Math.floor((now + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS).toISOString();
  const [agents, items, keywords, changedToday, nextRefreshAt, errors, spent] = await Promise.all([
    agentsRepository.listAgents(db),
    workRepository.itemCounts(db),
    workRepository.keywordSummary(db),
    workRepository.changedSince(db, dayStart),
    workRepository.nextRefreshAt(db),
    workRepository.recentErrors(db, 10),
    getBudgetUseCase(db, budget, now),
  ]);
  return {
    now: new Date(now).toISOString(),
    agents: agents.map((a) => ({
      name: a.name,
      version: a.version,
      network: a.network,
      kinds: a.kinds,
      isActive: a.isActive,
      lastSeenAt: a.lastSeenAt,
      online: a.isActive && !!a.lastSeenAt && now - Date.parse(a.lastSeenAt) < ONLINE_MS,
    })),
    items,
    keywords,
    changedToday,
    nextRefreshAt,
    errors,
    budget: { ...budget, ...spent },
  };
}
