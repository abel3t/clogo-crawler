import type { DoneResponse, FailRequest } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { itemFileKey } from '#/platform/files.ts';
import { afterFailure, afterGone, appFacingChange } from '../flow.ts';
import { workRepository } from '../repository.ts';
import { type Drop, retainFiles } from '../retention.ts';
import { leaseFolder, parseLeaseToken } from '../schema.ts';

// A step that could not be done (flow.ts afterFailure); a product page that says the product is gone counts towards
// `removed` instead (afterGone), and once removed its files are deleted (`drop`, as in complete-work). Whatever the
// lease uploaded before failing is deleted too.
export async function failWorkUseCase(
  db: Db,
  agent: Agent,
  input: FailRequest,
  opts: { drop: Drop },
  now = Date.now(),
): Promise<DoneResponse> {
  const lease = parseLeaseToken(input.leaseToken);
  if (!lease) return { accepted: false };
  const at = new Date(now).toISOString();
  const { key, secret } = lease;
  if (key.table === 'item') {
    const item = await workRepository.findLeasedItem(db, key, secret, agent.agentId);
    if (!item) return { accepted: false };
    // What the lease uploaded before it failed: no row names it (a lease's files are named by its `done`).
    const leftBehind = () =>
      opts.drop.folder(itemFileKey(key.region, key.marketplace, key.itemId, `${leaseFolder(secret)}/`));
    if (input.reason === 'not_found') {
      const gone = afterGone(item, now);
      const after = {
        itemState: gone.itemState ?? item.itemState,
        step: gone.step ?? item.step,
        nextDueAt: gone.nextDueAt,
      };
      const { keep, drop } = retainFiles(item.files ?? {}, {}, after);
      const set = {
        ...gone,
        files: keep,
        ...(keep['page.json'] ? {} : { dataHash: null }),
        ...(appFacingChange(item.itemState, gone, []) ? { changedAt: at } : {}),
      };
      if (!(await workRepository.endLease(db, key, secret, agent.agentId, set, at))) return { accepted: false };
      if (drop.length) await opts.drop.keys(drop.map((p) => itemFileKey(key.region, key.marketplace, key.itemId, p)));
      await leftBehind();
      return { accepted: true };
    }
    const { set, uncount } = afterFailure(input.reason, item.attempts, input.detail, now);
    if (!(await workRepository.endLease(db, key, secret, agent.agentId, set, at, uncount))) return { accepted: false };
    await leftBehind();
    return { accepted: true };
  }
  const keyword = await workRepository.findLeasedKeyword(db, key, secret, agent.agentId);
  if (!keyword) return { accepted: false };
  const { set, uncount } = afterFailure(input.reason, keyword.attempts, input.detail, now);
  return { accepted: await workRepository.endLease(db, key, secret, agent.agentId, set, at, uncount) };
}
