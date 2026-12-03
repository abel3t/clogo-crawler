import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { CrawlItems } from '../src/db/schema.ts';
import { addItemsSchema, addItemsUseCase } from '../src/features/work/usecases/add-items.ts';
import { addKeywordsSchema, addKeywordsUseCase } from '../src/features/work/usecases/add-keywords.ts';
import { extendLeaseUseCase } from '../src/features/work/usecases/extend-lease.ts';
import { getWorkStatsUseCase } from '../src/features/work/usecases/get-work-stats.ts';
import { wakeDueWorkUseCase } from '../src/features/work/usecases/wake-due-work.ts';
import { openTestDb } from './db.ts';
import {
  BUDGET,
  card,
  connectAgent,
  DAY,
  done,
  dropped,
  fail,
  goodPage,
  imagesOk,
  itemRow,
  lease,
  leaseOne,
  MIN,
  NOW,
  setUsage,
  TRENDS,
} from './work.ts';

// A stored path without its lease folder: the file's name.
const name = (path: string) => path.split('/').slice(1).join('/');

const addKeyword = (db: Parameters<typeof addKeywordsUseCase>[0], keyword: string, priority = 0) =>
  addKeywordsUseCase(db, addKeywordsSchema.parse({ keywords: [{ keyword, group: 'đồ tết', priority }] }), NOW);
const addItem = (db: Parameters<typeof addItemsUseCase>[0], itemId: string) =>
  addItemsUseCase(
    db,
    addItemsSchema.parse({ items: [{ itemId, url: `https://shop.tiktok.com/vn/pdp/x/${itemId}` }] }),
    NOW,
  );
const iso = (ms: number) => new Date(ms).toISOString();

describe('từ khoá → sản phẩm', () => {
  it('lọc thô theo số trên thẻ search; món không đạt thì không lưu, lần sau gặp lại xét lại theo thẻ mới; từ khoá nghỉ 3 ngày', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addKeyword(db, 'áo dài tết', 10);
    const search = await leaseOne(db, a, 'search');
    expect(search.input).toEqual({ region: 'vn', marketplace: 'tiktok', keyword: 'áo dài tết', maxItems: 200 });
    expect(
      await done(db, a, search, {
        items: [
          card('100001', { badges: ['Tết'] }),
          card('100002'),
          card('100003', { sold: 60, reviewCount: 20 }), // near
          card('100004', { sold: 5 }), // hopeless
        ],
      }),
    ).toEqual({ accepted: true });

    // The Tết badge goes first; the keyword's priority carries over.
    expect((await lease(db, a, 'pdp', 5)).map((t) => t.input)).toMatchObject([
      { itemId: '100001' },
      { itemId: '100002' },
    ]);
    expect(await itemRow(db, '100001')).toMatchObject({ priority: 60, keyword: 'áo dài tết' });
    // Cards that fail are not kept: no row, no write.
    await expect(itemRow(db, '100003')).rejects.toThrow(/no item/);
    await expect(itemRow(db, '100004')).rejects.toThrow(/no item/);

    // A card turned down by an earlier version, kept with its recheck date.
    const at = iso(NOW);
    await db.insert(CrawlItems).values({
      region: 'vn',
      marketplace: 'tiktok',
      itemId: '100005',
      url: 'https://x.test/100005',
      itemState: 'rejected',
      rejectReason: 'search:reviews,sold',
      rejections: 1,
      step: 'pdp',
      status: 'idle',
      notBefore: at,
      nextDueAt: iso(NOW + 7 * DAY),
      firstSeenAt: at,
      updatedAt: at,
    });
    // One its page turned down (no size in stock) waits for its own date, whatever its card says now.
    const later = iso(NOW + 30 * DAY);
    await db
      .update(CrawlItems)
      .set({ itemState: 'rejected', rejectReason: 'sizes', step: 'refresh', status: 'idle', nextDueAt: later })
      .where(eq(CrawlItems.itemId, '100002'));

    // The keyword rests 3 days, then the cron makes it ready again.
    expect(await lease(db, a, 'search')).toEqual([]);
    expect(await wakeDueWorkUseCase(db, NOW + 3 * DAY)).toEqual({ woken: 1, failed: 0 }); // only the keyword is due
    const again = await leaseOne(db, a, 'search', NOW + 3 * DAY);
    // Found again, judged on today's card: still failing, still not kept; passing now, crawled at once.
    await done(
      db,
      a,
      again,
      { items: [card('100004', { sold: 5 }), card('100003'), card('100005'), card('100002')] },
      NOW + 3 * DAY,
    );
    await expect(itemRow(db, '100004')).rejects.toThrow(/no item/);
    expect(await itemRow(db, '100003')).toMatchObject({ itemState: 'candidate', status: 'ready', step: 'pdp' });
    expect(await itemRow(db, '100005')).toMatchObject({ status: 'ready', step: 'pdp' });
    expect(await itemRow(db, '100002')).toMatchObject({ status: 'idle', step: 'refresh', nextDueAt: later });
    await close();
  });
});

describe('một sản phẩm đi hết các bước', () => {
  it('trang → ảnh → vẽ → try-on → lên app; crawl lại (một tuần sau) không đổi gì thì chỉ hẹn lần sau', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addItem(db, '200001');
    await done(db, a, await leaseOne(db, a, 'pdp'), goodPage(), NOW, { files: ['page.json'] });
    await done(db, a, await leaseOne(db, a, 'images'), imagesOk, NOW, { files: ['images.tgz', 'images.json'] });
    expect(dropped.take()).toEqual([]);
    await done(db, a, await leaseOne(db, a, 'render'), { ok: true }, NOW, {
      files: ['render/default.webp', 'render/do.webp', 'drawings.tgz', 'render.json'],
    });
    // Drawn: no later step reads the cutouts, so they go.
    expect(dropped.take().map(name)).toEqual(['images.tgz', 'images.json']);
    const tryon = await leaseOne(db, a, 'tryon');
    // Each step gets the files it reads, not every one the product has.
    expect(Object.keys(tryon.files).sort()).toEqual(['drawings.tgz', 'page.json', 'render.json']);
    // tryon reads the size chart itself and stores it (sizes.json).
    await done(db, a, tryon, { ok: true }, NOW, {
      files: ['sizes.json', 'tryon/default-top-women.png', 'tryon/do-top-women.png', 'tryon.json'],
    });
    // On the app: the raw drawings go; what the backend takes stays.
    expect(dropped.take().map(name)).toEqual(['drawings.tgz']);
    expect(Object.keys((await itemRow(db, '200001')).files ?? {}).sort()).toEqual([
      'page.json',
      'render.json',
      'render/default.webp',
      'render/do.webp',
      'sizes.json',
      'tryon.json',
      'tryon/default-top-women.png',
      'tryon/do-top-women.png',
    ]);
    expect(await itemRow(db, '200001')).toMatchObject({
      itemState: 'active',
      status: 'idle',
      step: 'refresh',
      priority: 1000,
      nextDueAt: iso(NOW + 7 * DAY),
    });

    // Due a week later: refreshed first; same pictures → numbers updated, next refresh booked, no picture step.
    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    const refresh = await leaseOne(db, a, 'refresh', NOW + 7 * DAY);
    // A refresh reads no file: nothing to download.
    expect(refresh.files).toEqual({});
    await done(db, a, refresh, goodPage({ price: 199_000 }), NOW + 7 * DAY);
    expect(await itemRow(db, '200001')).toMatchObject({
      itemState: 'active',
      status: 'idle',
      nextDueAt: iso(NOW + 14 * DAY),
    });
    expect((await itemRow(db, '200001')).facts).toMatchObject({ price: 199_000 });

    // Sold out: hidden, still refreshed. New pictures: through the picture steps again.
    await wakeDueWorkUseCase(db, NOW + 14 * DAY);
    await done(db, a, await leaseOne(db, a, 'refresh', NOW + 14 * DAY), goodPage({ sizesInStock: 0 }), NOW + 14 * DAY);
    expect(await itemRow(db, '200001')).toMatchObject({ itemState: 'out_of_stock', status: 'idle' });
    await wakeDueWorkUseCase(db, NOW + 21 * DAY);
    await done(
      db,
      a,
      await leaseOne(db, a, 'refresh', NOW + 21 * DAY),
      { ...goodPage(), imageHash: 'i2' },
      NOW + 21 * DAY,
    );
    // New pictures: drawn again, while the app keeps showing it with the old ones.
    expect(await itemRow(db, '200001')).toMatchObject({ itemState: 'active', status: 'ready', step: 'images' });
    await close();
  });

  it('chấm gu ở cuối bước ảnh: đồ chức năng, chưa đẹp hay lỗi mốt thì loại trước khi vẽ (món đang lên app thì rời app); đạt thì vẽ, điểm được giữ', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const score = (looks: number, trend: number, functional = false) => ({
      looks,
      fit: 3,
      trend,
      functional,
      why: 'Áo polo trơn, dễ phối',
    });
    for (const id of ['200101', '200102', '200103', '200104']) await addItem(db, id);
    for (let i = 0; i < 4; i++)
      await done(db, a, await leaseOne(db, a, 'pdp'), goodPage(), NOW, { files: ['page.json'] });
    const tasks = await lease(db, a, 'images', 4);
    // The hub sends its trends text with each images task: what Claude scores against.
    expect(tasks).toHaveLength(4);
    for (const t of tasks) expect(t.input).toMatchObject({ style: { trends: TRENDS } });
    const results: [string, unknown][] = [
      ['200101', { ...imagesOk, style: score(3, 3) }],
      ['200102', { ...imagesOk, style: score(4, 4, true) }],
      ['200103', { ...imagesOk, style: score(2, 3) }],
      ['200104', imagesOk],
    ];
    for (const [id, result] of results) {
      const t = tasks.find((x) => x.key.endsWith(`:${id}`));
      if (!t) throw new Error(`no images task for ${id}`);
      await done(db, a, t, result, NOW);
    }
    expect(await itemRow(db, '200101')).toMatchObject({ step: 'render', status: 'ready', style: score(3, 3) });
    expect(await itemRow(db, '200102')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'style:functional',
      status: 'idle',
      nextDueAt: iso(NOW + 30 * DAY),
      style: score(4, 4, true),
    });
    expect(await itemRow(db, '200103')).toMatchObject({ itemState: 'rejected', rejectReason: 'style:looks' });
    // An agent that does not score (older than the style check): drawn as before.
    expect(await itemRow(db, '200104')).toMatchObject({ step: 'render', status: 'ready', style: null });
    await close();
  });

  it('14 ngày trước Tết mở lại trang 3 ngày một lần', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const jan30 = Date.parse('2027-01-30T08:00:00Z');
    await addItem(db, '200002');
    for (const [kind, result] of [
      ['pdp', goodPage()],
      ['images', imagesOk],
      ['render', { ok: true }],
      ['tryon', { ok: true }],
    ] as const) {
      await done(db, a, await leaseOne(db, a, kind, jan30), result, jan30);
    }
    expect((await itemRow(db, '200002')).nextDueAt).toBe(iso(jan30 + 3 * DAY));
    await close();
  });

  it('bị loại: lần sau chờ lâu gấp đôi; tách nền xong thì vẽ luôn; vẽ hỏng thì chờ người xem; mất 3 lần thì removed', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addItem(db, '300001');
    await done(db, a, await leaseOne(db, a, 'pdp'), goodPage({ sold: 70 }));
    expect(await itemRow(db, '300001')).toMatchObject({
      itemState: 'rejected',
      rejections: 1,
      nextDueAt: iso(NOW + 7 * DAY),
    });
    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    await done(db, a, await leaseOne(db, a, 'refresh', NOW + 7 * DAY), goodPage({ sold: 80 }), NOW + 7 * DAY);
    expect(await itemRow(db, '300001')).toMatchObject({ rejections: 2, nextDueAt: iso(NOW + 21 * DAY) });

    await addItem(db, '300002');
    await done(db, a, await leaseOne(db, a, 'pdp'), goodPage());
    await done(db, a, await leaseOne(db, a, 'images'), imagesOk);
    // Cut out: straight to the drawing (no appeal step since protocol 2).
    expect(await itemRow(db, '300002')).toMatchObject({ itemState: 'candidate', step: 'render', status: 'ready' });
    expect((await lease(db, a, 'render', 5)).map((t) => (t.input as { itemId: string }).itemId)).toEqual(['300002']);

    await addItem(db, '300003');
    await done(db, a, await leaseOne(db, a, 'pdp'), goodPage());
    await done(db, a, await leaseOne(db, a, 'images'), imagesOk);
    await done(db, a, await leaseOne(db, a, 'render'), { ok: false, reason: 'proportions' });
    expect(await itemRow(db, '300003')).toMatchObject({
      itemState: 'needs_review',
      status: 'idle',
      nextDueAt: null,
      rejectReason: 'render:proportions',
    });

    await addItem(db, '300004');
    let at = NOW;
    for (let check = 1; check <= 3; check++) {
      await fail(db, a, await leaseOne(db, a, check === 1 ? 'pdp' : 'refresh', at), 'not_found', at);
      at += DAY;
      await wakeDueWorkUseCase(db, at);
    }
    expect(await itemRow(db, '300004')).toMatchObject({ itemState: 'removed', removedChecks: 3, nextDueAt: null });
    await close();
  });
});

describe('giao việc', () => {
  it('không ai nhận trùng; hết hạn giữ thì máy khác nhận, kết quả của máy cũ bị bỏ; captcha không tính lượt', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const b = await connectAgent(db, 'pc');
    await addItem(db, '400001');
    await addItem(db, '400002');
    const [t1] = await lease(db, a, 'pdp', 1);
    const [t2] = await lease(db, b, 'pdp', 5);
    if (!t1 || !t2) throw new Error('not leased');
    expect(t1.taskId).not.toBe(t2.taskId);
    expect(await lease(db, b, 'pdp', 5)).toEqual([]);

    // A heartbeat keeps the lease; 11 minutes without one and b takes it.
    expect((await extendLeaseUseCase(db, a, { leaseToken: t1.leaseToken }, NOW + 5 * MIN)).leaseUntil).toBe(
      iso(NOW + 15 * MIN),
    );
    // b keeps its own lease alive; only a's runs out.
    await extendLeaseUseCase(db, b, { leaseToken: t2.leaseToken }, NOW + 10 * MIN);
    const late = NOW + 16 * MIN;
    const [retaken] = await lease(db, b, 'pdp', 5, late);
    expect(retaken?.taskId).toBe(t1.taskId);
    expect(await done(db, a, t1, goodPage(), late)).toEqual({ accepted: false });
    await expect(extendLeaseUseCase(db, a, { leaseToken: t1.leaseToken }, late)).rejects.toMatchObject({
      code: 'LEASE_LOST',
    });

    // Captcha on b: straight back to the queue, the attempt not counted.
    if (!retaken) throw new Error('not retaken');
    const itemId = (retaken.input as { itemId: string }).itemId;
    expect(await fail(db, b, retaken, 'captcha', late)).toEqual({ accepted: true });
    expect(await itemRow(db, itemId)).toMatchObject({ status: 'ready', attempts: 1, lastError: 'captcha' });

    // A result that is not what the step returns is refused, and the lease stays b's.
    await expect(done(db, b, t2, { wrong: true }, late)).rejects.toMatchObject({ code: 'INVALID' });
    expect(await done(db, b, t2, goodPage(), late)).toEqual({ accepted: true });

    // A real error: back after a wait; the 5th failure gives up.
    let at = late;
    for (let i = 0; i < 4; i++) {
      const t = await leaseOne(db, a, 'pdp', at);
      await fail(db, a, t, 'error', at);
      at += 60 * MIN;
    }
    expect(await itemRow(db, itemId)).toMatchObject({ status: 'failed', attempts: 5 });
    await close();
  });

  it('máy tắt giữa chừng: trả việc ngay (stopped) không tính lượt, kể cả khi hạn giữ đã hết mà chưa ai nhận lại', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const b = await connectAgent(db, 'pc');
    await addItem(db, '500001');
    await addItem(db, '500002');
    // The app closing: handed back at once, ready for anyone.
    const t1 = await leaseOne(db, a, 'pdp');
    expect(await fail(db, a, t1, 'stopped')).toEqual({ accepted: true });
    expect(await itemRow(db, (t1.input as { itemId: string }).itemId)).toMatchObject({
      status: 'ready',
      attempts: 0,
      lastError: 'stopped',
    });
    // The machine went off; on its next start (lease long gone, nobody took it) it still hands the task back.
    const t2 = await leaseOne(db, b, 'pdp');
    const later = NOW + 60 * MIN;
    expect(await fail(db, b, t2, 'stopped', later)).toEqual({ accepted: true });
    expect(await itemRow(db, (t2.input as { itemId: string }).itemId)).toMatchObject({ status: 'ready', attempts: 0 });
    // Someone else already has it: nothing changes.
    const t3 = await leaseOne(db, a, 'pdp', later);
    const again = await lease(db, b, 'pdp', 5, later + 11 * MIN);
    expect(again.map((t) => t.taskId)).toContain(t3.taskId);
    expect(await fail(db, a, t3, 'stopped', later + 12 * MIN)).toEqual({ accepted: false });
    await close();
  });

  it('hết lượt gói ChatGPT/Claude: việc về hàng đợi, không tính lượt; món ngoài phạm vi bị loại hẳn', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addItem(db, '600001');
    const t = await leaseOne(db, a, 'pdp');
    expect(await fail(db, a, t, 'quota')).toEqual({ accepted: true });
    expect(await itemRow(db, '600001')).toMatchObject({ status: 'ready', attempts: 0, lastError: 'quota' });
    const again = await leaseOne(db, a, 'pdp');
    await done(db, a, again, { ...goodPage(), profile: { category: 'shoes', outOfScope: ['missing_tag: giày'] } });
    expect(await itemRow(db, '600001')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'scope:missing_tag: giày',
      nextDueAt: null,
    });
    await close();
  });

  it('ngân sách D1: quá mức mềm chỉ còn crawl lại món đang lên app; quá mức cứng thì không giao gì', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addItem(db, '500001');
    await setUsage(db, 70_000);
    expect(await lease(db, a, 'pdp')).toEqual([]);
    const stats = await getWorkStatsUseCase(db, BUDGET, NOW);
    expect(stats).toMatchObject({
      open: { pdp: { ready: 1, leased: 0 } },
      budget: { state: 'soft', rowsWritten: 70_000 },
    });
    await close();
  });
});

describe('file trong kho: chỉ giữ cái còn cần', () => {
  // Through every step to the app, each storing its files as a real agent does.
  async function drawn(db: Awaited<ReturnType<typeof openTestDb>>['db'], a: Awaited<ReturnType<typeof connectAgent>>) {
    await addItem(db, '300001');
    await done(db, a, await leaseOne(db, a, 'pdp'), goodPage(), NOW, { files: ['page.json'] });
    await done(db, a, await leaseOne(db, a, 'images'), imagesOk, NOW, { files: ['images.tgz', 'images.json'] });
    await done(db, a, await leaseOne(db, a, 'render'), { ok: true }, NOW, {
      files: ['render/default.webp', 'render/do.webp', 'drawings.tgz', 'render.json'],
    });
    await done(db, a, await leaseOne(db, a, 'tryon'), { ok: true }, NOW, {
      files: ['sizes.json', 'tryon/default-top-women.png', 'tryon/do-top-women.png', 'tryon.json'],
    });
    dropped.take();
  }

  it('bị loại một thời gian rồi đạt lại, ảnh không đổi: lên app ngay, không vẽ lại; loại hẳn thì xoá hết', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await drawn(db, a);
    const kept = (await itemRow(db, '300001')).files;

    // Rating slips at the weekly refresh: turned down for a week; the finished pictures stay.
    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    await done(db, a, await leaseOne(db, a, 'refresh', NOW + 7 * DAY), goodPage({ rating: 3.9 }), NOW + 7 * DAY);
    expect(await itemRow(db, '300001')).toMatchObject({ itemState: 'rejected', files: kept });
    expect(dropped.take()).toEqual([]);

    // Back above the bar, same pictures: on the app again, no picture step.
    const later = NOW + 15 * DAY;
    await wakeDueWorkUseCase(db, later);
    await done(db, a, await leaseOne(db, a, 'refresh', later), goodPage(), later);
    expect(await itemRow(db, '300001')).toMatchObject({ itemState: 'active', step: 'refresh', files: kept });
    expect(await lease(db, a, 'images', 1, later)).toEqual([]);

    // Hopeless now: never looked at again, so every file goes and the page hash with them.
    const after = later + 8 * DAY;
    await wakeDueWorkUseCase(db, after);
    await done(db, a, await leaseOne(db, a, 'refresh', after), goodPage({ rating: 3, reviewCount: 50 }), after);
    expect(await itemRow(db, '300001')).toMatchObject({
      itemState: 'rejected',
      nextDueAt: null,
      files: {},
      dataHash: null,
    });
    expect(dropped.take().map(name).sort()).toEqual(Object.keys(kept ?? {}).sort());
    await close();
  });

  it('trang có bản mới: bản cũ bị xoá; trang báo không còn 3 lần: xoá hết', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await drawn(db, a);
    const oldPage = (await itemRow(db, '300001')).files?.['page.json'];

    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    await done(db, a, await leaseOne(db, a, 'refresh', NOW + 7 * DAY), goodPage({ price: 150_000 }), NOW + 7 * DAY, {
      files: ['page.json'],
    });
    expect(dropped.take()).toEqual([oldPage]);
    expect((await itemRow(db, '300001')).files?.['page.json']).not.toBe(oldPage);

    // At the next weekly refresh the page is gone: looked at again the next day, each time.
    for (const d of [14, 15, 16]) {
      await wakeDueWorkUseCase(db, NOW + d * DAY);
      await fail(db, a, await leaseOne(db, a, 'refresh', NOW + d * DAY), 'not_found', NOW + d * DAY);
    }
    expect(await itemRow(db, '300001')).toMatchObject({ itemState: 'removed', files: {} });
    // The page, size chart, both lists and the four pictures.
    expect(dropped.take()).toHaveLength(8);
    await close();
  });

  it('ảnh đổi thật: vẫn trên app với ảnh cũ trong lúc vẽ lại; vẽ xong thì ảnh cũ mới bị xoá', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await drawn(db, a);
    const old = (await itemRow(db, '300001')).files ?? {};

    await wakeDueWorkUseCase(db, NOW + 7 * DAY);
    const at = NOW + 7 * DAY;
    await done(db, a, await leaseOne(db, a, 'refresh', at), { ...goodPage(), imageHash: 'i2' }, at, {
      files: ['page.json'],
    });
    const redrawing = await itemRow(db, '300001');
    expect(redrawing).toMatchObject({ itemState: 'active', step: 'images', priority: 1000 });
    // The pictures the app shows stay until new ones replace them.
    for (const n of ['render/do.webp', 'tryon/do-top-women.png', 'tryon.json'])
      expect(redrawing.files?.[n]).toBe(old[n]);
    expect(dropped.take()).toEqual([old['page.json']]);

    await done(db, a, await leaseOne(db, a, 'images', at), imagesOk, at, { files: ['images.tgz', 'images.json'] });
    // The red one is no longer sold: the new set has no picture of it.
    await done(db, a, await leaseOne(db, a, 'render', at), { ok: true }, at, {
      files: ['render/default.webp', 'drawings.tgz', 'render.json'],
    });
    await done(db, a, await leaseOne(db, a, 'tryon', at), { ok: true }, at, {
      files: ['sizes.json', 'tryon/default-top-women.png', 'tryon.json'],
    });
    const now = await itemRow(db, '300001');
    expect(now).toMatchObject({ itemState: 'active', step: 'refresh' });
    expect(
      Object.keys(now.files ?? {})
        .filter((n) => n.includes('/'))
        .sort(),
    ).toEqual(['render/default.webp', 'tryon/default-top-women.png']);
    // Every older picture went once its newer set was stored, the red one's too.
    const gone = dropped.take();
    for (const n of ['sizes.json', 'render.json', 'render/do.webp', 'tryon/do-top-women.png', 'tryon.json'])
      expect(gone).toContain(old[n]);
    await close();
  });

  it('lượt giao việc không xong: file nó đã tải lên bị xoá; kết quả gửi lại sau khi đã nhận thì không đụng gì', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const b = await connectAgent(db, 'vps');
    await addItem(db, '300002');

    dropped.take();
    dropped.takeFolders();
    // Failed after uploading: its folder is emptied.
    const first = await leaseOne(db, a, 'pdp');
    await fail(db, a, first, 'error');
    expect(dropped.takeFolders()).toEqual([expect.stringMatching(/^l[\w-]{10}\/$/)]);

    // Ran out, taken by another machine; the late result is not taken and its files go.
    const late = await leaseOne(db, a, 'pdp', NOW + MIN);
    const taken = await leaseOne(db, b, 'pdp', NOW + 12 * MIN);
    expect(await done(db, a, late, goodPage(), NOW + 13 * MIN, { files: ['page.json'] })).toEqual({ accepted: false });
    expect(dropped.take()).toEqual([expect.stringMatching(/^l[\w-]{10}\/page\.json$/)]);

    // Taken, then sent again (a retry after a lost answer): the stored page stays.
    expect(await done(db, b, taken, goodPage(), NOW + 13 * MIN, { files: ['page.json'] })).toEqual({ accepted: true });
    dropped.take();
    expect(await done(db, b, taken, goodPage(), NOW + 14 * MIN, { files: ['page.json'] })).toEqual({ accepted: false });
    expect(dropped.take()).toEqual([]);
    expect((await itemRow(db, '300002')).files?.['page.json']).toBeTruthy();
    await close();
  });
});
