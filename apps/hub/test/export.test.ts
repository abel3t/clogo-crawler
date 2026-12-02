import { describe, expect, it } from 'vitest';
import { getExportUrlsUseCase } from '../src/features/export/usecases/get-export-urls.ts';
import { listExportUseCase } from '../src/features/export/usecases/list-export.ts';
import { takeExportUseCase } from '../src/features/export/usecases/take-export.ts';
import { addItemsSchema, addItemsUseCase } from '../src/features/work/usecases/add-items.ts';
import { wakeDueWorkUseCase } from '../src/features/work/usecases/wake-due-work.ts';
import { hubFileUrls } from '../src/platform/files.ts';
import { openTestDb } from './db.ts';
import {
  connectAgent,
  DAY,
  done,
  dropped,
  goodPage,
  HUB,
  imagesOk,
  itemRow,
  leaseOne,
  NOW,
  SECRET,
  type TestAgent,
} from './work.ts';

type Db = Awaited<ReturnType<typeof openTestDb>>['db'];
const urls = hubFileUrls(SECRET, HUB, NOW);
const list = (db: Db, after?: string, limit = 50) => listExportUseCase(db, { limit, ...(after ? { after } : {}) });
const key = (itemId: string) => ({ region: 'vn', marketplace: 'tiktok', itemId });

// Through every step to the app, storing its files as a real agent does; `at`: when the last step ends.
async function onTheApp(db: Db, a: TestAgent, itemId: string, at = NOW) {
  await addItemsUseCase(db, addItemsSchema.parse({ items: [{ itemId, url: `https://x.test/${itemId}` }] }), at);
  await done(db, a, await leaseOne(db, a, 'pdp', at), goodPage(), at, { files: ['page.json'] });
  await done(db, a, await leaseOne(db, a, 'images', at), imagesOk, at, { files: ['images.tgz', 'images.json'] });
  await done(db, a, await leaseOne(db, a, 'render', at), { ok: true }, at, {
    files: ['render/default.webp', 'drawings.tgz', 'render.json'],
  });
  // Not the app's business until it is on it.
  expect((await itemRow(db, itemId)).changedAt).toBeNull();
  await done(db, a, await leaseOne(db, a, 'tryon', at), { ok: true }, at, {
    files: ['sizes.json', 'tryon/default-top-women.png', 'tryon.json'],
  });
}

describe('backend kéo món về (export, item.v1)', () => {
  it('món lên app thì có trong danh sách, kèm số liệu và bộ ảnh; đi theo trang, cũ trước', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await onTheApp(db, a, '400001', NOW);
    await onTheApp(db, a, '400002', NOW + 1000);

    const first = await list(db, undefined, 1);
    expect(first.items).toMatchObject([
      {
        format: 'item.v1',
        itemId: '400001',
        state: 'active',
        reason: null,
        facts: { title: expect.any(String), price: expect.any(Number) },
        pictures: {
          version: expect.stringMatching(/^l[\w-]{10}$/),
          files: ['render.json', 'render/default.webp', 'tryon.json', 'tryon/default-top-women.png'],
        },
      },
    ]);
    expect(first.next).toBeTruthy();
    const second = await list(db, first.next ?? undefined, 1);
    expect(second.items.map((i) => i.itemId)).toEqual(['400002']);
    const rest = await list(db, second.next ?? undefined, 1);
    expect(rest).toEqual({ items: [], next: null });
    await expect(list(db, 'nonsense')).rejects.toMatchObject({ code: 'INVALID' });
    await close();
  });

  it('crawl lại: số liệu mới thì có lại trong danh sách; hết hàng thì ẩn; vẽ lại thì chỉ khi xong mới báo', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await onTheApp(db, a, '400003');
    const seen = (await list(db)).items.at(-1)?.changedAt;

    // A shown product's page is opened again a week later.
    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    await done(db, a, await leaseOne(db, a, 'refresh', NOW + 7 * DAY), goodPage({ sizesInStock: 0 }), NOW + 7 * DAY);
    const sold = (await list(db)).items.find((i) => i.itemId === '400003');
    expect(sold).toMatchObject({ state: 'hidden', reason: 'out_of_stock' });
    expect(sold?.changedAt).not.toBe(seen);

    // In stock again with new pictures: back on the app with the old ones (a change), then nothing while redrawn,
    // then the new set.
    const at = NOW + 14 * DAY;
    await wakeDueWorkUseCase(db, at);
    await done(db, a, await leaseOne(db, a, 'refresh', at), { ...goodPage(), imageHash: 'i2' }, at);
    const back = (await itemRow(db, '400003')).changedAt;
    const later = at + 1000;
    await done(db, a, await leaseOne(db, a, 'images', later), imagesOk, later, { files: ['images.tgz'] });
    await done(db, a, await leaseOne(db, a, 'render', later), { ok: true }, later, {
      files: ['render/default.webp', 'drawings.tgz', 'render.json'],
    });
    expect((await itemRow(db, '400003')).changedAt).toBe(back);
    const before = (await list(db)).items[0]?.pictures?.version;
    await done(db, a, await leaseOne(db, a, 'tryon', later), { ok: true }, later, {
      files: ['tryon/default-top-women.png', 'tryon.json'],
    });
    const redrawn = (await list(db)).items[0];
    expect(redrawn).toMatchObject({ state: 'active', changedAt: new Date(later).toISOString() });
    expect(redrawn?.pictures?.version).not.toBe(before);
    await close();
  });

  it('link tải: chỉ file có thật; quá nhiều thì từ chối; đã lấy thì ảnh bị xoá ở đây, danh sách vẫn giữ', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await onTheApp(db, a, '400004');
    const item = (await list(db)).items[0];
    const version = item?.pictures?.version ?? '';

    const asked = await getExportUrlsUseCase(
      db,
      { items: [{ ...key('400004'), files: ['page.json', 'render/default.webp', 'render/missing.webp'] }] },
      urls,
    );
    expect(Object.keys(asked.items[0]?.urls ?? {}).sort()).toEqual(['page.json', 'render/default.webp']);
    expect(asked.items[0]?.urls['page.json']).toMatch(
      /\/files\/items\/vn\/tiktok\/400004\/l[\w-]{10}\/page\.json\?m=GET/,
    );
    const many = Array.from({ length: 41 }, (_, i) => `render/c${i}.webp`);
    await expect(getExportUrlsUseCase(db, { items: [{ ...key('400004'), files: many }] }, urls)).rejects.toMatchObject({
      code: 'INVALID',
    });

    dropped.take();
    const drop = { keys: async (k: string[]) => void dropped.keys.push(...k), folder: async () => {} };
    expect(await takeExportUseCase(db, { items: [{ ...key('400004'), version: 'lnotthisone' }] }, drop)).toEqual({
      taken: 0,
    });
    expect(await takeExportUseCase(db, { items: [{ ...key('400004'), version }] }, drop)).toEqual({ taken: 1 });
    expect(
      dropped
        .take()
        .map((p) => p.split('/').slice(1).join('/'))
        .sort(),
    ).toEqual(['render/default.webp', 'tryon/default-top-women.png']);
    // Once: told again, nothing more.
    expect(await takeExportUseCase(db, { items: [{ ...key('400004'), version }] }, drop)).toEqual({ taken: 0 });
    // The pictures are gone from here, the lists remain; the export still names the set.
    const after = await getExportUrlsUseCase(
      db,
      { items: [{ ...key('400004'), files: ['render.json', 'render/default.webp'] }] },
      urls,
    );
    expect(Object.keys(after.items[0]?.urls ?? {})).toEqual(['render.json']);
    expect((await list(db)).items[0]?.pictures).toEqual(item?.pictures);
    await close();
  });
});

describe('trước khi có người dùng: vẽ nhiều món, món đáng trước', () => {
  it('việc vẽ đi theo giá trị của món (đồ Tết, rồi bán chạy, đánh giá tốt trước); AI chỉ vẽ màu chính, màu còn lại báo cho backend', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const add = (itemId: string) =>
      addItemsUseCase(db, addItemsSchema.parse({ items: [{ itemId, url: `https://x.test/${itemId}` }] }), NOW);
    // Three products, crawled in this order; the plain one is the least worth.
    for (const [itemId, page] of [
      ['500001', goodPage({ sold: 200 })],
      ['500002', goodPage({ badges: ['Tết'], sold: 5000 })],
      ['500003', goodPage({ sold: 3000 })],
    ] as const) {
      await add(itemId);
      await done(db, a, await leaseOne(db, a, 'pdp'), page);
      await done(db, a, await leaseOne(db, a, 'images'), imagesOk);
    }
    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await leaseOne(db, a, 'render');
      order.push(String((t.input as { itemId: string }).itemId));
      // The main colour only, before the app has users.
      expect(t.input).toMatchObject({ colours: 'plain' });
      await done(db, a, t, { ok: true, left: i === 0 ? ['hoa-nhi'] : [] }, NOW, {
        files: ['render/default.webp', 'drawings.tgz', 'render.json'],
      });
    }
    expect(order).toEqual(['500002', '500003', '500001']);
    expect((await itemRow(db, '500002')).coloursLeft).toEqual(['hoa-nhi']);
    expect((await itemRow(db, '500003')).coloursLeft).toBeNull();

    await done(db, a, await leaseOne(db, a, 'tryon'), { ok: true }, NOW, {
      files: ['tryon/default-top-women.png', 'tryon.json'],
    });
    expect((await list(db)).items).toMatchObject([{ itemId: '500002', coloursLeft: ['hoa-nhi'] }]);
    await close();
  });
});
