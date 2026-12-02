import type { AgentKind } from '@clogo-crawler/protocol';

// A lease long enough for a page or a photo step; a drawing (minutes) keeps it with heartbeats.
export const LEASE_MS = 10 * 60_000;
// Leases a step gets before it is given up (`failed`); a site refusing the agent (captcha) does not count.
export const MAX_ATTEMPTS = 5;
// After a failed attempt the step waits before anyone gets it again: 1, 4, 9, 16 minutes.
export const retryDelayMs = (attempts: number) => attempts * attempts * 60_000;

// With nothing to hand out, the agent waits this before asking again (it backs off further by itself).
export const IDLE_MS = 15_000;

// A keyword rests this long between two searches (it finds mostly the same products).
export const KEYWORD_REST_MS = 3 * 86_400_000;

// Refreshing what the app shows goes before everything else (pillar 3), and is all that runs when the daily D1
// budget is nearly spent.
export const REFRESH_PRIORITY = 1000;
// A product with a Tết badge goes ahead of the rest of its keyword's (Phase 1).
export const TET_BADGE_BONUS = 50;

// A shown product's page is opened again after this long: what only the page has (sizes in stock, the pictures, the
// reviews) changes slowly. What changes daily comes without opening it: the price, sold count, stars and reviews from
// every search that shows its card (refreshFromSearch), in stock or not from the AccessTrade feed (watch-feed.ts).
// Every TikTok page opened is a chance of being blocked, and each machine opens at most a few hundred a day.
// In the 14 days before Tết Đinh Mùi (Phú's §4: refreshed more often then), every 3 days.
export const TET = Date.parse('2027-02-06T00:00:00+07:00');
export function refreshDueAt(now: number): string {
  const busy = now < TET && now >= TET - 14 * 86_400_000;
  return new Date(now + (busy ? 3 : 7) * 86_400_000).toISOString();
}

// A task's id says what it is about: "k:<region>:<marketplace>:<keyword>" or "i:<region>:<marketplace>:<itemId>".
// The lease token is "<random>.<taskId>": the hub finds the row by its key and checks the random part.
export type WorkKey =
  | { table: 'keyword'; region: string; marketplace: string; keyword: string }
  | { table: 'item'; region: string; marketplace: string; itemId: string };

export function taskIdOf(k: WorkKey): string {
  return k.table === 'keyword'
    ? `k:${k.region}:${k.marketplace}:${encodeURIComponent(k.keyword)}`
    : `i:${k.region}:${k.marketplace}:${k.itemId}`;
}

// The folder a lease writes its files under: its own, so a late upload from a lost lease lands beside, never over.
export const leaseFolder = (secret: string) => `l${secret.replace(/^ccl_/, '').slice(0, 10)}`;

export function parseLeaseToken(token: string): { key: WorkKey; secret: string } | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const [kind, region, marketplace, id, ...rest] = token.slice(dot + 1).split(':');
  if (!region || !marketplace || !id || rest.length) return null;
  const secret = token.slice(0, dot);
  if (kind === 'k') return { key: { table: 'keyword', region, marketplace, keyword: decodeURIComponent(id) }, secret };
  if (kind === 'i') return { key: { table: 'item', region, marketplace, itemId: id }, secret };
  return null;
}

export const ITEM_STEPS: AgentKind[] = ['pdp', 'refresh', 'images', 'render', 'tryon'];

// A product waiting for a person keeps its working files this long (tidy-review.ts), then these go: most of the storage
// (the cutouts, the drawings that failed their checks). Its page stays.
export const REVIEW_KEEP = {
  ms: 14 * 86_400_000,
  batch: 20,
  names: ['images.tgz', 'images.json', 'review.tgz', 'drawings.tgz'],
} as const;

// The feed watch (watch-feed.ts): shown products checked a cron run (2 requests of 50, every 5 minutes: ~28k a day); a
// pass over all of them at most once a day; a product that left the programme is checked at the gate again after 30
// days (shops join again).
export const FEED_WATCH = { batch: 100, passMs: 20 * 3_600_000, recheckMs: 30 * 86_400_000 } as const;

// Products sent to the AccessTrade feed a cron run: 4 requests of 50 (the feed answers 429 when pushed harder).
export const GATE_BATCH = 200;
export const FEED_IDS_PER_REQUEST = 50;

// What a keyword search may bring back (Phú's max_items_per_keyword).
export const MAX_ITEMS_PER_KEYWORD = 200;
