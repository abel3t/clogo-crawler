import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { Keywords } from '../src/db/schema.ts';
import { groupPriority, inSeason, parseKeywordsFile } from '../src/features/work/keywords-file.ts';
import { TET_BADGE_BONUS } from '../src/features/work/schema.ts';
import { addKeywordsSchema, addKeywordsUseCase } from '../src/features/work/usecases/add-keywords.ts';
import { runGateUseCase } from '../src/features/work/usecases/run-gate.ts';
import { syncKeywordsUseCase } from '../src/features/work/usecases/sync-keywords.ts';
import { openTestDb } from './db.ts';
import { card, connectAgent, DAY, done, itemRow, lease, leaseOne, NOW } from './work.ts';

const iso = (ms: number) => new Date(ms).toISOString();

describe('cổng AccessTrade', () => {
  it('món search thấy chờ ở cổng; có trong feed và có hoa hồng mới được crawl trang, không có thì chờ 30 ngày tra lại', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addKeywordsUseCase(db, addKeywordsSchema.parse({ keywords: [{ keyword: 'áo len', group: 'x' }] }), NOW);
    const search = await leaseOne(db, a, 'search');
    await done(db, a, search, { items: [card('110001'), card('110002'), card('110003')] }, NOW, { gated: true });
    // Nothing for the agents until the gate has looked.
    expect(await lease(db, a, 'pdp', 5)).toEqual([]);

    const asked: string[][] = [];
    const feed = async (ids: string[]) => {
      asked.push(ids);
      return new Map([
        ['110001', { rate: 6.5, inStock: true }],
        ['110002', { rate: 0, inStock: true }],
      ]);
    };
    expect(await runGateUseCase(db, feed, NOW)).toEqual({ checked: 3, passed: 1, rejected: 2, error: null });
    expect(asked).toHaveLength(1);
    expect(await itemRow(db, '110001')).toMatchObject({ step: 'pdp', status: 'ready', commissionRate: 6.5 });
    expect(await itemRow(db, '110003')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'gate',
      step: 'gate',
      status: 'idle',
      nextDueAt: iso(NOW + 30 * DAY),
    });
    expect((await lease(db, a, 'pdp', 5)).map((t) => (t.input as { itemId: string }).itemId)).toEqual(['110001']);
    await close();
  });

  it('feed lỗi (429): dừng lượt này, món vẫn chờ ở cổng cho lượt sau', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    await addKeywordsUseCase(db, addKeywordsSchema.parse({ keywords: [{ keyword: 'quần', group: 'x' }] }), NOW);
    await done(db, a, await leaseOne(db, a, 'search'), { items: [card('120001')] }, NOW, { gated: true });
    const broken = async () => {
      throw new Error('accesstrade: HTTP 429');
    };
    expect(await runGateUseCase(db, broken, NOW)).toMatchObject({ checked: 0, error: 'Error: accesstrade: HTTP 429' });
    expect(await itemRow(db, '120001')).toMatchObject({ step: 'gate', status: 'ready' });
    await close();
  });
});

describe('từ khoá từ reference/keywords.txt', () => {
  const file = readFileSync(fileURLToPath(new URL('../../../reference/keywords.txt', import.meta.url)), 'utf8');

  it('đọc nhóm theo mùa (cả mùa vắt qua năm); nhóm đúng mùa trước, quanh năm sau, trái mùa cuối', () => {
    const groups = parseKeywordsFile(file);
    expect(groups.map((g) => [g.name, g.months])).toEqual([
      ['đồ tết', [11, 2]],
      ['đồ tết thêm', [11, 2]],
      ['thu đông', [9, 2]],
      ['đi biển, du lịch', [1, 12]],
      ['xuân hè', [3, 8]],
      ['quanh năm', null],
      ['bỏ', null],
    ]);
    expect(groups[0]?.keywords).toContain('áo dài cách tân nữ');
    expect(inSeason([11, 2], 1)).toBe(true);
    expect(inSeason([11, 2], 6)).toBe(false);
    const [tet, , autumn, beach, summer, always] = groups;
    if (!tet || !autumn || !beach || !summer || !always) throw new Error('groups');
    expect(beach.keywords).toContain('set đi biển nữ');
    expect(summer.keywords).not.toContain('set đi biển nữ');
    // December: beach trips after Tết and autumn, before the all-year basics; and in June too.
    expect([
      groupPriority(tet, 0, 12),
      groupPriority(autumn, 2, 12),
      groupPriority(beach, 3, 12),
      groupPriority(summer, 4, 12),
    ]).toEqual([300, 280, 270, 0]);
    expect(groupPriority(always, 5, 12)).toBe(100);
    expect(groupPriority(beach, 3, 6)).toBeGreaterThan(groupPriority(always, 5, 6));
  });

  it('đồng bộ: thêm từ khoá mới; chạy lại không đổi gì thì không ghi dòng nào; sang mùa khác thì đổi ưu tiên', async () => {
    const { db, meter, close } = await openTestDb();
    const first = await syncKeywordsUseCase(db, file, NOW);
    expect(first?.keywords).toBe(first?.changed);
    const [tet] = await db.select().from(Keywords).where(eq(Keywords.keyword, 'áo dài cách tân nữ'));
    expect(tet).toMatchObject({ keywordGroup: 'đồ tết', priority: 300, status: 'ready', step: 'search' });

    meter.reset();
    expect(await syncKeywordsUseCase(db, file, NOW + DAY)).toMatchObject({ changed: 0 });
    expect(meter.written).toBe(0);

    // March: Tết and autumn groups out of season, spring/summer in.
    const march = await syncKeywordsUseCase(db, file, Date.parse('2027-03-01T03:00:00Z'));
    expect(march?.changed).toBeGreaterThan(0);
    const [after] = await db.select().from(Keywords).where(eq(Keywords.keyword, 'áo dài cách tân nữ'));
    expect(after?.priority).toBe(0);
    await close();
  });

  it('[bỏ]: từ khoá không search nữa, món nó tìm mà chưa crawl trang thì bị loại; chuyển lên lại thì search tiếp', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const kept = '[quanh năm]\náo len nữ\n';
    await syncKeywordsUseCase(db, `${kept}áo giữ nhiệt nam\n`, NOW);
    const search = (await lease(db, a, 'search', 5)).find(
      (t) => (t.input as { keyword: string }).keyword === 'áo giữ nhiệt nam',
    );
    if (!search) throw new Error('search');
    await done(db, a, search, { items: [card('130001'), card('130002')] }, NOW);

    const retired = await syncKeywordsUseCase(db, `${kept}[bỏ]\náo giữ nhiệt nam\n`, NOW + DAY);
    expect(retired?.dropped).toBe(2);
    const [row] = await db.select().from(Keywords).where(eq(Keywords.keyword, 'áo giữ nhiệt nam'));
    expect(row).toMatchObject({ keywordGroup: 'bỏ', status: 'idle', nextDueAt: null });
    expect(await itemRow(db, '130001')).toMatchObject({
      itemState: 'rejected',
      rejectReason: 'keyword',
      nextDueAt: null,
    });
    // A keyword new to the hub listed under [bỏ] is never searched either.
    await syncKeywordsUseCase(db, `${kept}[bỏ]\náo giữ nhiệt nam\nđồ tập gym\n`, NOW + DAY);
    expect((await lease(db, a, 'search', 5)).map((t) => (t.input as { keyword: string }).keyword)).not.toContain(
      'đồ tập gym',
    );

    await syncKeywordsUseCase(db, `${kept}áo giữ nhiệt nam\n`, NOW + 2 * DAY);
    const [back] = await db.select().from(Keywords).where(eq(Keywords.keyword, 'áo giữ nhiệt nam'));
    expect(back).toMatchObject({ keywordGroup: 'quanh năm', status: 'ready' });
    await close();
  });

  it('đổi nhóm hay sang mùa: món từ khoá tìm được mà chưa đọc trang dịch ưu tiên theo, giữ phần cộng huy hiệu Tết', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    // December (NOW): spring/summer is out of season, its keyword at 0.
    const summer = '[xuân hè: 3-8]\nset đi biển nữ\n[quanh năm]\náo len nữ\n';
    await syncKeywordsUseCase(db, summer, NOW);
    const search = (await lease(db, a, 'search', 5)).find(
      (t) => (t.input as { keyword: string }).keyword === 'set đi biển nữ',
    );
    if (!search) throw new Error('search');
    await done(db, a, search, { items: [card('140001'), card('140002', { badges: ['Đồ Tết'] })] }, NOW);
    expect(await itemRow(db, '140001')).toMatchObject({ priority: 0 });
    expect(await itemRow(db, '140002')).toMatchObject({ priority: TET_BADGE_BONUS });

    // The beach keyword made all-year (Nha Trang has beach weather in December).
    const moved = await syncKeywordsUseCase(db, '[quanh năm]\nset đi biển nữ\náo len nữ\n', NOW + DAY);
    expect(moved?.moved).toBe(2);
    expect(await itemRow(db, '140001')).toMatchObject({ priority: 100 });
    expect(await itemRow(db, '140002')).toMatchObject({ priority: 100 + TET_BADGE_BONUS });

    // Nothing changed: nothing moves.
    expect(await syncKeywordsUseCase(db, '[quanh năm]\nset đi biển nữ\náo len nữ\n', NOW + 2 * DAY)).toMatchObject({
      changed: 0,
      moved: 0,
    });
    await close();
  });

  it('cron 5 phút: deploy đầu hay file đổi thì nạp ngay; sang tháng thì xếp lại mùa; không có gì mới thì chỉ đọc 1 dòng', async () => {
    const { db, meter, close } = await openTestDb();
    const cron = (text: string, at: number) => syncKeywordsUseCase(db, text, at, { onlyIfChanged: true });
    // First deploy: the table is empty, synced on the first run.
    expect(await cron(file, NOW)).toMatchObject({ keywords: expect.any(Number) });
    expect((await db.select().from(Keywords)).length).toBeGreaterThan(100);

    meter.reset();
    expect(await cron(file, NOW + 5 * 60_000)).toBeNull();
    expect(meter).toMatchObject({ read: 1, written: 0 });

    // A deploy with a keyword added.
    const added = await cron(`${file}\nváy nhung đỏ\n`, NOW + 10 * 60_000);
    expect(added?.changed).toBe(1);
    expect(await cron(`${file}\nváy nhung đỏ\n`, NOW + 15 * 60_000)).toBeNull();

    // A new month in Vietnam (UTC still says February): the seasons are reordered.
    const march = await cron(`${file}\nváy nhung đỏ\n`, Date.parse('2027-02-28T17:05:00Z'));
    expect(march?.changed).toBeGreaterThan(0);
    const [tet] = await db.select().from(Keywords).where(eq(Keywords.keyword, 'áo dài cách tân nữ'));
    expect(tet?.priority).toBe(0);
    await close();
  });
});
