// Keeping what the app shows fresh without opening TikTok pages: a search's cards update the shown products' numbers,
// the AccessTrade feed says which left the programme or sold out, and products long waiting for a person give their
// big working files back.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import { CrawlItems } from '../src/db/schema.ts';
import { addKeywordsSchema, addKeywordsUseCase } from '../src/features/work/usecases/add-keywords.ts';
import { tidyReviewUseCase } from '../src/features/work/usecases/tidy-review.ts';
import { watchFeedUseCase } from '../src/features/work/usecases/watch-feed.ts';
import type { FeedEntry } from '../src/platform/accesstrade.ts';
import { openTestDb } from './db.ts';
import { card, connectAgent, DAY, done, dropped, itemRow, leaseOne, NOW } from './work.ts';

const iso = (ms: number) => new Date(ms).toISOString();

// A product as the hub keeps it, written straight in: shown on the app unless said otherwise.
const put = (db: Db, itemId: string, over: Partial<typeof CrawlItems.$inferInsert> = {}) =>
  db.insert(CrawlItems).values({
    region: 'vn',
    marketplace: 'tiktok',
    itemId,
    url: `https://shop.tiktok.com/vn/pdp/x/${itemId}`,
    itemState: 'active',
    step: 'refresh',
    status: 'idle',
    nextDueAt: iso(NOW + 7 * DAY),
    notBefore: iso(NOW),
    firstSeenAt: iso(NOW - 30 * DAY),
    updatedAt: iso(NOW - DAY),
    commissionRate: 5,
    facts: { title: 'Áo', price: 100_000, sold: 1000, rating: 4.5, reviewCount: 50 },
    ...over,
  });

// The feed as a test sets it: id → entry; an id it lacks is out of the programme.
const feedOf = (entries: Record<string, FeedEntry>) => {
  const asked: string[][] = [];
  const lookup = async (ids: string[]) => {
    asked.push(ids);
    return new Map(ids.flatMap((id) => (entries[id] ? [[id, entries[id]] as const] : [])));
  };
  return { lookup, asked };
};

describe('món đang trên app: cập nhật không cần mở trang', () => {
  it('search thấy thẻ của món đang hiện: giá, lượt bán, sao, đánh giá mới vào luôn; lượt bán nhích ít thì không ghi', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await put(db, '900001');
    await put(db, '900002');
    await put(db, '900003', { itemState: 'candidate', step: 'images', status: 'ready' });
    await addKeywordsUseCase(
      db,
      addKeywordsSchema.parse({ keywords: [{ keyword: 'áo', group: 'g', priority: 0 }] }),
      NOW,
    );
    const search = await leaseOne(db, a, 'search');
    await done(db, a, search, {
      items: [
        card('900001', { price: 89_000, sold: 1200, rating: 4.6, reviewCount: 61 }),
        card('900002', { price: 100_000, sold: 1005, rating: 4.5, reviewCount: 50 }),
        card('900003', { price: 1 }),
      ],
    });
    expect(await itemRow(db, '900001')).toMatchObject({
      facts: { title: 'Áo', price: 89_000, sold: 1200, rating: 4.6, reviewCount: 61 },
      changedAt: iso(NOW),
      // Its page is still opened on its own schedule, for the sizes and pictures.
      nextDueAt: iso(NOW + 7 * DAY),
    });
    expect(await itemRow(db, '900002')).toMatchObject({ facts: { sold: 1000 }, changedAt: null });
    expect(await itemRow(db, '900003')).toMatchObject({ facts: { price: 100_000 } });
    await close();
  });

  it('feed AccessTrade: rời chương trình thì ẩn và tra lại sau 30 ngày; hết hàng thì ẩn; có hàng lại thì mở trang ngay; hoa hồng đổi thì giữ', async () => {
    const { db, close } = await openTestDb();
    await put(db, '910001'); // still in, nothing changed
    await put(db, '910002'); // left the programme
    await put(db, '910003'); // sold out
    await put(db, '910004', { itemState: 'out_of_stock' }); // back in stock
    await put(db, '910005'); // a new commission
    await put(db, '910006', { status: 'leased' }); // being refreshed: its lease decides
    const feed = feedOf({
      '910001': { rate: 5, inStock: true },
      '910003': { rate: 5, inStock: false },
      '910004': { rate: 5, inStock: true },
      '910005': { rate: 7.5, inStock: true },
    });
    expect(await watchFeedUseCase(db, feed.lookup, NOW)).toEqual({ checked: 6, changed: 4 + 1 });
    expect(await itemRow(db, '910001')).toMatchObject({ itemState: 'active', changedAt: null });
    expect(await itemRow(db, '910002')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'gate:left_feed',
      step: 'gate',
      status: 'idle',
      nextDueAt: iso(NOW + 30 * DAY),
      changedAt: iso(NOW),
    });
    expect(await itemRow(db, '910003')).toMatchObject({ itemState: 'out_of_stock', changedAt: iso(NOW) });
    // Its page decides which sizes are back: due now, still hidden until then.
    expect(await itemRow(db, '910004')).toMatchObject({ itemState: 'out_of_stock', nextDueAt: iso(NOW) });
    expect(await itemRow(db, '910005')).toMatchObject({ commissionRate: 7.5, changedAt: iso(NOW) });
    expect(await itemRow(db, '910006')).toMatchObject({ itemState: 'active', status: 'leased' });
    // The pass is done: the next starts a day after this one began, not at the next cron run.
    expect(await watchFeedUseCase(db, feed.lookup, NOW + 5 * 60_000)).toEqual({ checked: 0, changed: 0 });
    expect(feed.asked).toHaveLength(1);
    // Every shown one again, the leased one too (910002 is hidden now).
    expect((await watchFeedUseCase(db, feed.lookup, NOW + DAY)).checked).toBe(5);
    await close();
  });

  it('feed lỗi (429): giữ chỗ, lượt sau tra lại đúng đoạn đó', async () => {
    const { db, close } = await openTestDb();
    await put(db, '920001');
    let down = true;
    const lookup = async (ids: string[]) => {
      if (down) throw new Error('accesstrade: HTTP 429');
      return new Map(ids.map((id) => [id, { rate: 5, inStock: false }] as const));
    };
    expect(await watchFeedUseCase(db, lookup, NOW)).toMatchObject({ checked: 0, error: expect.stringMatching(/429/) });
    down = false;
    expect(await watchFeedUseCase(db, lookup, NOW + 5 * 60_000)).toEqual({ checked: 1, changed: 1 });
    expect(await itemRow(db, '920001')).toMatchObject({ itemState: 'out_of_stock' });
    await close();
  });

  it('món chờ người xem quá 14 ngày: xoá ảnh tách nền và bản vẽ hỏng, giữ trang', async () => {
    const { db, close } = await openTestDb();
    const files = {
      'page.json': 'l1/page.json',
      'images.tgz': 'l2/images.tgz',
      'images.json': 'l2/images.json',
      'review.tgz': 'l3/review.tgz',
    };
    await put(db, '930001', { itemState: 'needs_review', step: 'render', files, updatedAt: iso(NOW - 15 * DAY) });
    await put(db, '930002', { itemState: 'needs_review', step: 'render', files, updatedAt: iso(NOW - 2 * DAY) });
    dropped.take();
    expect(
      await tidyReviewUseCase(db, { keys: async (k) => void dropped.keys.push(...k), folder: async () => {} }, NOW),
    ).toEqual({ tidied: 1 });
    expect(dropped.take().sort()).toEqual(['l2/images.json', 'l2/images.tgz', 'l3/review.tgz']);
    expect(await itemRow(db, '930001')).toMatchObject({
      itemState: 'needs_review',
      files: { 'page.json': 'l1/page.json' },
    });
    expect((await itemRow(db, '930002')).files).toEqual(files);
    await close();
  });
});
