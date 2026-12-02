// How fast this machine opens TikTok pages. A steady page every few seconds for hours is what a bot looks like, and it
// got an account banned: the gap varies, the machine takes a longer break every few dozen pages, and stops for the
// day after `perDay` pages. The day's count is kept on disk so a restart does not reset it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type PaceRules = {
  // The gap between two pages: the configured gap, times 1 to `gapSpread`.
  gapSpread: number;
  // A break after this many pages (a random count between the two)...
  breakEvery: [number, number];
  // ...lasting this long (ms, random between the two).
  breakFor: [number, number];
};

export const PACE_RULES: PaceRules = {
  gapSpread: 2.4,
  breakEvery: [25, 40],
  breakFor: [3 * 60_000, 8 * 60_000],
};

const between = ([lo, hi]: [number, number], r: () => number) => lo + (hi - lo) * r();
// The person's own day, not UTC: "tomorrow" is when they would expect it.
const dayOf = (now: number) => new Date(now).toLocaleDateString('sv-SE');

export class Pace {
  private day = '';
  private count = 0;
  private untilBreak: number;
  restUntil = 0;

  constructor(
    private readonly file: string | null,
    public perDay: number,
    private readonly rules: PaceRules = PACE_RULES,
    private readonly random: () => number = Math.random,
  ) {
    if (file && existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as { day?: string; count?: number };
        this.day = saved.day ?? '';
        this.count = saved.count ?? 0;
      } catch {}
    }
    this.untilBreak = Math.round(between(rules.breakEvery, random));
  }

  // Pages opened today.
  today(now = Date.now()) {
    return this.day === dayOf(now) ? this.count : 0;
  }

  // Why no page may be opened now (a break, the day's pages done), or null.
  resting(now = Date.now()): string | null {
    if (this.today(now) >= this.perDay) return `đã mở đủ ${this.perDay} trang hôm nay, mai làm tiếp`;
    if (now < this.restUntil) return `nghỉ giữa giờ, làm tiếp sau ${Math.ceil((this.restUntil - now) / 60_000)} phút`;
    return null;
  }

  // A page was handed out: counted, and a break begins after the last one before it. Returns how long to wait before
  // the next page.
  opened(gapMs: number, now = Date.now()): number {
    const day = dayOf(now);
    if (day !== this.day) {
      this.day = day;
      this.count = 0;
    }
    this.count++;
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ day: this.day, count: this.count }));
    }
    if (--this.untilBreak <= 0) {
      this.restUntil = now + between(this.rules.breakFor, this.random);
      this.untilBreak = Math.round(between(this.rules.breakEvery, this.random));
    }
    return Math.round(gapMs * (1 + (this.rules.gapSpread - 1) * this.random()));
  }
}
