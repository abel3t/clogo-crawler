import {
  AGENT_KINDS,
  type LeasedTask,
  type LeaseRequest,
  type LeaseResponse,
  PROTOCOL_VERSION,
  type RenderColours,
  STEP_INPUTS,
} from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { touchAgentUseCase } from '#/features/agents/usecases/touch-agent.ts';
import type { WriteBudget } from '#/features/usage/schema.ts';
import { getBudgetUseCase } from '#/features/usage/usecases/get-budget.ts';
import { AppError } from '#/platform/errors.ts';
import { type FileUrls, itemFileKey } from '#/platform/files.ts';
import { randomToken } from '#/platform/secrets.ts';
import { workRepository } from '../repository.ts';
import { IDLE_MS, LEASE_MS, MAX_ITEMS_PER_KEYWORD, REFRESH_PRIORITY, taskIdOf, type WorkKey } from '../schema.ts';

// The day's D1 budget is spent: ask again in a while.
const BUDGET_IDLE_MS = 15 * 60_000;

// Gives the agent up to `free[kind]` tasks of each kind it does, highest priority first, each with download URLs for
// the product's files that step reads. Past the soft budget only refreshes of what the app shows; past the hard one nothing.
// `trends`: reference/trends.txt, sent with each images task for the style check (null: no style check).
export async function leaseWorkUseCase(
  db: Db,
  agent: Agent,
  input: LeaseRequest,
  budget: WriteBudget,
  files: FileUrls,
  colours: RenderColours,
  trends: string | null,
  now = Date.now(),
): Promise<LeaseResponse> {
  if (input.agent.protocol !== PROTOCOL_VERSION) {
    throw new AppError('PROTOCOL_OLD', input.agent.protocol, PROTOCOL_VERSION);
  }
  await touchAgentUseCase(db, agent, input.agent, now);
  const spent = await getBudgetUseCase(db, budget, now);
  if (spent.state === 'hard') return { tasks: [], idleMs: BUDGET_IDLE_MS };

  const at = new Date(now).toISOString();
  const until = new Date(now + LEASE_MS).toISOString();
  const secret = randomToken('ccl', 18);
  const tasks: LeasedTask[] = [];
  for (const kind of AGENT_KINDS) {
    const limit = input.free[kind];
    if (!limit || !input.agent.kinds.includes(kind)) continue;
    const table = kind === 'search' ? 'keyword' : 'item';
    const rows = await workRepository.lease(db, {
      table,
      step: kind,
      limit,
      minPriority: spent.state === 'soft' ? REFRESH_PRIORITY : Number.MIN_SAFE_INTEGER,
      agentId: agent.agentId,
      secret,
      now: at,
      until,
    });
    for (const r of rows) {
      const key: WorkKey =
        table === 'keyword'
          ? { table, region: r.region, marketplace: r.marketplace, keyword: r.id }
          : { table, region: r.region, marketplace: r.marketplace, itemId: r.id };
      const taskId = taskIdOf(key);
      const stored = r.files ? (JSON.parse(r.files) as Record<string, string>) : {};
      // A refresh gets the last page's hash: an unchanged page need not be uploaded again.
      const input =
        table === 'keyword'
          ? { region: r.region, marketplace: r.marketplace, keyword: r.id, maxItems: MAX_ITEMS_PER_KEYWORD }
          : {
              region: r.region,
              marketplace: r.marketplace,
              itemId: r.id,
              url: r.url,
              // Only with the page stored: otherwise the agent stores it whatever it hashes to.
              dataHash: stored['page.json'] ? r.dataHash : null,
              // Before the app has users only the main colour is drawn by the AI (CRAWL_PHASE).
              ...(kind === 'render' ? { colours } : {}),
              ...(kind === 'images' && trends ? { style: { trends } } : {}),
            };
      // Only what this step reads, not every file the product has.
      const urls: Record<string, string> = {};
      for (const name of STEP_INPUTS[kind]) {
        const path = stored[name];
        if (path) urls[name] = await files.url('GET', itemFileKey(r.region, r.marketplace, r.id, path));
      }
      tasks.push({
        taskId,
        kind,
        key: taskId,
        input,
        leaseToken: `${secret}.${taskId}`,
        leaseUntil: until,
        files: urls,
      });
    }
  }
  return { tasks, idleMs: tasks.length ? 0 : spent.state === 'soft' ? BUDGET_IDLE_MS : IDLE_MS };
}
