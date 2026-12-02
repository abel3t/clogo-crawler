import { eq } from 'drizzle-orm';
import type { Db } from '#/db/client.ts';
import { Usage } from '#/db/schema.ts';

export const usageRepository = {
  async find(db: Db, day: string) {
    return (await db.select().from(Usage).where(eq(Usage.day, day)).limit(1))[0] ?? null;
  },

  async save(db: Db, row: typeof Usage.$inferInsert) {
    await db
      .insert(Usage)
      .values(row)
      .onConflictDoUpdate({
        target: Usage.day,
        set: { rowsRead: row.rowsRead, rowsWritten: row.rowsWritten, checkedAt: row.checkedAt },
      });
  },
};
