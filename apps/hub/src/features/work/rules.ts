// Phú's hard filters (docs/requirements.md §4) and how long a product they turn down waits before it is looked at
// again: the worse it is, the longer, and every rejection in a row doubles the wait. The hopeless ones (a bad rating
// from enough reviews, almost no sales) are never crawled again, so a keyword finding them again costs nothing.
import type { ProductFacts, StyleScore } from '@clogo-crawler/protocol';

export const RULES = { minRating: 4.0, minReviews: 30, minSold: 100, minSizes: 1 } as const;

// Below these the product is not coming back: a rating this low from at least HOPELESS.reviews reviews, or fewer
// sales than HOPELESS.sold.
const HOPELESS = { rating: 3.5, reviews: 10, sold: 10 } as const;
// Within these of every threshold it may pass soon (sales and reviews grow, sizes come back in stock).
const NEAR = { rating: 3.8, reviews: 15, sold: 50 } as const;

const DAY = 86_400_000;
export const RECHECK = { nearMs: 7 * DAY, farMs: 30 * DAY, maxMs: 180 * DAY } as const;

export type Verdict = { pass: true } | { pass: false; reasons: string[]; grade: 'near' | 'far' | 'hopeless' };

// Judges what is known: a search card has no sizes, so only its numbers are checked there.
export function judge(f: ProductFacts): Verdict {
  const reasons: string[] = [];
  if (f.rating !== undefined && f.rating < RULES.minRating) reasons.push('rating');
  if (f.reviewCount !== undefined && f.reviewCount < RULES.minReviews) reasons.push('reviews');
  if (f.sold !== undefined && f.sold < RULES.minSold) reasons.push('sold');
  if (f.sizesInStock !== undefined && f.sizesInStock < RULES.minSizes) reasons.push('sizes');
  if (!reasons.length) return { pass: true };
  const hopeless =
    (f.rating !== undefined && f.rating < HOPELESS.rating && (f.reviewCount ?? 0) >= HOPELESS.reviews) ||
    (f.sold !== undefined && f.sold < HOPELESS.sold);
  if (hopeless) return { pass: false, reasons, grade: 'hopeless' };
  const near =
    (f.rating === undefined || f.rating >= NEAR.rating) &&
    (f.reviewCount === undefined || f.reviewCount >= NEAR.reviews) &&
    (f.sold === undefined || f.sold >= NEAR.sold);
  return { pass: false, reasons, grade: near ? 'near' : 'far' };
}

// The style check's bar (StyleScore, 1-5). Set on 03/12/2026 from 39 products the owner labelled keep or drop: with
// it the AI dropped none they kept (and let 7 of their 14 drops through, all scored 3). The app is worth opening for
// having the pieces people need, plain basics included, so a good product turned away costs more than a plain one
// let in. `fit` is not used: it followed `looks` on every product.
export const STYLE_MIN = { looks: 3, trend: 3 } as const;

// What the style check finds short ('functional', 'looks', 'trend'), empty when it passes.
export function styleMisses(s: Pick<StyleScore, 'looks' | 'trend' | 'functional'>): string[] {
  const misses: string[] = [];
  if (s.functional) misses.push('functional');
  if (s.looks < STYLE_MIN.looks) misses.push('looks');
  if (s.trend < STYLE_MIN.trend) misses.push('trend');
  return misses;
}

// When a product turned down `rejections` times in a row (this one included) is looked at again; null: never.
export function recheckAt(grade: 'near' | 'far' | 'hopeless', rejections: number, now: number): string | null {
  if (grade === 'hopeless') return null;
  const base = grade === 'near' ? RECHECK.nearMs : RECHECK.farMs;
  return new Date(now + Math.min(base * 2 ** Math.max(0, rejections - 1), RECHECK.maxMs)).toISOString();
}
