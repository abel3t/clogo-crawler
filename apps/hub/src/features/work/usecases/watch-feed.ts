import type { Db } from '#/db/client.ts';
import type { FeedEntry, FeedLookup } from '#/platform/accesstrade.ts';
import { feedChange } from '../flow.ts';
import { workRepository } from '../repository.ts';
import { FEED_IDS_PER_REQUEST, FEED_WATCH } from '../schema.ts';

// Cron: the products the app shows, checked against the AccessTrade feed a slice per run, so each is checked about
// once a day without a TikTok page: out of the affiliate programme (its link would stop earning) or sold out → hidden;
// back in stock → its page is opened to see which sizes; a new commission is kept. The walk resumes where the last run
// stopped (checkpoint `feed-watch`), and a new pass starts at most every FEED_WATCH.passMs. Prices are never taken from
// the feed: it has the shop's list price, not what a buyer pays on TikTok.
export async function watchFeedUseCase(db: Db, lookup: FeedLookup, now = Date.now()) {
  const at = new Date(now).toISOString();
  const saved = JSON.parse((await workRepository.checkpoint(db, 'feed-watch')) ?? '{}') as {
    after?: string;
    passAt?: string;
    done?: boolean;
  };
  let after = saved.after ?? '';
  let passAt = saved.passAt ?? at;
  if (saved.done) {
    // A pass ended: the next waits until a day after the last began.
    if (saved.passAt && now - Date.parse(saved.passAt) < FEED_WATCH.passMs) return { checked: 0, changed: 0 };
    after = '';
    passAt = at;
  }
  const rows = await workRepository.shownAfter(db, after, FEED_WATCH.batch);
  let changed = 0;
  let checked = 0;
  for (let i = 0; i < rows.length; i += FEED_IDS_PER_REQUEST) {
    const part = rows.slice(i, i + FEED_IDS_PER_REQUEST);
    let feed: Map<string, FeedEntry>;
    try {
      feed = await lookup(part.map((r) => r.itemId));
    } catch (err) {
      // 429 or down: this slice again next run.
      await workRepository.saveCheckpoint(db, 'feed-watch', JSON.stringify({ after, passAt, done: false }), at);
      return { checked, changed, error: String(err) };
    }
    // One feed request never mixes regions; each region is its own run of the key order.
    const groups = new Map<
      string,
      { left: string[]; soldOut: string[]; back: string[]; rates: { itemId: string; rate: number }[] }
    >();
    for (const row of part) {
      const entry = feed.get(row.itemId);
      const change = feedChange(row, entry);
      if (!change) continue;
      const g = groups.get(`${row.region}|${row.marketplace}`) ?? { left: [], soldOut: [], back: [], rates: [] };
      if (change === 'left') g.left.push(row.itemId);
      else if (change === 'sold_out') g.soldOut.push(row.itemId);
      else if (change === 'back') g.back.push(row.itemId);
      else g.rates.push({ itemId: row.itemId, rate: entry?.rate ?? 0 });
      groups.set(`${row.region}|${row.marketplace}`, g);
      changed++;
    }
    const recheck = new Date(now + FEED_WATCH.recheckMs).toISOString();
    for (const [k, g] of groups) {
      const [region = '', marketplace = ''] = k.split('|');
      await workRepository.applyFeed(db, region, marketplace, g, recheck, at);
    }
    checked += part.length;
    const last = part.at(-1);
    if (last) after = `${last.region}|${last.marketplace}|${last.itemId}`;
  }
  // Fewer than a full slice: the end of the shown products, this pass is done.
  const done = rows.length < FEED_WATCH.batch;
  await workRepository.saveCheckpoint(db, 'feed-watch', JSON.stringify({ after: done ? '' : after, passAt, done }), at);
  return { checked, changed };
}
