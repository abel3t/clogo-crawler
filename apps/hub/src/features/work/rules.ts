// Phú's hard filters (docs/requirements.md §4) and how long a product they turn down waits before it is looked at
// again: the worse it is, the longer, and every rejection in a row doubles the wait. The hopeless ones (a bad rating
// from enough reviews, almost no sales) are never crawled again, so a keyword finding them again costs nothing.
import type { ProductFacts } from '@clogo-crawler/protocol';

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

// When a product turned down `rejections` times in a row (this one included) is looked at again; null: never.
export function recheckAt(grade: 'near' | 'far' | 'hopeless', rejections: number, now: number): string | null {
  if (grade === 'hopeless') return null;
  const base = grade === 'near' ? RECHECK.nearMs : RECHECK.farMs;
  return new Date(now + Math.min(base * 2 ** Math.max(0, rejections - 1), RECHECK.maxMs)).toISOString();
}
