import type { AgentKind } from '@clogo-crawler/protocol';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db } from '#/db/client.ts';
import { Checkpoints, CrawlItems, type ItemState, Keywords, type Step } from '#/db/schema.ts';
import type { ItemRow, ItemSet, KeywordSet } from './flow.ts';
import { MAX_ATTEMPTS, type WorkKey } from './schema.ts';

// The work columns are the same in both tables; Keywords is typed as CrawlItems where only they are used.
function target(key: WorkKey): { t: typeof CrawlItems; where: SQL | undefined } {
  if (key.table === 'item') {
    const t = CrawlItems;
    return {
      t,
      where: and(eq(t.region, key.region), eq(t.marketplace, key.marketplace), eq(t.itemId, key.itemId)),
    };
  }
  const k = Keywords;
  return {
    t: k as unknown as typeof CrawlItems,
    where: and(eq(k.region, key.region), eq(k.marketplace, key.marketplace), eq(k.keyword, key.keyword)),
  };
}

// A product as the admin page's list shows it (listItems).
export type ListedItem = {
  region: string;
  marketplace: string;
  itemId: string;
  url: string;
  itemState: ItemState;
  step: Step;
  status: string;
  rejectReason: string | null;
  lastError: string | null;
  facts: string | null;
  commissionRate: number | null;
  files: string | null;
  updatedAt: string;
  changedAt: string | null;
};

const TABLE = { item: 'CrawlItems', keyword: 'Keywords' } as const;
type Table = keyof typeof TABLE;
const workIndex = (table: Table) => sql.raw(`${TABLE[table]} INDEXED BY ${TABLE[table]}_step_priority_notBefore_idx`);

// D1 allows 100 bound parameters a statement; a new item binds up to 19.
const INSERT_CHUNK = 5;

type GateRow = ItemRow & { region: string; marketplace: string; itemId: string };

type ShownRow = {
  region: string;
  marketplace: string;
  itemId: string;
  itemState: ItemState;
  commissionRate: number | null;
};

type LeasedRow = {
  region: string;
  marketplace: string;
  id: string;
  url: string | null;
  // JSON text (name → path), for products.
  files: string | null;
  dataHash: string | null;
};

export const workRepository = {
  // One statement picks and takes the rows, so two agents leasing at once never get the same one; a lease that ran
  // out is taken again like a ready row. Reads only the work index's entries for the step.
  async lease(
    db: Db,
    a: {
      table: Table;
      step: AgentKind;
      limit: number;
      minPriority: number;
      agentId: string;
      secret: string;
      now: string;
      until: string;
    },
  ): Promise<LeasedRow[]> {
    const name = sql.raw(TABLE[a.table]);
    const cols = sql.raw(
      a.table === 'item'
        ? 'region, marketplace, itemId AS id, url, files, dataHash'
        : 'region, marketplace, keyword AS id, NULL AS url, NULL AS files, NULL AS dataHash',
    );
    return db.all<LeasedRow>(sql`
      UPDATE ${name}
      SET status = 'leased', agentId = ${a.agentId}, leaseToken = ${a.secret}, leaseUntil = ${a.until},
          attempts = attempts + 1, updatedAt = ${a.now}
      WHERE rowid IN (
        SELECT rowid FROM ${workIndex(a.table)}
        WHERE step = ${a.step} AND status IN ('ready', 'leased') AND priority >= ${a.minPriority}
          AND notBefore <= ${a.now} AND attempts < ${MAX_ATTEMPTS} AND (status = 'ready' OR leaseUntil < ${a.now})
        ORDER BY priority DESC, notBefore
        LIMIT ${a.limit})
      RETURNING ${cols}`);
  },

  async findLeasedItem(db: Db, key: Extract<WorkKey, { table: 'item' }>, secret: string, agentId: string) {
    const { t, where } = target(key);
    const rows = await db
      .select({
        step: t.step,
        itemState: t.itemState,
        rejections: t.rejections,
        removedChecks: t.removedChecks,
        imageHash: t.imageHash,
        priority: t.priority,
        attempts: t.attempts,
        files: t.files,
        facts: t.facts,
        commissionRate: t.commissionRate,
        leaseUntil: t.leaseUntil,
      })
      .from(t)
      .where(and(where, eq(t.leaseToken, secret), eq(t.agentId, agentId), eq(t.status, 'leased')))
      .limit(1);
    return rows[0] ?? null;
  },

  // The files the row names now, whoever holds it.
  async itemFiles(db: Db, key: Extract<WorkKey, { table: 'item' }>) {
    const { t, where } = target(key);
    const [row] = await db.select({ files: t.files }).from(t).where(where).limit(1);
    return row?.files ?? null;
  },

  async findLeasedKeyword(db: Db, key: Extract<WorkKey, { table: 'keyword' }>, secret: string, agentId: string) {
    const k = Keywords;
    const rows = await db
      .select({ step: k.step, priority: k.priority, attempts: k.attempts })
      .from(k)
      .where(
        and(
          eq(k.region, key.region),
          eq(k.marketplace, key.marketplace),
          eq(k.keyword, key.keyword),
          eq(k.leaseToken, secret),
          eq(k.agentId, agentId),
          eq(k.status, 'leased'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async extendLease(db: Db, key: WorkKey, secret: string, agentId: string, until: string, now: string) {
    const { t, where } = target(key);
    const rows = await db
      .update(t)
      .set({ leaseUntil: until, updatedAt: now })
      .where(and(where, eq(t.leaseToken, secret), eq(t.agentId, agentId), eq(t.status, 'leased')))
      .returning({ leaseUntil: t.leaseUntil });
    return rows[0]?.leaseUntil ?? null;
  },

  // Ends the lease held with this secret and writes `set` in the same update; `uncount`: the attempt does not
  // count. False when the secret no longer holds it (it ran out and another agent has it, or it was already ended).
  async endLease(
    db: Db,
    key: WorkKey,
    secret: string,
    agentId: string,
    set: ItemSet | KeywordSet,
    now: string,
    uncount = false,
  ) {
    const { t, where } = target(key);
    const rows = await db
      .update(t)
      .set({
        ...(set as ItemSet),
        leaseToken: null,
        leaseUntil: null,
        updatedAt: now,
        ...(uncount ? { attempts: sql`${t.attempts} - 1` } : {}),
      })
      .where(and(where, eq(t.leaseToken, secret), eq(t.agentId, agentId), eq(t.status, 'leased')))
      .returning({ step: t.step });
    return rows.length > 0;
  },

  // A search's finds that pass on their card. New ones are inserted; a known product is left as it is, except one kept
  // from before as turned down on its card (search turns none down for keeps now), which is looked at again now. One
  // rejected for what its page or pictures showed (out of scope, no size chart) keeps its own recheck date: a better
  // card does not change that, and opening it again would only spend a page.
  async insertFound(db: Db, wanted: (typeof CrawlItems.$inferInsert)[], now: string, wakeStep: Step) {
    const t = CrawlItems;
    for (let i = 0; i < wanted.length; i += INSERT_CHUNK) {
      await db
        .insert(t)
        .values(wanted.slice(i, i + INSERT_CHUNK))
        .onConflictDoUpdate({
          target: [t.region, t.marketplace, t.itemId],
          set: {
            step: wakeStep,
            status: 'ready',
            notBefore: now,
            nextDueAt: null,
            attempts: 0,
            priority: sql`excluded.priority`,
            updatedAt: now,
          },
          setWhere: sql`${t.itemState} = 'rejected' AND ${t.status} = 'idle' AND ${t.rejectReason} LIKE 'search:%'`,
        });
    }
  },

  // The products the app shows among these ids, with their numbers: a search's cards update them (fromSearchCard).
  async shownFacts(db: Db, region: string, marketplace: string, itemIds: string[]) {
    const t = CrawlItems;
    const out: { itemId: string; facts: Record<string, unknown> | null }[] = [];
    for (let i = 0; i < itemIds.length; i += 90) {
      out.push(
        ...(await db
          .select({ itemId: t.itemId, facts: t.facts })
          .from(t)
          .where(
            and(
              eq(t.region, region),
              eq(t.marketplace, marketplace),
              inArray(t.itemId, itemIds.slice(i, i + 90)),
              inArray(t.itemState, ['active', 'out_of_stock']),
            ),
          )),
      );
    }
    return out;
  },

  // New numbers for shown products; `changedAt` so the backend pulls them. One statement for up to 32 (3 bound values
  // each, under D1's 100), not one per product: a Worker on the free plan has 50 D1 queries a request.
  async updateFacts(
    db: Db,
    region: string,
    marketplace: string,
    rows: { itemId: string; facts: Record<string, unknown> }[],
    at: string,
  ) {
    for (let i = 0; i < rows.length; i += 32) {
      const part = rows.slice(i, i + 32);
      const cases = sql.join(
        part.map((r) => sql`WHEN ${r.itemId} THEN ${JSON.stringify(r.facts)}`),
        sql` `,
      );
      const ids = sql.join(
        part.map((r) => sql`${r.itemId}`),
        sql`, `,
      );
      await db.run(sql`UPDATE CrawlItems SET facts = CASE itemId ${cases} END, changedAt = ${at}, updatedAt = ${at}
        WHERE region = ${region} AND marketplace = ${marketplace} AND itemId IN (${ids})`);
    }
  },

  // Shown products after `after` in key order ("region|marketplace|itemId", '' from the start): the feed watch walks
  // them a slice per cron run, on the primary key, with no index of its own.
  async shownAfter(db: Db, after: string, limit: number): Promise<ShownRow[]> {
    const [region = '', marketplace = '', itemId = ''] = after.split('|');
    return db.all<ShownRow>(sql`
      SELECT region, marketplace, itemId, itemState, commissionRate FROM CrawlItems
      WHERE (region, marketplace, itemId) > (${region}, ${marketplace}, ${itemId})
        AND itemState IN ('active', 'out_of_stock')
      ORDER BY region, marketplace, itemId
      LIMIT ${limit}`);
  },

  // What the feed watch found, one statement per kind of change (a cron run has few D1 queries to spend), none for a
  // product being worked on right now (its lease's end decides). `left`: out of the affiliate programme, hidden and
  // checked at the gate again in `recheck`; `sold_out` hidden until a page shows a size back; `back`: its page is
  // opened now; `rates`: new commissions.
  async applyFeed(
    db: Db,
    region: string,
    marketplace: string,
    c: { left: string[]; soldOut: string[]; back: string[]; rates: { itemId: string; rate: number }[] },
    recheck: string,
    at: string,
  ) {
    const inIds = (ids: string[]) =>
      sql`region = ${region} AND marketplace = ${marketplace} AND status != 'leased' AND itemId IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`;
    if (c.left.length)
      await db.run(sql`UPDATE CrawlItems SET itemState = 'rejected', rejectReason = 'gate:left_feed',
        rejections = rejections + 1, step = 'gate', status = 'idle', nextDueAt = ${recheck}, attempts = 0,
        lastError = NULL, changedAt = ${at}, updatedAt = ${at} WHERE ${inIds(c.left)}`);
    if (c.soldOut.length)
      await db.run(sql`UPDATE CrawlItems SET itemState = 'out_of_stock', changedAt = ${at}, updatedAt = ${at}
        WHERE ${inIds(c.soldOut)}`);
    if (c.back.length)
      await db.run(sql`UPDATE CrawlItems SET nextDueAt = ${at}, updatedAt = ${at}
        WHERE status = 'idle' AND ${inIds(c.back)}`);
    for (let i = 0; i < c.rates.length; i += 30) {
      const part = c.rates.slice(i, i + 30);
      const cases = sql.join(
        part.map((r) => sql`WHEN ${r.itemId} THEN ${r.rate}`),
        sql` `,
      );
      await db.run(sql`UPDATE CrawlItems SET commissionRate = CASE itemId ${cases} END, changedAt = ${at},
        updatedAt = ${at} WHERE ${inIds(part.map((r) => r.itemId))}`);
    }
  },

  // Products waiting for a person since before `before` that still hold big working files (tidy-review.ts).
  async reviewFilesBefore(db: Db, before: string, limit: number) {
    const t = CrawlItems;
    return db
      .select({ region: t.region, marketplace: t.marketplace, itemId: t.itemId, files: t.files })
      .from(t)
      .where(
        and(
          eq(t.itemState, 'needs_review'),
          sql`${t.updatedAt} < ${before}`,
          sql`(${t.files} LIKE '%images.tgz%' OR ${t.files} LIKE '%review.tgz%' OR ${t.files} LIKE '%drawings.tgz%')`,
        ),
      )
      .limit(limit);
  },

  // New file lists for several products in one statement (a CASE), still waiting for a person when written.
  async setFiles(
    db: Db,
    rows: { region: string; marketplace: string; itemId: string; keep: Record<string, string> }[],
    at: string,
  ) {
    for (let i = 0; i < rows.length; i += 30) {
      const part = rows.slice(i, i + 30);
      const cases = sql.join(
        part.map((r) => sql`WHEN ${`${r.region}|${r.marketplace}|${r.itemId}`} THEN ${JSON.stringify(r.keep)}`),
        sql` `,
      );
      const keys = sql.join(
        part.map((r) => sql`${`${r.region}|${r.marketplace}|${r.itemId}`}`),
        sql`, `,
      );
      await db.run(sql`UPDATE CrawlItems SET files = CASE region || '|' || marketplace || '|' || itemId ${cases} END,
        updatedAt = ${at} WHERE itemState = 'needs_review' AND region || '|' || marketplace || '|' || itemId IN (${keys})`);
    }
  },

  async insertKeywords(db: Db, rows: (typeof Keywords.$inferInsert)[]) {
    let added = 0;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const done = await db
        .insert(Keywords)
        .values(rows.slice(i, i + INSERT_CHUNK))
        .onConflictDoNothing()
        .returning({ keyword: Keywords.keyword });
      added += done.length;
    }
    return added;
  },

  // New keywords inserted; a known one only when its group or priority changed (no row written otherwise).
  async checkpoint(db: Db, name: string) {
    const [row] = await db.select({ value: Checkpoints.value }).from(Checkpoints).where(eq(Checkpoints.name, name));
    return row?.value ?? null;
  },

  async saveCheckpoint(db: Db, name: string, value: string, at: string) {
    await db
      .insert(Checkpoints)
      .values({ name, value, updatedAt: at })
      .onConflictDoUpdate({
        target: Checkpoints.name,
        set: { value, updatedAt: at },
        // The same checkpoint again (a forced sync with nothing new) writes nothing.
        setWhere: sql`${Checkpoints.value} != excluded.value`,
      });
  },

  async upsertKeywords(db: Db, rows: (typeof Keywords.$inferInsert)[]) {
    const k = Keywords;
    let written = 0;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const done = await db
        .insert(k)
        .values(rows.slice(i, i + INSERT_CHUNK))
        .onConflictDoUpdate({
          target: [k.region, k.marketplace, k.keyword],
          // Into [bỏ]: idle and never due (a lease running keeps going). Out of it: ready again.
          set: {
            keywordGroup: sql`excluded.keywordGroup`,
            priority: sql`excluded.priority`,
            updatedAt: sql`excluded.updatedAt`,
            status: sql`CASE WHEN ${k.status} = 'leased' THEN ${k.status} WHEN excluded.status = 'idle' THEN 'idle'
              WHEN ${k.status} = 'idle' AND ${k.nextDueAt} IS NULL THEN 'ready' ELSE ${k.status} END`,
            nextDueAt: sql`CASE WHEN excluded.status = 'idle' AND ${k.status} != 'leased' THEN NULL
              ELSE ${k.nextDueAt} END`,
            notBefore: sql`CASE WHEN ${k.status} = 'idle' AND ${k.nextDueAt} IS NULL THEN excluded.notBefore
              ELSE ${k.notBefore} END`,
          },
          setWhere: sql`${k.keywordGroup} != excluded.keywordGroup OR ${k.priority} != excluded.priority`,
        })
        .returning({ keyword: k.keyword });
      written += done.length;
    }
    return { changed: written };
  },

  async keywordPriorities(db: Db, region: string, marketplace: string) {
    const k = Keywords;
    return db
      .select({ keyword: k.keyword, priority: k.priority })
      .from(k)
      .where(and(eq(k.region, region), eq(k.marketplace, marketplace)));
  },

  // Products `keywords` found that wait for their first page, moved by `delta` with their keyword (a group comes
  // into season, goes out, or the file moves a keyword to another group). Past the page step a product goes by what
  // it is worth (flow.ts drawPriority), not by its keyword.
  async shiftFoundBy(db: Db, region: string, marketplace: string, keywords: string[], delta: number, now: string) {
    const t = CrawlItems;
    let moved = 0;
    for (let i = 0; i < keywords.length; i += 90) {
      const done = await db
        .update(t)
        .set({ priority: sql`max(0, ${t.priority} + ${delta})`, updatedAt: now })
        .where(
          and(
            eq(t.region, region),
            eq(t.marketplace, marketplace),
            inArray(t.keyword, keywords.slice(i, i + 90)),
            eq(t.itemState, 'candidate'),
            inArray(t.step, ['gate', 'pdp']),
          ),
        )
        .returning({ itemId: t.itemId });
      moved += done.length;
    }
    return moved;
  },

  // Products `keywords` found that wait for their first page (at the AccessTrade gate or the page step): turned down
  // for good, as a keyword taken off the list (keywords.txt [bỏ]). Products already crawled go by their own rules.
  async dropFoundBy(db: Db, region: string, marketplace: string, keywords: string[], now: string) {
    const t = CrawlItems;
    let dropped = 0;
    // D1 takes at most 100 parameters a statement.
    for (let i = 0; i < keywords.length; i += 90) {
      const done = await db
        .update(t)
        .set({
          itemState: 'rejected',
          rejectReason: 'keyword',
          status: 'idle',
          nextDueAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(t.region, region),
            eq(t.marketplace, marketplace),
            inArray(t.keyword, keywords.slice(i, i + 90)),
            eq(t.itemState, 'candidate'),
            inArray(t.step, ['gate', 'pdp']),
            eq(t.status, 'ready'),
          ),
        )
        .returning({ itemId: t.itemId });
      dropped += done.length;
    }
    return dropped;
  },

  async insertItems(db: Db, rows: (typeof CrawlItems.$inferInsert)[]) {
    let added = 0;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const done = await db
        .insert(CrawlItems)
        .values(rows.slice(i, i + INSERT_CHUNK))
        .onConflictDoNothing()
        .returning({ itemId: CrawlItems.itemId });
      added += done.length;
    }
    return added;
  },

  // Products waiting at the AccessTrade gate, best first; reads the work index only.
  async gateReady(db: Db, limit: number): Promise<GateRow[]> {
    return db.all<GateRow>(sql`
      SELECT region, marketplace, itemId, step, itemState, rejections, removedChecks, imageHash, priority
      FROM ${workIndex('item')}
      WHERE step = 'gate' AND status IN ('ready', 'leased') AND status = 'ready'
      ORDER BY priority DESC, notBefore
      LIMIT ${limit}`);
  },

  // The gate's verdicts, written only for products still waiting there: one statement per distinct verdict (the
  // commission, which differs by product, set by a CASE), not one per product, a cron run having few D1 queries.
  // Returns how many were written.
  async endGates(db: Db, verdicts: { row: GateRow; set: ItemSet }[], now: string) {
    const t = CrawlItems;
    const groups = new Map<string, { row: GateRow; set: ItemSet }[]>();
    for (const v of verdicts) {
      const { commissionRate: _c, ...common } = v.set;
      const k = JSON.stringify([v.row.region, v.row.marketplace, common]);
      groups.set(k, [...(groups.get(k) ?? []), v]);
    }
    let written = 0;
    for (const group of groups.values()) {
      for (let i = 0; i < group.length; i += 40) {
        const part = group.slice(i, i + 40);
        const first = part[0] as { row: GateRow; set: ItemSet };
        const { commissionRate, ...common } = first.set;
        const rate =
          commissionRate === undefined
            ? {}
            : {
                commissionRate: sql`CASE itemId ${sql.join(
                  part.map((v) => sql`WHEN ${v.row.itemId} THEN ${v.set.commissionRate ?? null}`),
                  sql` `,
                )} END`,
              };
        const done = await db
          .update(t)
          .set({ ...common, ...rate, updatedAt: now })
          .where(
            and(
              eq(t.region, first.row.region),
              eq(t.marketplace, first.row.marketplace),
              inArray(
                t.itemId,
                part.map((v) => v.row.itemId),
              ),
              eq(t.step, 'gate'),
              eq(t.status, 'ready'),
            ),
          )
          .returning({ itemId: t.itemId });
        written += done.length;
      }
    }
    return written;
  },

  // Idle rows whose time has come are ready again, at most `limit` a call (the cron runs every few minutes). What the
  // app shows is refreshed first.
  async wakeDue(db: Db, table: Table, now: string, limit: number) {
    const name = sql.raw(TABLE[table]);
    const priority = sql.raw(
      table === 'item' ? "CASE WHEN itemState IN ('active', 'out_of_stock') THEN 1000 ELSE priority END" : 'priority',
    );
    const rows = await db.all(sql`
      UPDATE ${name}
      SET status = 'ready', notBefore = nextDueAt, nextDueAt = NULL, attempts = 0, priority = ${priority},
          updatedAt = ${now}
      WHERE rowid IN (
        SELECT rowid FROM ${sql.raw(`${TABLE[table]} INDEXED BY ${TABLE[table]}_nextDueAt_idx`)}
        WHERE status = 'idle' AND nextDueAt <= ${now}
        ORDER BY nextDueAt
        LIMIT ${limit})
      RETURNING step`);
    return rows.length;
  },

  // Leases that ran out on their last attempt: nobody may take them again, so they would sit `leased` for ever.
  async failExpired(db: Db, table: Table, now: string) {
    const rows = await db.all(sql`
      UPDATE ${sql.raw(TABLE[table])}
      SET status = 'failed', lastError = 'lease ran out on the last attempt', leaseToken = NULL, updatedAt = ${now}
      WHERE rowid IN (
        SELECT rowid FROM ${workIndex(table)}
        WHERE status IN ('ready', 'leased') AND status = 'leased' AND leaseUntil < ${now}
          AND attempts >= ${MAX_ATTEMPTS})
      RETURNING step`);
    return rows.length;
  },

  // Rows with work, by step and status; reads the work index only.
  // The admin page (usecases/get-overview.ts). The products by state, step and status: one pass over the table, a few
  // thousand rows read per look.
  async itemCounts(db: Db) {
    return db.all<{ itemState: ItemState; step: Step; status: string; n: number }>(sql`
      SELECT itemState, step, status, count(*) AS n FROM CrawlItems GROUP BY itemState, step, status`);
  },

  async keywordSummary(db: Db) {
    const [row] = await db.all<{ total: number; waiting: number | null; nextDueAt: string | null }>(sql`
      SELECT count(*) AS total, sum(status IN ('ready', 'leased')) AS waiting,
        min(CASE WHEN status = 'idle' THEN nextDueAt END) AS nextDueAt
      FROM Keywords`);
    return { total: row?.total ?? 0, waiting: row?.waiting ?? 0, nextDueAt: row?.nextDueAt ?? null };
  },

  // What the app shows that changed since `since` (its export index).
  async changedSince(db: Db, since: string) {
    const [row] = await db.all<{ n: number }>(sql`
      SELECT count(*) AS n FROM CrawlItems WHERE changedAt IS NOT NULL AND changedAt >= ${since}`);
    return row?.n ?? 0;
  },

  // The next refresh of a shown product.
  async nextRefreshAt(db: Db) {
    const [row] = await db.all<{ at: string | null }>(sql`
      SELECT min(nextDueAt) AS at FROM CrawlItems WHERE status = 'idle' AND itemState IN ('active', 'out_of_stock')`);
    return row?.at ?? null;
  },

  // A task handed back because its agent stopped is no error: it is simply done again.
  async recentErrors(db: Db, limit: number) {
    return db.all<{ itemId: string; step: Step; status: string; lastError: string; updatedAt: string }>(sql`
      SELECT itemId, step, status, lastError, updatedAt FROM CrawlItems
      WHERE lastError IS NOT NULL AND lastError NOT LIKE 'stopped:%' ORDER BY updatedAt DESC LIMIT ${limit}`);
  },

  // The admin page's product list: one state, newest first, from a cursor (updatedAt, itemId) on.
  async listItems(
    db: Db,
    states: ItemState[],
    limit: number,
    after: { at: string; itemId: string } | null,
  ): Promise<ListedItem[]> {
    return db.all<ListedItem>(sql`
      SELECT region, marketplace, itemId, url, itemState, step, status, rejectReason, lastError, facts, commissionRate,
        files, updatedAt, changedAt
      FROM CrawlItems
      WHERE itemState IN (${sql.join(
        states.map((s) => sql`${s}`),
        sql`, `,
      )})
        ${after ? sql`AND (updatedAt, itemId) < (${after.at}, ${after.itemId})` : sql``}
      ORDER BY updatedAt DESC, itemId DESC LIMIT ${limit}`);
  },

  async itemForReview(db: Db, region: string, marketplace: string, itemId: string) {
    const [row] = await db
      .select()
      .from(CrawlItems)
      .where(
        and(eq(CrawlItems.region, region), eq(CrawlItems.marketplace, marketplace), eq(CrawlItems.itemId, itemId)),
      );
    return row ?? null;
  },

  // The person's decision, only on the row as they saw it (unchanged since, and no agent working on it).
  async applyReview(
    db: Db,
    key: { region: string; marketplace: string; itemId: string },
    seenAt: string,
    set: ItemSet,
  ) {
    const rows = await db
      .update(CrawlItems)
      .set(set)
      .where(
        and(
          eq(CrawlItems.region, key.region),
          eq(CrawlItems.marketplace, key.marketplace),
          eq(CrawlItems.itemId, key.itemId),
          eq(CrawlItems.updatedAt, seenAt),
          sql`${CrawlItems.status} <> 'leased'`,
        ),
      )
      .returning({ itemId: CrawlItems.itemId });
    return rows.length > 0;
  },

  async openCounts(db: Db, table: Table) {
    return db.all<{ step: AgentKind; status: 'ready' | 'leased'; n: number }>(sql`
      SELECT step, status, count(*) AS n FROM ${workIndex(table)}
      WHERE status IN ('ready', 'leased')
      GROUP BY step, status`);
  },
};
