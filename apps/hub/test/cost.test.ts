// What the hub costs in D1 rows, measured on local D1 (the counts the free plan's caps use: 100,000 rows written and
// 5 million read a day, the whole account). A change that makes a step dearer fails here; raise a budget only on
// purpose, and update docs/design.md §7.
import { describe, expect, it } from 'vitest';
import { addKeywordsSchema, addKeywordsUseCase } from '../src/features/work/usecases/add-keywords.ts';
import { wakeDueWorkUseCase } from '../src/features/work/usecases/wake-due-work.ts';
import { openTestDb } from './db.ts';
import { card, connectAgent, DAY, done, goodPage, imagesOk, lease, leaseOne, NOW } from './work.ts';

describe('chi phí D1 mỗi bước', () => {
  it('đo số dòng đọc/ghi của từng bước và cả vòng đời một sản phẩm', async () => {
    const { db, meter, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addKeywordsUseCase(
      db,
      addKeywordsSchema.parse({ keywords: [{ keyword: 'áo len', group: 'thu đông' }] }),
      NOW,
    );
    // Many products waiting, so the lease's index walk is measured on a realistic queue.
    const search = await leaseOne(db, a, 'search');
    await done(db, a, search, { items: Array.from({ length: 60 }, (_, i) => card(String(600_000 + i))) });

    const cost: Record<string, { read: number; written: number }> = {};
    const measure = async (label: string, run: () => Promise<unknown>) => {
      meter.reset();
      await run();
      cost[label] = { read: meter.read, written: meter.written };
    };

    // An idle agent asking (its last-seen was written under a minute ago).
    await measure('lease, nothing to do', () => lease(db, a, 'render', 1, NOW + 1000));
    for (const [kind, result] of [
      ['pdp', goodPage()],
      ['images', imagesOk],
      ['render', { ok: true }],
      ['tryon', { ok: true }],
    ] as const) {
      const at = NOW + 2000;
      let task = null as Awaited<ReturnType<typeof leaseOne>> | null;
      await measure(`lease ${kind}`, async () => {
        task = await leaseOne(db, a, kind, at);
      });
      await measure(`done ${kind}`, () => (task ? done(db, a, task, result, at) : Promise.resolve()));
    }
    // The keyword (resting 3 days) wakes first, unmeasured, so the wake below is the product's refresh alone.
    await wakeDueWorkUseCase(db, NOW + 4 * DAY, false);
    await measure('cron wake (1 due)', () => wakeDueWorkUseCase(db, NOW + 7 * DAY + 5000, false));
    await measure('cron hourly sweep', () => wakeDueWorkUseCase(db, NOW + 7 * DAY + 6000, true));
    let refresh = null as Awaited<ReturnType<typeof leaseOne>> | null;
    await measure('lease refresh', async () => {
      refresh = await leaseOne(db, a, 'refresh', NOW + 7 * DAY + 5000);
    });
    await measure('done refresh (unchanged)', () =>
      refresh ? done(db, a, refresh, goodPage(), NOW + 7 * DAY + 5000) : Promise.resolve(),
    );
    await measure('search done (60 new cards)', async () => {
      await addKeywordsUseCase(db, addKeywordsSchema.parse({ keywords: [{ keyword: 'quần', group: 'x' }] }), NOW);
      const t = await leaseOne(db, a, 'search', NOW + DAY);
      await done(db, a, t, { items: Array.from({ length: 60 }, (_, i) => card(String(700_000 + i))) }, NOW + DAY);
    });

    console.table(cost);
    const sum = (labels: string[]) => labels.reduce((n, l) => n + (cost[l]?.written ?? 0), 0);
    const pipeline = sum(['pdp', 'images', 'render', 'tryon'].flatMap((k) => [`lease ${k}`, `done ${k}`]));
    const refreshCycle = sum(['cron wake (1 due)', 'lease refresh', 'done refresh (unchanged)']);
    console.log({ pipeline, refreshCycle });

    // Budgets: rows written.
    expect(cost['lease, nothing to do']?.written).toBe(0);
    expect(pipeline).toBeLessThanOrEqual(PIPELINE_BUDGET);
    expect(refreshCycle).toBeLessThanOrEqual(REFRESH_BUDGET);
    for (const [label, c] of Object.entries(cost)) {
      // No step scans the queue: reads stay small however many products wait.
      if (!label.startsWith('search done') && label !== 'cron hourly sweep') {
        expect(c.read, label).toBeLessThanOrEqual(READ_BUDGET);
      }
    }
    await close();
  });
});

// Measured 2026-12-01: each step is 2 rows to lease (the row, its work-index entry) and 2 to hand back; a refresh
// cycle adds the cron's wake (2) and, a day later, the agent's last-seen (1). 2026-12-02: +1 when the product reaches
// the app and +1 a refresh, the export's index entry (CrawlItems.changedAt), so the backend can pull what changed.
// 2026-12-02: −4, the appeal step gone (protocol 2); a refresh is due a week later, not a day.
const PIPELINE_BUDGET = 17;
const REFRESH_BUDGET = 8;
// Per call, however long the queue: the index walk stops at LIMIT.
const READ_BUDGET = 12;
