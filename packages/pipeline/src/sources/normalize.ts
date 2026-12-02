// Turns each source's record into the pipeline's Product (types.ts). Anything that does not fit the standard is
// rejected here with a reason, before any stage sees it.
import { Product, type Variant } from '../types.ts';
import { slug } from '../util.ts';

// What tiktok-shop.mjs (next to this file) produces (only the fields used here).
export type ExtractorRecord = {
  type: 'tiktok_shop_product';
  productId: string;
  url: string | null;
  canonicalUrl: string | null;
  title: string;
  price: { currency: string | null; sale: number | null; original: number | null };
  rating: number | null;
  reviewCount: number | null;
  soldCount: number | null;
  description: string;
  images: string[];
  sizeGuideImage?: string | null;
  variants: {
    colors: {
      name: string;
      image: string | null;
      minPrice: number | null;
      maxPrice: number | null;
      stock: number;
      sizes: string[];
    }[];
  };
  shop: { id: string | null; name: string | null; rating?: number | null } | null;
  tags?: { text: string | null }[];
  specifications: { name: string; value: string }[];
  categories: { name: string }[];
  reviews: { rating: number | null; text: string; variant: string | null; time: string | null }[];
};

// What faclother-be's browser-ingest saved in data/tiktok-pages/<id>.json.
export type BrowserPage = {
  productId: string;
  title: string;
  shopName: string | null;
  sold: number | null;
  rating: number | null;
  reviewCount: number | null;
  price: number | null;
  originalPrice: number | null;
  categories: string[];
  images: string[];
  props: { name: string; values: { value: string; image: string | null }[] }[];
  skus: { props: Record<string, string>; price: number | null; originalPrice: number | null; stock: number | null }[];
  specs: { name: string; value: string }[];
  description: string;
  reviews: { rating: number; body: string; variant: string | null; date: string | null }[];
  readAt: string;
};

const COLOR_RE = /màu|color|colour|mau sac/i;
const SIZE_RE = /size|kích|cỡ|kich co/i;
const https = (u: string | null | undefined) => (u?.startsWith('https://') ? u : null);
const productUrl = (id: string) => `https://shop.tiktok.com/view/product/${id}?region=VN&local=vi`;

// Two colour names can give the same key ("Đen" and "ĐEN"): the later ones get -2, -3.
function uniqueKeys<T extends { name: string }>(list: T[]): (T & { key: string })[] {
  const seen = new Map<string, number>();
  return list.map((c) => {
    const base = slug(c.name);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...c, key: n === 1 ? base : `${base.slice(0, 45)}-${n}` };
  });
}

// The original price only counts when it is a real discount, never below the sale price.
const original = (sale: number | null, orig: number | null) => (sale && orig && orig > sale ? orig : null);

export function fromExtractor(r: ExtractorRecord, crawledAt: string): Product {
  const variants: Variant[] = uniqueKeys(r.variants?.colors ?? []).map((c) => ({
    key: c.key,
    name: c.name,
    image: https(c.image),
    sizes: c.sizes ?? [],
    minPrice: c.minPrice,
    maxPrice: c.maxPrice,
    stock: c.stock ?? null,
  }));
  const sale = r.price?.sale ?? null;
  return Product.parse({
    region: 'vn',
    marketplace: 'tiktok',
    itemId: String(r.productId),
    url: https(r.canonicalUrl) ?? https(r.url) ?? productUrl(String(r.productId)),
    title: r.title.trim(),
    shop: r.shop
      ? { id: r.shop.id ? String(r.shop.id) : null, name: r.shop.name, rating: r.shop.rating ?? null }
      : null,
    badges: (r.tags ?? []).map((t) => t.text).filter((t): t is string => !!t),
    price: sale,
    originalPrice: original(sale, r.price?.original ?? null),
    currency: 'VND',
    rating: r.rating || null,
    reviewCount: r.reviewCount,
    sold: r.soldCount,
    images: (r.images ?? []).map(https).filter((u): u is string => !!u),
    sizeGuideImage: https(r.sizeGuideImage),
    variants,
    description: r.description ?? '',
    specifications: r.specifications ?? [],
    categories: (r.categories ?? []).map((c) => c.name).filter((n) => n !== 'TikTok Shop'),
    reviews: (r.reviews ?? [])
      .filter((v) => v.text && (v.rating == null || v.rating >= 1))
      .map((v) => ({ rating: v.rating ?? null, text: v.text, variant: v.variant, date: v.time?.slice(0, 10) ?? null })),
    crawledAt,
    source: 'crawler',
  });
}

export function fromBrowserPage(p: BrowserPage): Product {
  const colorProp = p.props.find((x) => COLOR_RE.test(x.name)) ?? p.props.find((x) => x.values.some((v) => v.image));
  const sizeProp = p.props.find((x) => x !== colorProp && SIZE_RE.test(x.name));
  const variants: Variant[] = uniqueKeys((colorProp?.values ?? []).map((v) => ({ name: v.value, image: v.image }))).map(
    (c) => {
      const skus = p.skus.filter((s) => colorProp && s.props[colorProp.name] === c.name);
      const prices = skus.map((s) => s.price).filter((x): x is number => x != null);
      return {
        key: c.key,
        name: c.name,
        image: https(c.image),
        sizes: sizeProp
          ? skus
              .filter((s) => (s.stock ?? 0) > 0)
              .map((s) => s.props[sizeProp.name])
              .filter((x): x is string => !!x)
          : [],
        minPrice: prices.length ? Math.min(...prices) : null,
        maxPrice: prices.length ? Math.max(...prices) : null,
        stock: skus.length ? skus.reduce((a, s) => a + (s.stock ?? 0), 0) : null,
      };
    },
  );
  return Product.parse({
    region: 'vn',
    marketplace: 'tiktok',
    itemId: p.productId,
    url: productUrl(p.productId),
    title: p.title.trim(),
    shop: p.shopName ? { id: null, name: p.shopName, rating: null } : null,
    badges: [],
    price: p.price,
    originalPrice: original(p.price, p.originalPrice),
    currency: 'VND',
    rating: p.rating || null,
    reviewCount: p.reviewCount,
    sold: p.sold,
    images: p.images.map(https).filter((u): u is string => !!u),
    variants,
    description: p.description ?? '',
    specifications: p.specs ?? [],
    categories: p.categories ?? [],
    reviews: (p.reviews ?? [])
      .filter((v) => v.rating >= 1 && v.body)
      .map((v) => ({ rating: v.rating, text: v.body, variant: v.variant, date: v.date })),
    crawledAt: p.readAt,
    source: 'browser-page',
  });
}
