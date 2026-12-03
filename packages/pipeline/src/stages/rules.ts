// ② Rules (requirements §3 hard filters): free and run every time (the numbers change with every crawl). The slot
// must be readable, nothing prohibited or outside the catalog, enough sales and a good rating. Every rejection
// carries a reason code (reasons.ts).

import { classifyProduct } from '../classify.ts';
import { MARKETPLACES, MVP, outsidePrice, RULES } from '../config.ts';
import { type Reason, reason } from '../reasons.ts';
import type { Product } from '../types.ts';

// Prohibited (§3): counterfeit signals, adult, uniforms, bulk / wholesale lots → policy_flag.
export const PROHIBITED =
  /(đồng phục|rep 1:1|hàng rep|like auth|super fake|replica|fake 1|sỉ|bán buôn|combo \d+|nội y|đồ lót|áo lót|áo ngực|quần lót|quần chip|bra\b|sexy|gợi cảm 18)/iu;
// Outside the catalog: no slot a FaClother outfit has (kids' and family sets — "áo dài đôi mẹ và bé" —, maternity, sleep and shapewear, fabric by the metre,
// livestream order slots, warranty cards) → missing_tag.
export const OUT_OF_SCOPE =
  /((?<!\p{L})(tã|bỉm)(?!\p{L})|cho bé|bé yêu|bé trai|bé gái|trẻ em|mẹ và bé|mẹ và con|mẹ con|bố con|bố và con|cho con|cả nhà|gia đình|^\s*vải(?!\p{L})|miếng dán|dán ngực|đồ ngủ|váy ngủ|đầm ngủ|mặc ngủ|đi ngủ|pijama|pyjama|độn mông|độn hông|độn ngực|gen nịt|nịt bụng|định hình|mặc trong váy|quần mặc váy|quần bầu|đầm bầu|váy bầu|thẻ bảo hành|bảo hành vip|hỗ trợ sau bán|quà tặng|thẻ sản phẩm|the san pha?m|chốt live|chot live|link live|đơn live|áo tắm|áo bơi|bikini|đồ bơi|áo mưa|áo choàng|áo điều hòa|áo điều hoà|búp bê|labubu|dàn áo|tay áo chống nắng|tay áo đạp xe|ống tay thể thao|ống tay chống nắng|ống tay đạp xe|mẹ bầu|bà bầu|cho bầu|lửng bầu|legging bầu|mặc nhà|ở nhà|váy cưới|đầm cưới|cosplay|hóa trang|hoá trang)/iu;

// Clothes for a function, not for an outfit (03/12: a thermal hoodie with a face mask and a gym compression set went
// live and looked out of place among the fashion): a face mask built in, compression wear. Narrow on purpose: "áo
// giữ nhiệt" is also a fashion turtleneck (lace collar, rabbit-fur knit) and a jogger's title may say "tập gym";
// whether those look right is the style check's call, not a word's.
export const FUNCTIONAL = /(khẩu trang|bó cơ|compression|pro ?combat|combat ?pro)/iu;

// `unknown`: a hard filter the page gave no data for (no shop rating, no review dates). Not a rejection, but counted
// in the run report so a gap in the extractor shows.
export type RulesData = { gender?: string; category?: string; reasons: Reason[]; unknown: string[] };

const DAY_MS = 86_400_000;
// Sizes in stock across all colours ("S", "s " and "S" are one size).
export const sizesInStock = (p: Product) =>
  new Set(p.variants.flatMap((v) => v.sizes.map((s) => s.trim().toLowerCase())).filter(Boolean)).size;
// Days between the oldest dated review shown and the crawl: a lower bound of the listing's age. null without dates.
// Not a rule any more (14/11): only the few reviews TikTok shows first are read, so their dates say little; trust is
// the review count and the stars.
export function listingDays(p: Product): number | null {
  const times = p.reviews.map((r) => (r.date ? Date.parse(r.date) : Number.NaN)).filter(Number.isFinite);
  return times.length ? (Date.parse(p.crawledAt) - Math.min(...times)) / DAY_MS : null;
}

export function checkRules(p: Product): RulesData {
  const reasons: Reason[] = [];
  const unknown: string[] = [];
  if (MARKETPLACES[p.marketplace]?.imagePolicy === 'exclude')
    reasons.push(reason('policy_flag', 'sàn đang bị loại (image_policy)'));
  const cls = classifyProduct(p.title, p.categories);
  if (PROHIBITED.test(p.title)) reasons.push(reason('policy_flag', 'tiêu đề có từ bị cấm'));
  if (OUT_OF_SCOPE.test(p.title)) reasons.push(reason('missing_tag', 'không thuộc slot nào của catalog'));
  if (FUNCTIONAL.test(p.title)) reasons.push(reason('missing_tag', 'đồ chức năng (khẩu trang liền áo, bó cơ)'));
  if (!cls) reasons.push(reason('missing_tag', 'không xếp được slot (hoặc là set nhiều món)'));
  else if (!MVP.slots.includes(cls.category) || MVP.exclude?.test(p.title))
    reasons.push(
      reason('missing_tag', `ngoài phạm vi catalog (${cls.category}): chỉ áo, quần, chân váy, váy đầm, áo khoác, set`),
    );
  if (!p.images.length) reasons.push(reason('no_clean_image', 'không có ảnh'));
  if (outsidePrice(p.price)) reasons.push(reason('price_outlier', 'ngoài khoảng giá của lượt crawl'));
  if (!p.rating || p.rating < RULES.minRating) reasons.push(reason('low_rating'));
  if ((p.sold ?? 0) < RULES.minSold) reasons.push(reason('low_sales'));
  if ((p.reviewCount ?? 0) < RULES.minReviews) reasons.push(reason('low_rating', `dưới ${RULES.minReviews} đánh giá`));
  // The shop's rating is kept (requirements §5 shop_rating) but filters nothing: the Phase 1 hard filters (§3) are
  // the product's stars, reviews, sales and stock. The MVP's "shop ≥ 4.6" (14/11) turned away half of the products
  // that pass them (median 4.6★, 14.6k sold).
  const sizes = sizesInStock(p);
  if (sizes < RULES.minSizes) reasons.push(reason('out_of_stock', `còn ${sizes} size`));
  return { gender: cls?.gender, category: cls?.category, reasons, unknown };
}

// One product's rules, stored; skipped when already judged on the same product and rules. True when it passes.
