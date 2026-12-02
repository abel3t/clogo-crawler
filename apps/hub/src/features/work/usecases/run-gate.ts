import type { Db } from '#/db/client.ts';
import type { FeedEntry, FeedLookup } from '#/platform/accesstrade.ts';
import { afterGate } from '../flow.ts';
import { workRepository } from '../repository.ts';
import { FEED_IDS_PER_REQUEST, GATE_BATCH } from '../schema.ts';

// Cron: products waiting at the gate, checked against the AccessTrade feed 50 at a time. In the feed with a
// commission → their page is crawled; not in it → rejected, checked again later (flow.ts afterGate). The feed failing
// (often 429) ends the run; the rest wait for the next one.
export async function runGateUseCase(db: Db, lookup: FeedLookup, now = Date.now()) {
  const at = new Date(now).toISOString();
  const waiting = await workRepository.gateReady(db, GATE_BATCH);
  let passed = 0;
  let rejected = 0;
  let error: string | null = null;
  for (let i = 0; i < waiting.length; i += FEED_IDS_PER_REQUEST) {
    const batch = waiting.slice(i, i + FEED_IDS_PER_REQUEST);
    let feed: Map<string, FeedEntry>;
    try {
      feed = await lookup(batch.map((r) => r.itemId));
    } catch (err) {
      error = String(err);
      break;
    }
    const verdicts = batch.map((row) => ({ row, set: afterGate(row, feed.get(row.itemId)?.rate ?? null, now) }));
    const pass = verdicts.filter((v) => v.set.step === 'pdp');
    passed += await workRepository.endGates(db, pass, at);
    rejected += await workRepository.endGates(
      db,
      verdicts.filter((v) => v.set.step !== 'pdp'),
      at,
    );
  }
  return { checked: passed + rejected, passed, rejected, error };
}
