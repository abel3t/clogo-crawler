// The admin page's products tab: the list by state, one product in full, and a person's decisions.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import { CrawlItems } from '../src/db/schema.ts';
import { getItemUseCase } from '../src/features/work/usecases/get-item.ts';
import { listItemsSchema, listItemsUseCase } from '../src/features/work/usecases/list-items.ts';
import { reviewItemUseCase } from '../src/features/work/usecases/review-item.ts';
import type { FileUrls } from '../src/platform/files.ts';
import { openTestDb } from './db.ts';
import { DAY, dropped, itemRow, NOW } from './work.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const urls: FileUrls = { url: async (_m, key) => `https://files.test/${key}` };
const key = (itemId: string) => ({ region: 'vn', marketplace: 'tiktok', itemId });
const drop = { keys: async (k: string[]) => void dropped.keys.push(...k), folder: async () => {} };
const pictures = {
  'page.json': 'l1/page.json',
  'render.json': 'l2/render.json',
  'render/default.webp': 'l2/render/default.webp',
  'drawings.tgz': 'l2/drawings.tgz',
  'tryon.json': 'l3/tryon.json',
  'tryon/default-top-women.png': 'l3/tryon/default-top-women.png',
};
const put = (db: Db, itemId: string, over: Partial<typeof CrawlItems.$inferInsert> = {}) =>
  db.insert(CrawlItems).values({
    region: 'vn',
    marketplace: 'tiktok',
    itemId,
    url: `https://shop.tiktok.com/vn/pdp/x/${itemId}`,
    itemState: 'needs_review',
    step: 'tryon',
    status: 'idle',
    notBefore: iso(NOW),
    firstSeenAt: iso(NOW - DAY),
    updatedAt: iso(NOW - DAY),
    rejectReason: 'tryon',
    facts: { title: 'Áo', price: 100_000, sold: 500 },
    files: pictures,
    ...over,
  });
const review = (db: Db, itemId: string, action: 'approve' | 'retry' | 'drop', seenAt = iso(NOW - DAY)) =>
  reviewItemUseCase(db, key(itemId), { action, seenAt }, drop, NOW);

describe('tab sản phẩm trong trang admin', () => {
  it('danh sách theo tab, mới nhất trước, có ảnh đại diện và trang tiếp', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1', { updatedAt: iso(NOW - 3 * DAY) });
    await put(db, '2', { updatedAt: iso(NOW - 2 * DAY) });
    await put(db, '3', { itemState: 'active', step: 'refresh' });
    const first = await listItemsUseCase(db, listItemsSchema.parse({ tab: 'review', limit: 1 }), urls);
    expect(first.items.map((i) => [i.itemId, i.title, i.thumb])).toEqual([
      ['2', 'Áo', 'https://files.test/items/vn/tiktok/2/l2/render/default.webp'],
    ]);
    const second = await listItemsUseCase(
      db,
      listItemsSchema.parse({ tab: 'review', limit: 1, after: first.next }),
      urls,
    );
    expect(second.items.map((i) => i.itemId)).toEqual(['1']);
    expect((await listItemsUseCase(db, listItemsSchema.parse({ tab: 'shown' }), urls)).items).toHaveLength(1);
    await close();
  });

  it('một món: ảnh shop, bản vẽ, ảnh cắt size và lỗi các bước kiểm tìm ra', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1');
    const stored: Record<string, string> = {
      'items/vn/tiktok/1/l1/page.json': JSON.stringify({ images: ['https://tiktok.test/a.jpg'] }),
      'items/vn/tiktok/1/l3/tryon.json': JSON.stringify({
        assets: [{ file: 'tryon/default-top-women.png', status: 'needs_review', problems: ['cut_small'] }],
      }),
    };
    const item = await getItemUseCase(db, key('1'), urls, async (k) => stored[k] ?? null);
    expect(item).toMatchObject({
      photos: ['https://tiktok.test/a.jpg'],
      drawings: [{ name: 'render/default.webp', url: 'https://files.test/items/vn/tiktok/1/l2/render/default.webp' }],
      tryon: [{ name: 'tryon/default-top-women.png' }],
      tryonProblems: [{ file: 'tryon/default-top-women.png', problems: ['cut_small'] }],
      drawingProblems: [],
    });
    await close();
  });

  it('duyệt: ảnh cắt size bị nghi vẫn lên app, backend được báo', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1');
    await review(db, '1', 'approve');
    expect(await itemRow(db, '1')).toMatchObject({
      itemState: 'active',
      step: 'refresh',
      status: 'idle',
      rejectReason: null,
      changedAt: iso(NOW),
      nextDueAt: iso(NOW + 7 * DAY),
    });
    await close();
  });

  it('làm lại: vẽ lại hoặc cắt lại; không có ảnh gốc thì không vẽ lại được', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1', { step: 'render', rejectReason: 'render:failed' });
    await put(db, '2', { step: 'render', rejectReason: 'render:no_source' });
    await review(db, '1', 'retry');
    expect(await itemRow(db, '1')).toMatchObject({ itemState: 'candidate', step: 'render', status: 'ready' });
    await expect(review(db, '2', 'retry')).rejects.toMatchObject({ code: 'NOT_POSSIBLE' });
    await expect(review(db, '2', 'approve')).rejects.toMatchObject({ code: 'NOT_POSSIBLE' });
    await close();
  });

  it('bỏ: món đang trên app bị ẩn, không bao giờ crawl lại, ảnh được xoá', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1', { itemState: 'active', step: 'refresh', rejectReason: null });
    dropped.take();
    await review(db, '1', 'drop');
    expect(await itemRow(db, '1')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'review:dropped',
      status: 'idle',
      nextDueAt: null,
      changedAt: iso(NOW),
    });
    expect(dropped.take().length).toBeGreaterThan(0);
    await close();
  });

  it('món đã đổi từ lúc người xem mở, hoặc đang có máy làm: không quyết thay', async () => {
    const { db, close } = await openTestDb();
    await put(db, '1');
    await put(db, '2', { status: 'leased' });
    await expect(review(db, '1', 'approve', iso(NOW - 2 * DAY))).rejects.toMatchObject({ code: 'ITEM_BUSY' });
    await expect(review(db, '2', 'drop')).rejects.toMatchObject({ code: 'ITEM_BUSY' });
    expect(await itemRow(db, '1')).toMatchObject({ itemState: 'needs_review' });
    await close();
  });
});
