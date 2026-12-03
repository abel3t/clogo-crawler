// The hub's own D1 (`crawl-pool-<env>`), apart from the app's catalog: a crawl bug or migration never touches what the
// app serves. Change it here, then `pnpm --filter @clogo-crawler/hub db:generate --name=<what_changed>`.
import { AGENT_KINDS, type AgentKind, NETWORKS, type StyleScore } from '@clogo-crawler/protocol';
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// --- agents -------------------------------------------------------------------------------------------------------

// A machine that does work: connected with the hub's key (HUB_KEY), it then calls with its own token.
export const Agents = sqliteTable('Agents', {
  agentId: text().primaryKey(),
  name: text().notNull(),
  // SHA-256 of the token; the token itself is only ever shown to the agent, once.
  tokenHash: text().notNull().unique(),
  // As the agent last said on a lease.
  kinds: text({ mode: 'json' }).$type<AgentKind[]>().notNull().default(sql`'[]'`),
  network: text({ enum: NETWORKS }),
  version: text(),
  isActive: integer({ mode: 'boolean' }).notNull().default(true),
  createdAt: text().notNull(),
  lastSeenAt: text(),
});

// --- work ---------------------------------------------------------------------------------------------------------
// One row per thing worked on (a keyword, a product), not one per task: a step leased and done is two updates of the
// same row, and nothing piles up. D1 bills every row an update touches plus every index it changes, so the work index
// only holds rows with work (status ready or leased), and idle rows sit in a second index by when they are due.
// Measured on local D1 by the cost test (test/cost.test.ts).

// ready: waiting for an agent · leased: an agent has it · idle: nothing to do until `nextDueAt` (null: never)
// · failed: given up after MAX_ATTEMPTS, needs a person.
export const WORK_STATUSES = ['ready', 'leased', 'idle', 'failed'] as const;

// The steps: the agents' kinds, and `gate` (the AccessTrade feed check) that the hub's cron does itself.
export const STEPS = [...AGENT_KINDS, 'gate'] as const;
export type Step = (typeof STEPS)[number];
export type WorkStatus = (typeof WORK_STATUSES)[number];

const work = {
  // The step to do next (a task kind); kept when idle, as the step the row wakes up to.
  step: text({ enum: STEPS }).notNull(),
  status: text({ enum: WORK_STATUSES }).notNull(),
  // Higher first: refreshing what the app shows, then the season's keywords and Tết badges.
  priority: integer().notNull().default(0),
  notBefore: text().notNull(),
  nextDueAt: text(),
  agentId: text(),
  leaseToken: text(),
  leaseUntil: text(),
  // Leases of the current step so far; a site refusing the agent (captcha) does not count. Reset by each new step.
  attempts: integer().notNull().default(0),
  lastError: text(),
  updatedAt: text().notNull(),
};

// The keywords the hub searches by itself (reference/keywords.txt groups), each resting a few days between searches.
export const Keywords = sqliteTable(
  'Keywords',
  {
    region: text().notNull(),
    marketplace: text().notNull(),
    keyword: text().notNull(),
    // Its group in keywords.txt ("đồ tết", "thu đông"): products it finds start at its priority.
    keywordGroup: text().notNull(),
    ...work,
    createdAt: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.region, t.marketplace, t.keyword] }),
    // priority DESC, as the lease reads it: walks the index in order and stops at LIMIT, no sort of the queue.
    index('Keywords_step_priority_notBefore_idx')
      .on(t.step, sql`priority DESC`, t.notBefore)
      .where(sql`status IN ('ready', 'leased')`),
    index('Keywords_nextDueAt_idx').on(t.nextDueAt).where(sql`status = 'idle'`),
  ],
);

// What a product is to the app (Phú's §4 states, plus the crawl's own): candidate (going through the steps), active,
// out_of_stock, removed (gone 3 checks in a row, kept for its history), rejected (a filter said no; `nextDueAt` says
// when it is looked at again, never for the hopeless ones), needs_review (a person decides).
export const ITEM_STATES = ['candidate', 'active', 'out_of_stock', 'removed', 'rejected', 'needs_review'] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export const CrawlItems = sqliteTable(
  'CrawlItems',
  {
    region: text().notNull(),
    marketplace: text().notNull(),
    itemId: text().notNull(),
    url: text().notNull(),
    itemState: text({ enum: ITEM_STATES }).notNull(),
    // The filter that said no, and how many times in a row: each time it waits longer before the next look.
    rejectReason: text(),
    rejections: integer().notNull().default(0),
    removedChecks: integer().notNull().default(0),
    // The keyword that found it, for its priority and the reports.
    keyword: text(),
    // The last page's numbers (ProductFacts); the page itself is in R2.
    facts: text({ mode: 'json' }).$type<Record<string, unknown>>(),
    dataHash: text(),
    imageHash: text(),
    // The AccessTrade commission (%), from the feed at the gate.
    commissionRate: real(),
    // The files earlier steps stored for it: name (protocol FileName: "page.json", "images.tgz"…) → its path under
    // items/<region>/<marketplace>/<itemId>/ in the FILES bucket. Each lease writes under its own folder, so an agent
    // that lost its lease and uploads late never overwrites the current holder's files; `done` makes them current.
    files: text({ mode: 'json' }).$type<Record<string, string>>(),
    // When what the app shows of it last changed (state, numbers, a new set of pictures): the backend pulls changes in
    // this order (GET /export/items). Null for a product the app never had.
    changedAt: text(),
    // The set of pictures (its lease folder) the backend says it copied: their files are deleted here.
    takenVersion: text(),
    // Colours (variant keys) not drawn yet: before the app has users only the main colour is drawn by the AI
    // (CRAWL_PHASE build), the patterned ones later.
    coloursLeft: text({ mode: 'json' }).$type<string[]>(),
    // The style check's scores (protocol StyleScore) from its last images step; null before one, or from an agent
    // that does not score.
    style: text({ mode: 'json' }).$type<StyleScore>(),
    ...work,
    firstSeenAt: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.region, t.marketplace, t.itemId] }),
    // priority DESC, as the lease reads it: walks the index in order and stops at LIMIT, no sort of the queue.
    index('CrawlItems_step_priority_notBefore_idx')
      .on(t.step, sql`priority DESC`, t.notBefore)
      .where(sql`status IN ('ready', 'leased')`),
    index('CrawlItems_nextDueAt_idx').on(t.nextDueAt).where(sql`status = 'idle'`),
    // The export's order, so a page of changes reads just its rows.
    index('CrawlItems_changedAt_idx')
      .on(t.changedAt, t.region, t.marketplace, t.itemId)
      .where(sql`changedAt IS NOT NULL`),
  ],
);

// What a recurring job last did, so the cron (every 5 minutes) redoes nothing that has not changed: one row per job.
// `keywords`: the keywords file and Vietnamese month it last synced (features/work/usecases/sync-keywords.ts).
export const Checkpoints = sqliteTable('Checkpoints', {
  name: text().primaryKey(),
  value: text().notNull(),
  updatedAt: text().notNull(),
});

// The account's D1 rows for a UTC day (all databases: the app's too), read from Cloudflare's analytics by the cron.
// The hub stops handing out work near the free plan's daily cap, so it can never lock the app out of D1.
export const Usage = sqliteTable('Usage', {
  day: text().primaryKey(),
  rowsRead: integer().notNull(),
  rowsWritten: integer().notNull(),
  checkedAt: text().notNull(),
});
