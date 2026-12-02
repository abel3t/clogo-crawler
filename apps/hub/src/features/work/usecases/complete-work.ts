import {
  type DoneRequest,
  type DoneResponse,
  ImagesResult,
  PageResult,
  RenderResult,
  SearchResult,
  TryonResult,
} from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { itemFileKey } from '#/platform/files.ts';
import { parseInput } from '#/platform/validate.ts';
import {
  afterImages,
  afterPage,
  afterRender,
  afterSearch,
  afterTryon,
  appFacingChange,
  entryStep,
  foundBySearch,
  fromSearchCard,
  type ItemSet,
} from '../flow.ts';
import { workRepository } from '../repository.ts';
import { type Drop, retainFiles } from '../retention.ts';
import { leaseFolder, parseLeaseToken } from '../schema.ts';

// The agent's result, taken once: a resent result, or one for a lease that went to another agent, is not accepted.
// The result's shape depends on the step, which only the row knows, so it is checked here rather than at the route.
// The step's outcome (flow.ts) and the files it stored are written in the same update that ends the lease.
// `gated`: products a search finds wait at the AccessTrade gate before their page is crawled. `drop`: deletes files no
// longer wanted (retention.ts) from storage, once the row no longer names them; and for a result not taken, the files
// it stored (no row names them, unless this very result was taken before and is only being sent again).
export async function completeWorkUseCase(
  db: Db,
  agent: Agent,
  input: DoneRequest,
  opts: { gated: boolean; drop: Drop },
  now = Date.now(),
): Promise<DoneResponse> {
  const lease = parseLeaseToken(input.leaseToken);
  if (!lease) return { accepted: false };
  const at = new Date(now).toISOString();
  const { key, secret } = lease;

  if (key.table === 'keyword') {
    const row = await workRepository.findLeasedKeyword(db, key, secret, agent.agentId);
    if (!row) return { accepted: false };
    const found = parseInput(SearchResult, input.result, 'result');
    if (!(await workRepository.endLease(db, key, secret, agent.agentId, afterSearch(now), at))) {
      return { accepted: false };
    }
    const wanted = foundBySearch({ ...key, priority: row.priority }, found, now, opts.gated);
    await workRepository.insertFound(db, wanted, at, entryStep(opts.gated));
    // The products the app already shows among the cards: their price and numbers as of today, no page opened.
    const cards = new Map(found.items.map((c) => [c.itemId, c]));
    const shown = await workRepository.shownFacts(db, key.region, key.marketplace, [...cards.keys()]);
    const updates = shown.flatMap((s) => {
      const facts = fromSearchCard(s.facts, cards.get(s.itemId) ?? {});
      return facts ? [{ itemId: s.itemId, facts }] : [];
    });
    await workRepository.updateFacts(db, key.region, key.marketplace, updates, at);
    return { accepted: true };
  }

  const folder = leaseFolder(secret);
  const notTaken = async () => {
    if (input.files.length) {
      const named = Object.values((await workRepository.itemFiles(db, key)) ?? {});
      if (!named.some((p) => p.startsWith(`${folder}/`))) {
        const keys = input.files.map((n) => itemFileKey(key.region, key.marketplace, key.itemId, `${folder}/${n}`));
        await opts.drop.keys(keys);
      }
    }
    return { accepted: false };
  };
  const row = await workRepository.findLeasedItem(db, key, secret, agent.agentId);
  if (!row) return notTaken();
  let set: ItemSet;
  switch (row.step) {
    case 'pdp':
    case 'refresh':
      set = afterPage(row, parseInput(PageResult, input.result, 'result'), now);
      break;
    case 'images':
      set = afterImages(row, parseInput(ImagesResult, input.result, 'result'), now);
      break;
    case 'render':
      set = afterRender(row, parseInput(RenderResult, input.result, 'result'), now);
      break;
    case 'tryon':
      set = afterTryon(row, parseInput(TryonResult, input.result, 'result'), now);
      break;
    default:
      return notTaken();
  }
  const added = Object.fromEntries(input.files.map((n) => [n, `${folder}/${n}`]));
  const { keep, drop } = retainFiles(row.files ?? {}, added, {
    itemState: set.itemState ?? row.itemState,
    step: set.step ?? row.step,
    nextDueAt: set.nextDueAt,
  });
  // The page hash says which page is stored: with none stored, the next crawl stores it whatever the hash.
  set = { ...set, files: keep, ...(keep['page.json'] ? {} : { dataHash: null }) };
  if (appFacingChange(row.itemState, set, input.files)) set = { ...set, changedAt: at };
  if (!(await workRepository.endLease(db, key, secret, agent.agentId, set, at))) return notTaken();
  if (drop.length) await opts.drop.keys(drop.map((p) => itemFileKey(key.region, key.marketplace, key.itemId, p)));
  return { accepted: true };
}
