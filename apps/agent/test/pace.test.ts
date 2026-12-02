import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Pace } from '../src/browser/pace.ts';

const rules = { gapSpread: 2, breakEvery: [3, 3] as [number, number], breakFor: [60_000, 60_000] as [number, number] };
const T = new Date('2026-12-02T10:00:00+07:00').getTime();

describe('nhịp mở trang TikTok', () => {
  it('khoảng cách giữa hai trang đổi ngẫu nhiên; vài trang thì nghỉ; đủ số trang trong ngày thì mai mới mở tiếp', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'pace-')), 'pace.json');
    let r = 0;
    const p = new Pace(file, 5, rules, () => r);
    // gap × 1 … gap × gapSpread
    expect(p.opened(5000, T)).toBe(5000);
    r = 1;
    expect(p.opened(5000, T + 10_000)).toBe(10_000);
    expect(p.resting(T + 20_000)).toBeNull();
    // The third page starts a one-minute break.
    p.opened(5000, T + 20_000);
    expect(p.resting(T + 30_000)).toMatch(/nghỉ giữa giờ/);
    expect(p.resting(T + 81_000)).toBeNull();
    p.opened(5000, T + 90_000);
    p.opened(5000, T + 100_000);
    expect(p.today(T + 100_000)).toBe(5);
    expect(p.resting(T + 200_000)).toMatch(/đủ 5 trang hôm nay/);
    // A restart keeps the day's count.
    expect(new Pace(file, 5, rules).resting(T + 200_000)).toMatch(/đủ 5 trang/);
    // The next day starts again.
    expect(p.resting(T + 24 * 3_600_000)).toBeNull();
  });
});
