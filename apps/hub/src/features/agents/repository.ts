import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '#/db/client.ts';
import { Agents } from '#/db/schema.ts';
import type { Agent } from './schema.ts';

const agentColumns = {
  agentId: Agents.agentId,
  name: Agents.name,
  kinds: Agents.kinds,
  network: Agents.network,
  version: Agents.version,
  isActive: Agents.isActive,
  createdAt: Agents.createdAt,
  lastSeenAt: Agents.lastSeenAt,
};

export const agentsRepository = {
  async insertAgent(db: Db, row: typeof Agents.$inferInsert) {
    await db.insert(Agents).values(row);
  },

  async findActiveAgentByTokenHash(db: Db, tokenHash: string): Promise<Agent | null> {
    const rows = await db
      .select(agentColumns)
      .from(Agents)
      .where(and(eq(Agents.tokenHash, tokenHash), eq(Agents.isActive, true)))
      .limit(1);
    return rows[0] ?? null;
  },

  async touchAgent(db: Db, agentId: string, set: Pick<Agent, 'kinds' | 'network' | 'version' | 'lastSeenAt'>) {
    await db.update(Agents).set(set).where(eq(Agents.agentId, agentId));
  },

  async listAgents(db: Db) {
    return db.select(agentColumns).from(Agents).orderBy(desc(Agents.lastSeenAt), desc(Agents.createdAt));
  },

  async deactivateAgent(db: Db, agentId: string) {
    const rows = await db
      .update(Agents)
      .set({ isActive: false })
      .where(eq(Agents.agentId, agentId))
      .returning({ agentId: Agents.agentId });
    return rows.length > 0;
  },
};
