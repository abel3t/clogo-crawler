// The admin page's numbers: who is connected, what waits at each step, what the app shows, the last errors.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import { CrawlItems } from '../src/db/schema.ts';
import { addKeywordsSchema, addKeywordsUseCase } from '../src/features/work/usecases/add-keywords.ts';
import { getOverviewUseCase } from '../src/features/work/usecases/get-overview.ts';
import { openTestDb } from './db.ts';
import { BUDGET, connectAgent, DAY, lease, MIN, NOW, setUsage } from './work.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const put = (db: Db, itemId: string, over: Partial<typeof CrawlItems.$inferInsert> = {}) =>
  db.insert(CrawlItems).values({
    region: 'vn',
    marketplace: 'tiktok',
    itemId,
    url: `https://shop.tiktok.com/vn/pdp/x/${itemId}`,
    itemState: 'candidate',
    step: 'pdp',
    status: 'ready',
    notBefore: iso(NOW),
    firstSeenAt: iso(NOW - DAY),
    updatedAt: iso(NOW - DAY),
    ...over,
  });

describe('trang admin', () => {
  it('máy, việc chờ theo bước, kết quả, lịch, lỗi gần đây, ngân sách', async () => {
    const { db, close } = await openTestDb();
    // Seen when it last asked for work (nothing to lease yet).
    await lease(db, await connectAgent(db, 'mac'), 'search', 1, NOW - 2 * MIN);
    await lease(db, await connectAgent(db, 'cũ'), 'search', 1, NOW - DAY);
    await put(db, '1');
    await put(db, '2', { status: 'leased' });
    await put(db, '6', { lastError: 'stopped: the agent was stopped before finishing', updatedAt: iso(NOW) });
    await put(db, '3', {
      step: 'render',
      status: 'failed',
      lastError: 'codex drew nothing',
      updatedAt: iso(NOW - MIN),
    });
    // Shown, changed today (VN: 2026-12-01 starts at 2026-11-30T17:00Z), refreshed in 3 days.
    await put(db, '4', {
      itemState: 'active',
      step: 'refresh',
      status: 'idle',
      nextDueAt: iso(NOW + 3 * DAY),
      changedAt: iso(NOW - 3_600_000),
    });
    await put(db, '5', { itemState: 'active', step: 'refresh', status: 'idle', changedAt: iso(NOW - 2 * DAY) });
    await addKeywordsUseCase(
      db,
      addKeywordsSchema.parse({ keywords: [{ keyword: 'áo', group: 'g', priority: 0 }] }),
      NOW,
    );
    await setUsage(db, 12_345);

    const o = await getOverviewUseCase(db, BUDGET, NOW);
    expect(o.agents.map((a) => [a.name, a.online])).toEqual([
      ['mac', true],
      ['cũ', false],
    ]);
    expect(o.items).toEqual(
      expect.arrayContaining([
        { itemState: 'candidate', step: 'pdp', status: 'ready', n: 2 },
        { itemState: 'candidate', step: 'pdp', status: 'leased', n: 1 },
        { itemState: 'candidate', step: 'render', status: 'failed', n: 1 },
        { itemState: 'active', step: 'refresh', status: 'idle', n: 2 },
      ]),
    );
    expect(o.changedToday).toBe(1);
    expect(o.nextRefreshAt).toBe(iso(NOW + 3 * DAY));
    expect(o.keywords).toEqual({ total: 1, waiting: 1, nextDueAt: null });
    expect(o.errors).toEqual([
      { itemId: '3', step: 'render', status: 'failed', lastError: 'codex drew nothing', updatedAt: iso(NOW - MIN) },
    ]);
    expect(o.budget).toMatchObject({ soft: BUDGET.soft, rowsWritten: 12_345, state: 'ok' });
    await close();
  });
});
