// TikTok Shop product page extractor.
//
// The product page ships its data server-rendered in <script id="__MODERN_ROUTER_DATA__">
// (JSON). This turns it into a stable product record: title, prices, rating, reviews,
// sold count, description, variants (colors first), SKUs, tags, shop, shipping,
// specifications, categories and related products with links.
//
// Pure function: no browser, no network — easy to test against a saved page.

export function isTiktokProductUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)tiktok\.com$/i.test(u.hostname)) return false;
    return /\/view\/product\/\d+/.test(u.pathname) || /\/pdp\/[^/]+\/\d+/.test(u.pathname);
  } catch {
    return false;
  }
}

const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const firstUrl = (img) => img?.url_list?.[0] ?? null;
const COLOR_RE = /màu|color|colour|mau sac|颜色/i;
const SIZE_RE = /size|kích|cỡ|kich co|尺码/i;

/** "…/top_choice_star_shop.png~tplv…" -> "Top choice star shop"; hash-named files -> null. */
export function nameFromImageUrl(url) {
  if (!url) return null;
  const file = url.split('?')[0].split('~')[0].split('/').pop() ?? '';
  const base = file.replace(/\.(png|jpe?g|webp|gif|image)$/i, '');
  if (!base || /^[0-9a-f]{20,}$/i.test(base) || !/[a-z]/i.test(base)) return null;
  const words = base
    .replace(/[_-]+/g, ' ')
    .replace(/\bicon\b/i, '')
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}

function findComponents(router) {
  const pages = Object.values(router?.loaderData ?? {}).filter(Boolean);
  for (const p of pages) {
    const list = p?.page_config?.components_map;
    if (Array.isArray(list)) return { page: p, components: list };
  }
  return { page: null, components: [] };
}

function labelTags(marketing) {
  const out = [];
  const seen = new Set();
  for (const labels of Object.values(marketing?.placement_labels ?? {})) {
    for (const l of labels ?? []) {
      const image = firstUrl(l.icon?.light_icon);
      const text = (l.text || '').trim() || nameFromImageUrl(image);
      const key = text || image;
      if (!key || seen.has(key)) continue; // same label shows in several placements
      seen.add(key);
      out.push({ text: text || null, image });
    }
  }
  return out;
}

function relatedProduct(p, group) {
  const pr = p.product_price_info ?? {};
  return {
    group,
    productId: p.product_id,
    title: p.title,
    url: p.seo_url?.canonical_url || `https://shop.tiktok.com/view/product/${p.product_id}`,
    image: firstUrl(p.image),
    price: num(pr.sale_price_decimal),
    originalPrice: num(pr.origin_price_decimal),
    priceText: pr.sale_price_format ? `${pr.sale_price_format}${pr.currency_symbol ?? ''}` : null,
    discount: pr.discount_format || null,
    currency: pr.currency_name || null,
    rating: p.rate_info?.score || null,
    reviewCount: num(p.rate_info?.review_count),
    soldCount: num(p.sold_info?.sold_count),
    shop: p.seller_info ? { id: p.seller_info.seller_id, name: p.seller_info.shop_name } : null,
    tags: labelTags(p.product_marketing_info),
  };
}

/** Keyword badges shown next to the title (text before "Sold by"). */
const BADGE_WORDS = [
  ['Flash sale', /flash\s*sale/i],
  ['Free shipping', /free\s*shipping|freeship|miễn phí vận chuyển/i],
  ['Mall', /\bmall\b/i],
  ['Star shop', /star\s*shop/i],
  ['Top choice', /top\s*choice/i],
  ['LIVE', /\blive\b/i],
  ['Hot', /\bhot\b/i],
  ['Best seller', /best\s*seller|bán chạy/i],
  ['COD', /\bcod\b|thanh toán khi nhận hàng/i],
];

function headerText(pageText) {
  if (!pageText) return '';
  const cut = pageText.search(/\bSold by\b|Bán bởi|Được bán bởi/);
  return cut > 0 ? pageText.slice(0, cut) : pageText.slice(0, 2000);
}

// Any list of review objects in the page data, wherever the page puts it.
function findReviewList(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  if (Array.isArray(node)) {
    if (node.length && node.every((x) => x && typeof x === 'object' && 'review_text' in x)) return node;
    for (const x of node) {
      const found = findReviewList(x, depth + 1);
      if (found.length) return found;
    }
    return [];
  }
  for (const v of Object.values(node)) {
    const found = findReviewList(v, depth + 1);
    if (found.length) return found;
  }
  return [];
}

// The reviews as the page shows them, e.g.
//   "M**w S** · Đã xác minh mua hàng VN quần form đẹp … Mặt hàng: Trắng, 29-(49-55kg) 2024-12-19"
// (English: "· Verified purchase", "Item:"). The stars are icons, not text: rating is null.
export function reviewsFromText(pageText) {
  if (!pageText) return [];
  const t = pageText.replace(/\s+/g, ' ');
  // Each review: " · " after the author, then the text, the item bought and the date.
  const re =
    / · (?:(Đã xác minh mua hàng|Verified purchase) )?(?:[A-Z]{2} )?(.+?)(?: (?:Mặt hàng|Item): (.+?))? (\d{4}-\d{2}-\d{2})(?= |$)/g;
  const out = [];
  for (let m = re.exec(t); m && out.length < 30; m = re.exec(t)) {
    out.push({
      id: null,
      rating: null,
      text: m[2].trim(),
      // Not kept: the crawl stores no reviewer's personal data, only the text and stars (requirements 30/11 §2).
      author: null,
      time: `${m[4]}T00:00:00.000Z`,
      variant: m[3]?.trim() || null,
      images: [],
      verifiedPurchase: !!m[1],
    });
  }
  return out;
}

export function extractTiktokProduct(router, { url = null, pageText = '' } = {}) {
  const { page, components } = findComponents(router);
  const byType = (t) => components.filter((c) => c.component_type === t);
  const infoComp = byType('product_info')[0]?.component_data;
  const p = infoComp?.product_info;
  if (!p) return null;

  // ---- variants: colors first
  const options = (p.sale_props ?? []).map((sp) => ({
    id: sp.prop_id,
    name: sp.prop_name,
    values: (sp.sale_prop_values ?? []).map((v) => ({
      id: v.prop_value_id,
      name: v.prop_value,
      image: firstUrl(v.image),
    })),
  }));
  const colorOpt =
    options.find((o) => COLOR_RE.test(o.name)) ?? options.find((_, i) => p.sale_props[i]?.has_image) ?? null;
  const sizeOpt = options.find((o) => o !== colorOpt && SIZE_RE.test(o.name)) ?? null;

  const skus = (p.skus ?? []).map((s) => {
    const props = Object.fromEntries((s.sku_sale_props ?? []).map((sp) => [sp.prop_name, sp.prop_value]));
    return {
      skuId: s.sku_id,
      color: colorOpt ? (props[colorOpt.name] ?? null) : null,
      size: sizeOpt ? (props[sizeOpt.name] ?? null) : null,
      props,
      price: num(s.price?.sale_price_decimal),
      originalPrice: num(s.price?.origin_price_decimal),
      priceText: s.price?.sale_price_format ? `${s.price.sale_price_format}${s.price.currency_symbol ?? ''}` : null,
      discount: s.price?.discount_format || null,
      stock: s.stock ?? null,
      // `status` only marks the pre-selected SKU; availability is the stock.
      available: (s.stock ?? 0) > 0,
      isDefault: s.sku_id === p.default_sku_id || s.status === 1,
    };
  });

  // Gift options (priceFloor) are neither the price nor a colour.
  const floor = priceFloor(skus.map((s) => s.price).filter((x) => x != null));
  const gift = (s) => s.price != null && s.price < floor;
  const giftColors = new Set(
    (colorOpt?.values ?? [])
      .map((v) => v.name)
      .filter((name) => {
        const mine = skus.filter((s) => s.color === name);
        return mine.length > 0 && mine.every(gift);
      }),
  );

  // Per color: price range and stock across its sizes.
  const colors = (colorOpt?.values ?? [])
    .filter((v) => !giftColors.has(v.name))
    .map((v) => {
      const mine = skus.filter((s) => s.color === v.name);
      const prices = mine.map((s) => s.price).filter((x) => x != null);
      return {
        name: v.name,
        image: v.image,
        minPrice: prices.length ? Math.min(...prices) : null,
        maxPrice: prices.length ? Math.max(...prices) : null,
        stock: mine.reduce((a, s) => a + (s.stock ?? 0), 0),
        sizes: mine
          .filter((s) => s.available)
          .map((s) => s.size)
          .filter(Boolean),
      };
    });

  // ---- price
  const pr = p.price ?? {};
  const skuPrices = skus.map((s) => s.price).filter((x) => x != null && x >= floor);
  const skuOriginals = skus.map((s) => s.originalPrice).filter((x) => x != null);
  const price = {
    currency: pr.currency || skus[0]?.currency || null,
    sale: skuPrices.length ? Math.min(...skuPrices) : num(pr.min_sku_price),
    saleMax: skuPrices.length ? Math.max(...skuPrices) : num(pr.max_sku_price),
    original: skuOriginals.length ? Math.max(...skuOriginals) : num(pr.min_sku_original_price),
    saleText: pr.real_price || null,
    originalText: pr.original_price || null,
    discount: pr.discount || null,
    isRange: !!pr.is_interval_price,
  };

  // ---- reviews
  const ri = infoComp.reviews_info ?? {};
  const ratings = ri.review_ratings ?? {};
  const fromJson = (ri.product_reviews?.length ? ri.product_reviews : findReviewList(router)).map((r) => ({
    id: r.review_id,
    rating: r.review_rating,
    text: r.review_text,
    author: null, // no reviewer's personal data (requirements 30/11 §2)
    time: num(r.review_time) ? new Date(num(r.review_time)).toISOString() : null,
    variant: r.sku_specification || null,
    images: [], // buyers' own photos, which may show them
    verifiedPurchase: !!r.is_verified_purchase,
  }));
  // Since late 2026 the page data often carries no review list although the page shows them: read the shown ones.
  const reviews = fromJson.length ? fromJson : reviewsFromText(pageText);

  // ---- tags
  const tags = [];
  const addTag = (t) => {
    if (!tags.some((x) => (t.text && x.text === t.text) || (t.image && x.image === t.image))) tags.push(t);
  };
  const countdown = p.waist_banner?.tail?.countdown?.target_time;
  if (countdown) addTag({ text: 'Flash sale', endsAt: new Date(num(countdown) * 1000).toISOString() });
  for (const logo of p.promotion_logos ?? []) {
    const image = firstUrl(logo);
    addTag({ text: nameFromImageUrl(image), image });
  }
  if (p.logistic?.free_shipping) addTag({ text: 'Free shipping' });
  const head = headerText(pageText);
  for (const [text, re] of BADGE_WORDS) if (re.test(head)) addTag({ text });
  if (/free\s*shipping|freeship|miễn phí vận chuyển/i.test(pageText) && !tags.some((t) => t.text === 'Free shipping')) {
    addTag({ text: 'Free shipping', note: 'offer shown on page' });
  }

  // ---- description
  const descText = (p.desc_blocks ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => (b.text ?? '').trim())
    .filter(Boolean)
    .join('\n');
  const descImages = (p.desc_blocks ?? [])
    .filter((b) => b.type === 'image')
    .map((b) => firstUrl(b.image))
    .filter(Boolean);

  const lg = p.logistic ?? {};
  const related = byType('feed_list').flatMap((c) =>
    (c.component_data?.products ?? []).map((x) => relatedProduct(x, c.component_data?.title || 'You may also like')),
  );

  return {
    type: 'tiktok_shop_product',
    productId: p.product_id,
    url,
    canonicalUrl: page?.route_info?.canonical_url ?? null,
    title: (p.title ?? '').trim(),
    price,
    rating: p.review?.product_rating ?? ratings.overall_score ?? null,
    reviewCount: num(p.review?.review_count ?? ratings.review_count),
    ratingBreakdown: ratings.rating_result
      ? Object.fromEntries(Object.entries(ratings.rating_result).map(([k, v]) => [k, num(v)]))
      : null,
    soldCount: num(p.sold_count),
    description: descText,
    descriptionImages: descImages,
    images: (p.images ?? []).map(firstUrl).filter(Boolean),
    video: p.header_video?.video_infos?.[0]?.main_url ?? null,
    variants: { colors, sizes: sizeOpt?.values.map((v) => v.name) ?? [], options },
    skus: skus.filter((s) => !gift(s)),
    tags,
    shop: p.seller
      ? {
          id: p.seller.seller_id,
          name: p.seller.name,
          rating: p.seller.rating_value ?? num(p.seller.rating),
          productCount: num(p.seller.product_count),
          avatar: firstUrl(p.seller.avatar),
        }
      : null,
    shipping: {
      freeShipping: !!lg.free_shipping,
      fee: lg.shipping_fee?.price_str ?? null,
      feeValue: num(lg.shipping_fee?.price_val),
      minDays: lg.delivery_min_days ?? null,
      maxDays: lg.delivery_max_days ?? null,
      estimate: lg.lead_time ?? null,
      method: lg.delivery_name ?? null,
    },
    specifications: (p.specifications ?? []).map((s) => ({ name: s.name, value: s.value })),
    categories: (byType('bread_crumbs')[0]?.component_data?.bread_crumbs ?? []).map((b) => ({
      name: b.name,
      url: b.link,
    })),
    sizeGuideImage: firstUrl(p.size_guide?.image),
    reviews,
    reviewsHaveMore: !!ri.has_more,
    related,
  };
}

// ------------------------------------------------------------------ search results
// https://shop.tiktok.com/vn/s?q=<keyword>: the products TikTok ranks for a keyword. Read in the order shown, sponsored
// ones marked (the pipeline drops them), from the page data when it has a product list, else from the cards on screen.

export function isTiktokSearchUrl(url) {
  try {
    const u = new URL(url);
    return (
      /(^|\.)shop\.tiktok\.com$/.test(u.hostname) && /^\/[a-z]{2}\/s\/?$/.test(u.pathname) && u.searchParams.has('q')
    );
  } catch {
    return false;
  }
}

const AD_RE = /(^|\s)(Ad|Ads|Sponsored|Quảng cáo|Tài trợ)(\s|$)/;

// Labels TikTok puts on a result card ("Xu Hướng", "Đồ Thu Đông", "Mall"…; "11.11" is not kept), by kind: trend and season are
// what the catalog wants to catch; deal and seller are context.
export const SEARCH_TAGS = [
  { tag: 'Xu hướng', kind: 'trend', re: /xu\s*hướng|trending|\btrend\b|thịnh hành|hot\s*trend/i },
  { tag: 'Bán chạy', kind: 'trend', re: /bán chạy|best\s*seller|top\s*\d+\s*bán chạy/i },
  // TikTok's Lunar New Year campaign ("Đồ Tết", "Sắm Tết"): read from the badge, not the title, like the others.
  { tag: 'Tết', kind: 'season', re: /tết|năm mới|du xuân|new\s*year|lunar/i },
  { tag: 'Thu đông', kind: 'season', re: /thu\s*đông|autumn|winter|mùa đông/i },
  { tag: 'Xuân hè', kind: 'season', re: /xuân\s*hè|mùa hè|summer/i },
  { tag: 'Mall', kind: 'seller', re: /(^|\s)mall(\s|$)/i },
  { tag: 'Star Shop', kind: 'seller', re: /star\s*shop/i },
  { tag: 'Deal', kind: 'deal', re: /(^|\s)(deal|flash sale)(\s|$)/i },
  { tag: 'Free shipping', kind: 'deal', re: /free\s*shipping|freeship|miễn phí vận chuyển/i },
];
// The tags of a card, from its chips and its badges' texts. Not from the title: a seller writing "thu đông" in a title
// is not TikTok putting the product in its autumn-winter campaign.
export function searchTags(labels = []) {
  const hay = labels.filter(Boolean).join(' · ');
  return SEARCH_TAGS.filter((t) => t.re.test(hay)).map((t) => t.tag);
}

// The campaign badges TikTok draws before a result's name ("Xu Hướng", "Đồ Thu Đông", "11.11"): pictures with no text
// and no alt, in the page data as placement_labels (label_type BIG_SALE, placement BEFORE_NAME) with an icon only.
// The same picture means the same badge, so a badge is known by its picture (iconKey); the pipeline reads each new
// picture's words once (macOS Vision) and keeps them. Text labels ("Deal", "Free shipping") come with their text.
export const iconKey = (url) => {
  if (!url) return null;
  const path = String(url).split('?')[0];
  return path.match(/\/([^/~]+)~/)?.[1] ?? path.split('/').pop() ?? null;
};

function searchBadges(marketing) {
  const out = [];
  const seen = new Set();
  for (const labels of Object.values(marketing?.placement_labels ?? {})) {
    for (const l of labels ?? []) {
      const icon = firstUrl(l.icon?.light_icon);
      const text = (l.text || '').trim() || null;
      const key = text ?? iconKey(icon);
      if (!key || seen.has(key)) continue; // same label in several placements
      seen.add(key);
      let da = {};
      try {
        da = JSON.parse(l.da_info || '{}');
      } catch {}
      const feature = Object.fromEntries((l.feature ?? []).map((f) => [f.property_name, f.property_value]));
      out.push({
        text,
        icon: text ? null : icon,
        type: da.label_type ?? null,
        campaign: feature.promotion_id ?? null, // "Trendy", "D11"…
      });
    }
  }
  return out;
}

// "40.1K sold", "310,6K đã bán", "Đã bán 1,2 N", "8.4K+ views…" (not sold) → number.
export function soldFromText(text) {
  const m =
    text.match(/([\d.,]+)\s*([KkMm]|N|Tr)?\+?\s*(?:sold|đã bán)/i) ??
    text.match(/(?:Đã bán|Sold)\s*([\d.,]+)\s*([KkMm]|N|Tr)?\+?/i);
  if (!m) return null;
  const unit = (m[2] ?? '').toLowerCase();
  const mult = unit === 'k' || unit === 'n' ? 1e3 : unit === 'm' || unit === 'tr' ? 1e6 : 1;
  // "40.1K" / "40,1K": a decimal mark when a unit follows; "1.234" alone is a thousands separator.
  const n = mult > 1 ? Number(m[1].replace(',', '.')) : Number(m[1].replace(/[.,]/g, ''));
  return Number.isFinite(n) ? Math.round(n * mult) : null;
}

// A shop may sell a gift or a sample as one more option at 1–1.000 ₫ ("áo tube màu ngẫu nhiên 1đ"): it is not what the
// product costs (as the lowest price it would show the product at 1 ₫), nor a colour of it. Left out: prices under
// 1.000 ₫ or a tenth of the middle one. If every option is that cheap, none is left out. Returns the lowest real price.
export function priceFloor(prices) {
  if (!prices.length) return 0;
  const sorted = [...prices].sort((a, b) => a - b);
  const floor = Math.max(1000, sorted[Math.floor(sorted.length / 2)] / 10);
  return prices.some((x) => x >= floor) ? floor : 0;
}
export const realPrices = (prices) => prices.filter((x) => x >= priceFloor(prices));

// The price a search card shows the buyer, from its text: "₫98.349" or "98.349₫" (dots group thousands). The first
// one is the price to pay; a struck-out original comes after it.
export function priceFromText(text) {
  const m = (text ?? '').match(/(?:₫|đ)\s*(\d{1,3}(?:[.,]\d{3})+|\d+)|(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:₫|đ)/i);
  if (!m) return null;
  const n = Number((m[1] ?? m[2]).replace(/[.,]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Product-like objects anywhere in the page data, in document order: { product_id, title|product_name|name, … }.
function findProducts(node, out = new Map(), depth = 0) {
  if (!node || typeof node !== 'object' || depth > 14) return out;
  if (Array.isArray(node)) {
    for (const x of node) findProducts(x, out, depth + 1);
    return out;
  }
  const id = node.product_id ?? node.productId;
  const title = node.title ?? node.product_name ?? node.name;
  if (id != null && /^\d{10,}$/.test(String(id)) && typeof title === 'string' && title && !out.has(String(id))) {
    const ad = !!(node.is_ad || node.isAd || node.ad_info || node.ad_label || node.is_ads);
    const sold = num(
      node.sold_count ?? node.sold ?? node.sale_count ?? node.product_sold_count ?? node.sold_info?.sold_count,
    );
    const reviews = num(node.review_count ?? node.rate_info?.review_count);
    let rating = num(node.rating ?? node.rate_info?.score ?? node.product_rating);
    // The price as the product page has it (sale_price_decimal, what the buyer pays now), else a plain number.
    const price = num(
      node.product_price_info?.sale_price_decimal ?? node.price_info?.sale_price_decimal ?? node.sale_price_decimal,
    );
    if (rating === 0 && !reviews) rating = null; // "0" stars = no review yet
    out.set(String(id), {
      id: String(id),
      title,
      sold: Number.isFinite(sold) ? sold : null,
      rating: Number.isFinite(rating) ? rating : null,
      reviews: Number.isFinite(reviews) ? reviews : null,
      price: Number.isFinite(price) && price > 0 ? price : null,
      ad,
      badges: searchBadges(node.product_marketing_info),
    });
  }
  for (const v of Object.values(node)) findProducts(v, out, depth + 1);
  return out;
}

/**
 * @param router  __MODERN_ROUTER_DATA__ (may be null)
 * @param cards   [{ id, url, text, image }] from the page, in display order (see collectSearchCards)
 */
export function extractTiktokSearch(router, cards, url) {
  const keyword = (() => {
    try {
      return new URL(url).searchParams.get('q');
    } catch {
      return null;
    }
  })();
  const fromJson = router ? findProducts(router) : new Map();
  const list = cards?.length
    ? cards.map((c) => {
        const j = fromJson.get(c.id);
        const rating = c.text.match(/(?:^|\s)([1-5][.,]\d)(?:\s|★|$)/);
        // Results loaded while scrolling are not in the page data: their badges are the pictures in the card's name.
        const badges = j?.badges?.length
          ? j.badges
          : (c.icons ?? []).map((icon) => ({ text: null, icon, type: null, campaign: null }));
        return {
          id: c.id,
          url: c.url,
          title: j?.title ?? c.title ?? null,
          sold: j?.sold ?? soldFromText(c.text),
          rating: j?.rating ?? (rating ? Number(rating[1].replace(',', '.')) : null),
          reviews: j?.reviews ?? null,
          price: j?.price ?? priceFromText(c.text),
          ad: !!j?.ad || AD_RE.test(c.text) || (c.labels ?? []).some((l) => AD_RE.test(l)),
          tags: searchTags([...(c.labels ?? []), ...badges.map((b) => b.text)]),
          badges,
          labels: c.labels ?? [],
          image: c.image ?? null,
          text: c.text,
        };
      })
    : [...fromJson.values()].map((j) => ({
        ...j,
        url: `https://shop.tiktok.com/view/product/${j.id}?region=VN`,
        tags: searchTags(j.badges.map((b) => b.text)),
        labels: [],
        image: null,
        text: null,
      }));
  return {
    type: 'tiktok_search',
    url,
    keyword,
    items: list.map((x, i) => ({ ...x, rank: i + 1 })),
    source: cards?.length ? 'cards' : 'data',
  };
}
