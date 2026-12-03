import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db } from '#/db/client.ts';
import { CrawlItems, type ItemState } from '#/db/schema.ts';

export type ItemKey = { region: string; marketplace: string; itemId: string };

// JSON columns come back as text from a raw statement.
export type ExportRow = ItemKey & {
  url: string;
  itemState: ItemState;
  rejectReason: string | null;
  facts: string | null;
  commissionRate: number | null;
  dataHash: string | null;
  files: string | null;
  takenVersion: string | null;
  coloursLeft: string | null;
  style: string | null;
  changedAt: string;
};

const byKey = (k: ItemKey) =>
  and(eq(CrawlItems.region, k.region), eq(CrawlItems.marketplace, k.marketplace), eq(CrawlItems.itemId, k.itemId));

export const exportRepository = {
  // The next page of changes after `after` (changedAt, then the key, as the index orders them): reads only its rows.
  async page(db: Db, after: [string, string, string, string] | null, limit: number): Promise<ExportRow[]> {
    const from = after
      ? sql`AND (changedAt, region, marketplace, itemId) > (${after[0]}, ${after[1]}, ${after[2]}, ${after[3]})`
      : sql``;
    return db.all<ExportRow>(sql`
      SELECT region, marketplace, itemId, url, itemState, rejectReason, facts, commissionRate, dataHash,
             files, takenVersion, coloursLeft, style, changedAt
      FROM CrawlItems INDEXED BY CrawlItems_changedAt_idx
      WHERE changedAt IS NOT NULL ${from}
      ORDER BY changedAt, region, marketplace, itemId
      LIMIT ${limit}`);
  },

  async files(db: Db, key: ItemKey) {
    const [row] = await db
      .select({ files: CrawlItems.files, takenVersion: CrawlItems.takenVersion })
      .from(CrawlItems)
      .where(byKey(key))
      .limit(1);
    return row ?? null;
  },

  // Once per set: a second report of the same set writes nothing.
  async markTaken(db: Db, key: ItemKey, version: string, at: string) {
    const rows = await db
      .update(CrawlItems)
      .set({ takenVersion: version, updatedAt: at })
      .where(and(byKey(key), or(isNull(CrawlItems.takenVersion), ne(CrawlItems.takenVersion, version))))
      .returning({ itemId: CrawlItems.itemId });
    return rows.length > 0;
  },
};
