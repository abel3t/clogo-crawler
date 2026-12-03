// Shared steps for the work tests: an agent connected the way a real one is, and short ways to lease and hand back.
import {
  type AgentKind,
  EMBED_MODEL,
  type FailReason,
  type LeasedTask,
  PROTOCOL_VERSION,
} from '@clogo-crawler/protocol';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';
import { CrawlItems, Usage } from '../src/db/schema.ts';
import type { Agent } from '../src/features/agents/schema.ts';
import { authenticateAgentUseCase } from '../src/features/agents/usecases/authenticate-agent.ts';
import { connectAgentUseCase } from '../src/features/agents/usecases/connect-agent.ts';
import { completeWorkUseCase } from '../src/features/work/usecases/complete-work.ts';
import { failWorkUseCase } from '../src/features/work/usecases/fail-work.ts';
import { leaseWorkUseCase } from '../src/features/work/usecases/lease-work.ts';
import { hubFileUrls } from '../src/platform/files.ts';

export const NOW = Date.parse('2026-12-01T08:00:00Z');
export const MIN = 60_000;
export const DAY = 86_400_000;
export const BUDGET = { soft: 60_000, hard: 80_000 };
export const SECRET = 'test-secret-test-secret-test-secret';
export const HUB = 'https://hub.test';
// reference/trends.txt as the hub sends it with each images task.
export const TRENDS = '## Đang lên\n- Tweed';
export const ALL: AgentKind[] = ['search', 'pdp', 'refresh', 'images', 'render', 'tryon'];

// The agent with its token: each call below reads it again by the token, as every real request does.
export type TestAgent = Agent & { token: string };

export async function connectAgent(db: Db, name: string, now = NOW): Promise<TestAgent> {
  const got = await connectAgentUseCase(db, { name, key: SECRET }, SECRET, now);
  return { ...(await authenticateAgentUseCase(db, `Bearer ${got.token}`)), token: got.token };
}

const fresh = (db: Db, agent: TestAgent) => authenticateAgentUseCase(db, `Bearer ${agent.token}`);

export async function lease(db: Db, agent: TestAgent, kind: AgentKind, n = 1, now = NOW): Promise<LeasedTask[]> {
  const info = { version: '0.1.0', protocol: PROTOCOL_VERSION, kinds: ALL, network: 'warp' as const };
  const files = hubFileUrls(SECRET, HUB, now);
  const request = { agent: info, free: { [kind]: n } };
  // Before the app has users (CRAWL_PHASE build): the AI draws the main colour only.
  return (await leaseWorkUseCase(db, await fresh(db, agent), request, BUDGET, files, 'plain', TRENDS, now)).tasks;
}

export async function leaseOne(db: Db, agent: TestAgent, kind: AgentKind, now = NOW): Promise<LeasedTask> {
  const [task] = await lease(db, agent, kind, 1, now);
  if (!task) throw new Error(`nothing to lease for ${kind}`);
  return task;
}

export const done = async (
  db: Db,
  agent: TestAgent,
  task: LeasedTask,
  result: unknown,
  now = NOW,
  opts: { files?: string[]; gated?: boolean } = {},
) =>
  completeWorkUseCase(
    db,
    await fresh(db, agent),
    { leaseToken: task.leaseToken, result, files: opts.files ?? [] },
    { gated: opts.gated ?? false, drop },
    now,
  );

export const fail = async (db: Db, agent: TestAgent, task: LeasedTask, reason: FailReason, now = NOW) =>
  failWorkUseCase(db, await fresh(db, agent), { leaseToken: task.leaseToken, reason }, { drop }, now);

// What the hub asked to delete from storage, in order (retention.ts): keys, and lease folders (their path under the
// product); tests read and clear it.
const under = (key: string) => key.split('/').slice(4).join('/');
export const dropped = {
  keys: [] as string[],
  folders: [] as string[],
  take() {
    const keys = dropped.keys.map(under);
    dropped.keys = [];
    return keys;
  },
  takeFolders() {
    const folders = dropped.folders.map(under);
    dropped.folders = [];
    return folders;
  },
};
const drop = {
  keys: async (keys: string[]) => {
    dropped.keys.push(...keys);
  },
  folder: async (prefix: string) => {
    dropped.folders.push(prefix);
  },
};

export async function itemRow(db: Db, itemId: string) {
  const [row] = await db
    .select()
    .from(CrawlItems)
    .where(and(eq(CrawlItems.region, 'vn'), eq(CrawlItems.marketplace, 'tiktok'), eq(CrawlItems.itemId, itemId)));
  if (!row) throw new Error(`no item ${itemId}`);
  return row;
}

export const setUsage = (db: Db, rowsWritten: number, now = NOW) =>
  db.insert(Usage).values({ day: new Date(now).toISOString().slice(0, 10), rowsRead: 0, rowsWritten, checkedAt: 't' });

export const imagesOk = { usable: true, model: EMBED_MODEL };

// A product page that passes Phú's filters.
export const goodPage = (over: Record<string, unknown> = {}) => ({
  facts: { title: 'Áo len', price: 250_000, rating: 4.7, reviewCount: 120, sold: 900, sizesInStock: 3, ...over },
  dataHash: 'd1',
  imageHash: 'i1',
});

export const card = (itemId: string, over: Record<string, unknown> = {}) => ({
  itemId,
  url: `https://shop.tiktok.com/vn/pdp/x/${itemId}`,
  rating: 4.8,
  reviewCount: 200,
  sold: 1500,
  ...over,
});
