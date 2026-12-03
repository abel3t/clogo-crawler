// Where a keyword or a product goes after each step: pure decisions, no database. complete-work.ts and fail-work.ts
// write what these return in the same update that ends the lease.
import type {
  FailReason,
  ImagesResult,
  PageResult,
  RenderResult,
  SearchResult,
  TryonResult,
} from '@clogo-crawler/protocol';
import type { CrawlItems, ItemState, Keywords, Step } from '#/db/schema.ts';
import { judge, recheckAt, styleMisses } from './rules.ts';
import {
  KEYWORD_REST_MS,
  MAX_ATTEMPTS,
  REFRESH_PRIORITY,
  refreshDueAt,
  retryDelayMs,
  TET_BADGE_BONUS,
} from './schema.ts';

export type ItemSet = Partial<typeof CrawlItems.$inferInsert>;
export type KeywordSet = Partial<typeof Keywords.$inferInsert>;
export type ItemRow = Pick<
  typeof CrawlItems.$inferSelect,
  'step' | 'itemState' | 'rejections' | 'removedChecks' | 'imageHash' | 'priority'
>;

// Where a product enters: the AccessTrade gate when it is on (only products with a commission are worth a crawl),
// else straight to its page.
export const entryStep = (gated: boolean): Step => (gated ? 'gate' : 'pdp');

// A product gone this many checks in a row is `removed` (kept, never crawled again).
export const REMOVED_AFTER = 3;

type Facts = { badges?: string[]; rating?: number; reviewCount?: number; sold?: number };

// Which products the picture steps take first, the AI plans being what limits how many a day get drawn. The season's
// campaign badges first; then Q, what buyers say (requirements §4, on 0–1: stars weighed by how many reviews back them,
// pulled towards 4.5 by 50 phantom ones; lifetime sales); then the commission. Always below REFRESH_PRIORITY.
// Phú's V (how eye-catching, an AI's score) is left out: it only ordered the drawing, at a Claude call per product,
// and the AI's taste was never calibrated.
export function drawPriority(facts: Facts | null | undefined, commission: number | null): number {
  const f = facts ?? {};
  const badges = f.badges ?? [];
  const badge =
    (badges.some((b) => /tết/i.test(b)) ? 4 : 0) +
    (badges.some((b) => /xu hướng/i.test(b)) ? 2 : 0) +
    (badges.some((b) => /thu đông|xuân hè/i.test(b)) ? 1 : 0);
  const n = f.reviewCount ?? 0;
  const stars = ((f.rating ?? 0) * n + 4.5 * 50) / (n + 50);
  const q = (stars / 5) * 0.625 + Math.min(Math.log10(1 + (f.sold ?? 0)) / 5, 1) * 0.375;
  const earns = Math.min(Math.max(commission ?? 0, 0), 20);
  return Math.min(REFRESH_PRIORITY - 1, Math.round(badge * 100 + q * 200 + earns * 4));
}

const iso = (ms: number) => new Date(ms).toISOString();

// The next step, ready now; its attempts start over.
const toStep = (step: Step, now: number) =>
  ({ step, status: 'ready', notBefore: iso(now), nextDueAt: null, attempts: 0, lastError: null }) as const;

// Nothing to do until `dueAt` (never when null); `step` is what it wakes up to.
const idle = (step: Step, dueAt: string | null) =>
  ({ step, status: 'idle', nextDueAt: dueAt, attempts: 0, lastError: null }) as const;

// `wakeStep`: what it is looked at again with (its page by default; the gate for one the feed did not have).
function reject(
  row: ItemRow,
  reason: string,
  grade: 'near' | 'far' | 'hopeless',
  now: number,
  wakeStep: Step = 'refresh',
): ItemSet {
  const rejections = row.rejections + 1;
  return {
    ...idle(wakeStep, recheckAt(grade, rejections, now)),
    itemState: 'rejected',
    rejectReason: reason,
    rejections,
  };
}

// The AccessTrade feed: on it with a commission, its page is crawled; not on it, it waits (shops join the programme
// later) and is checked at the gate again, each time longer.
export function afterGate(row: ItemRow, commissionRate: number | null, now: number): ItemSet {
  return commissionRate && commissionRate > 0
    ? { ...toStep('pdp', now), commissionRate }
    : reject(row, 'gate', 'far', now, 'gate');
}

// A shown product as the AccessTrade feed has it today (watch-feed.ts): out of the programme (no affiliate link any
// more: hidden, checked at the gate again later), sold out or back in stock (the page is opened soon to see its sizes),
// or a new commission. Null: nothing to write. The feed's price is never taken (the shop's list price, not TikTok's).
export type FeedChange = 'left' | 'sold_out' | 'back' | 'commission';
export function feedChange(
  row: { itemState: ItemState; commissionRate: number | null },
  entry: { rate: number; inStock: boolean } | undefined,
): FeedChange | null {
  if (!entry || entry.rate <= 0) return 'left';
  if (!entry.inStock && row.itemState === 'active') return 'sold_out';
  if (entry.inStock && row.itemState === 'out_of_stock') return 'back';
  if (entry.rate !== row.commissionRate) return 'commission';
  return null;
}

const isShown = (row: ItemRow) => row.itemState === 'active' || row.itemState === 'out_of_stock';

const SHOWN: ItemState[] = ['active', 'out_of_stock'];

// Whether what the app shows of the product changed with this outcome, so the backend pulls it (CrawlItems.changedAt):
// for one the app shows or showed, a new state, the page's numbers, or a new set of pictures (complete once tryon
// stored its list). A product the app never had, and the steps in between, are not its business.
export function appFacingChange(before: ItemState, set: ItemSet, stored: readonly string[]): boolean {
  const after = set.itemState ?? before;
  if (!SHOWN.includes(before) && !SHOWN.includes(after)) return false;
  return after !== before || set.facts !== undefined || stored.includes('tryon.json');
}

// Its finished drawing and try-on pictures were made (retention.ts keeps their lists for a product turned down for a
// while; the pictures are stored, or the backend has them), so coming back with the same pictures it needs no drawing
// again.
const isDrawn = (row: { files?: Record<string, string> | null }) =>
  !!(row.files?.['render.json'] && row.files['tryon.json']);

// pdp and refresh. A product the app shows (or one drawn before, back from a rejection) whose pictures did not change
// only gets its numbers updated and its next refresh: the pictures are not made again; sold out it is hidden
// (out_of_stock) until a size is back. Anything new or with changed pictures goes through the picture steps again; one
// the app shows stays on it with its old pictures meanwhile (retention.ts keeps them), and its redraw goes first (it
// keeps the refresh's priority).
export function afterPage(
  row: ItemRow & { files?: Record<string, string> | null; commissionRate?: number | null },
  r: PageResult,
  now: number,
): ItemSet {
  const { category, gender, outOfScope } = r.profile;
  const facts = { ...r.facts, ...(category ? { category } : {}), ...(gender ? { gender } : {}) };
  const page = { facts, dataHash: r.dataHash, imageHash: r.imageHash, removedChecks: 0 };
  // Not something the catalog sells (kids, shoes, a pack…): no amount of waiting changes that.
  if (outOfScope.length)
    return { ...page, ...reject(row, `scope:${outOfScope.join(',')}`.slice(0, 300), 'hopeless', now) };
  const v = judge(r.facts);
  const soldOut = !v.pass && v.reasons.length === 1 && v.reasons[0] === 'sizes';
  if ((isShown(row) || isDrawn(row)) && (v.pass || soldOut) && row.imageHash === r.imageHash) {
    return {
      ...page,
      ...idle('refresh', refreshDueAt(now)),
      itemState: soldOut ? 'out_of_stock' : 'active',
      rejections: 0,
      rejectReason: null,
      priority: REFRESH_PRIORITY,
    };
  }
  if (!v.pass) return { ...page, ...reject(row, v.reasons.join(','), v.grade, now) };
  const itemState = isShown(row) ? 'active' : 'candidate';
  // A shown one keeps the refresh's priority (its redraw goes first); a new one goes by what it is worth.
  const priority = isShown(row) ? row.priority : drawPriority(facts, row.commissionRate ?? null);
  return { ...page, ...toStep('images', now), itemState, priority, rejections: 0, rejectReason: null };
}

// Photos the product can be drawn from: to the drawing. None (none clean, or no_source: none showing one garment
// whole and large enough): turned down, looked at again later (the shop may change its photos). Short of the style
// check's bar: turned down before any drawing is paid for (one the app shows leaves it), looked at again later (the
// photos, or the season's trends, may change). Its scores are kept either way, for the app's order.
export function afterImages(row: ItemRow, r: ImagesResult, now: number): ItemSet {
  if (!r.usable) return reject(row, `images:${r.reason ?? 'unusable'}`, 'far', now);
  if (!r.style) return toStep('render', now);
  const misses = styleMisses(r.style);
  return misses.length
    ? { ...reject(row, `style:${misses.join(',')}`, 'far', now), style: r.style }
    : { ...toStep('render', now), style: r.style };
}

// A drawing or try-on picture that failed its checks waits for a person rather than being redrawn blindly.
export function afterRender(_row: ItemRow, r: RenderResult, now: number): ItemSet {
  return r.ok
    ? { ...toStep('tryon', now), coloursLeft: r.left.length ? r.left : null }
    : { ...idle('render', null), itemState: 'needs_review', rejectReason: `render:${r.reason ?? 'failed'}` };
}

export function afterTryon(_row: ItemRow, r: TryonResult, now: number): ItemSet {
  return r.ok && !r.needsReview
    ? { ...idle('refresh', refreshDueAt(now)), itemState: 'active', priority: REFRESH_PRIORITY }
    : { ...idle('tryon', null), itemState: 'needs_review', rejectReason: 'tryon' };
}

// The page says the product is gone: looked at again tomorrow, `removed` after REMOVED_AFTER checks in a row.
export function afterGone(row: ItemRow, now: number): ItemSet {
  const removedChecks = row.removedChecks + 1;
  return removedChecks >= REMOVED_AFTER
    ? { ...idle('refresh', null), itemState: 'removed', removedChecks }
    : { ...idle('refresh', iso(now + 86_400_000)), removedChecks };
}

// A product the app shows, its card seen in a search: the numbers a buyer sees today, taken without opening its page
// (the price is TikTok's, which AccessTrade's feed does not have). Null when nothing worth a write changed: the sold
// count creeps up all day, so only a change of 1% (or 20) counts; the price, stars and reviews count at once.
export function fromSearchCard(
  facts: Record<string, unknown> | null,
  card: { price?: number; sold?: number; rating?: number; reviewCount?: number },
): Record<string, unknown> | null {
  const f = facts ?? {};
  const changed = (k: 'price' | 'rating' | 'reviewCount') => card[k] !== undefined && card[k] !== f[k];
  const sold = typeof f.sold === 'number' ? f.sold : null;
  const soldMoved =
    card.sold !== undefined && (sold === null || Math.abs(card.sold - sold) >= Math.max(20, sold * 0.01));
  if (!changed('price') && !changed('rating') && !changed('reviewCount') && !soldMoved) return null;
  const next = { ...f };
  for (const k of ['price', 'sold', 'rating', 'reviewCount'] as const) if (card[k] !== undefined) next[k] = card[k];
  return next;
}

export function afterSearch(now: number): KeywordSet {
  return idle('search', iso(now + KEYWORD_REST_MS));
}

// What a search found, judged on its card numbers (Phú's rough filter, before any page is opened): the ones that may
// pass become candidates. The others are not kept: the next search that finds one judges its card again, as it is then,
// for nothing; kept, it would cost a row now and a page opened when its recheck came due.
export function foundBySearch(
  kw: { region: string; marketplace: string; keyword: string; priority: number },
  r: SearchResult,
  now: number,
  gated: boolean,
) {
  const at = iso(now);
  const wanted: (typeof CrawlItems.$inferInsert)[] = [];
  for (const card of r.items) {
    const { itemId, url, ...facts } = card;
    if (!judge(facts).pass) continue;
    wanted.push({
      region: kw.region,
      marketplace: kw.marketplace,
      itemId,
      url,
      keyword: kw.keyword,
      facts,
      firstSeenAt: at,
      updatedAt: at,
      priority: kw.priority + (facts.badges?.some((b) => /tết/i.test(b)) ? TET_BADGE_BONUS : 0),
      ...toStep(entryStep(gated), now),
      itemState: 'candidate',
    });
  }
  return wanted;
}

// Not the task's fault: the site refused the agent (captcha, region_blocked), its person's plan is out of uses (quota),
// its chosen network is down (network), or it was closed before finishing (stopped).
const NOT_THE_TASK: FailReason[] = ['captcha', 'region_blocked', 'quota', 'network', 'stopped'];

// A failed step. Not the task's fault: ready again at once for another agent, the attempt not counted. Otherwise tried
// again later, given up after MAX_ATTEMPTS.
export function afterFailure(reason: FailReason, attempts: number, detail: string | undefined, now: number) {
  const lastError = `${reason}${detail ? `: ${detail}` : ''}`.slice(0, 500);
  if (NOT_THE_TASK.includes(reason)) {
    return { set: { status: 'ready', notBefore: iso(now), lastError } as const, uncount: true };
  }
  if (attempts >= MAX_ATTEMPTS) return { set: { status: 'failed', lastError } as const, uncount: false };
  return {
    set: { status: 'ready', notBefore: iso(now + retryDelayMs(attempts)), lastError } as const,
    uncount: false,
  };
}

// A person's decision on the admin page. approve: a try-on picture set the checks doubted goes on the app as it is.
// retry: the step that stopped is done again (drawing, or cutting to size). drop: off the catalog for good, also off the
// app if it was shown. Null: not possible in the state the product is in (an approve needs pictures to show; a product
// with no usable photo cannot be drawn again).
export type ReviewAction = 'approve' | 'retry' | 'drop';
export function afterReview(
  row: ItemRow & { rejectReason: string | null },
  action: ReviewAction,
  now: number,
): ItemSet | null {
  const waiting = row.itemState === 'needs_review';
  if (action === 'approve') {
    return waiting && row.step === 'tryon'
      ? {
          ...idle('refresh', refreshDueAt(now)),
          itemState: 'active',
          priority: REFRESH_PRIORITY,
          rejectReason: null,
        }
      : null;
  }
  if (action === 'retry') {
    if (!waiting || (row.step !== 'render' && row.step !== 'tryon')) return null;
    if (row.rejectReason === 'render:no_source') return null;
    return { ...toStep(row.step, now), itemState: 'candidate', rejectReason: null };
  }
  if (row.itemState === 'rejected' && row.rejectReason === 'review:dropped') return null;
  return {
    ...idle('refresh', null),
    itemState: 'rejected',
    rejectReason: 'review:dropped',
    rejections: row.rejections + 1,
  };
}
