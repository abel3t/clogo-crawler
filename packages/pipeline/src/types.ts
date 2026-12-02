// The pipeline's own product record. Every source (the desktop crawler's extractor, saved browser pages) is turned
// into this before any stage runs, so stages never look at a source's format.
import { z } from 'zod';

export const Gender = z.enum(['women', 'men', 'unisex']);
export type Gender = z.infer<typeof Gender>;
// The garment slot (taxonomy.yaml `slot`; a test keeps the two lists equal). Named category in code for history.
export const Category = z.enum(['top', 'bottom', 'dress', 'outerwear', 'shoes', 'bag', 'accessory', 'set']);
// Which tab of the app a product belongs to: a top or a bottom the user combines, one garment for the whole body
// (dress, jumpsuit…), or a top and bottom sold together.
export const Outfit = z.enum(['two_piece', 'one_piece', 'set']);
export type Outfit = z.infer<typeof Outfit>;
export const outfitOf = (c: Category): Outfit => (c === 'dress' ? 'one_piece' : c === 'set' ? 'set' : 'two_piece');
export type Category = z.infer<typeof Category>;

const Https = z.string().startsWith('https://');

export const Variant = z.object({
  key: z.string().regex(/^[a-z0-9-]{1,48}$/), // stable within the product: 'den', 'xanh-than'
  name: z.string().min(1),
  image: Https.nullable(),
  sizes: z.array(z.string()),
  minPrice: z.number().nullable(),
  maxPrice: z.number().nullable(),
  stock: z.number().int().nullable(),
});
export type Variant = z.infer<typeof Variant>;

export const Product = z.object({
  region: z.literal('vn'),
  marketplace: z.literal('tiktok'),
  itemId: z.string().regex(/^\d+$/),
  url: Https,
  title: z.string().min(1),
  shop: z
    .object({
      id: z.string().nullable(),
      name: z.string().nullable(),
      rating: z.number().min(0).max(5).nullable().default(null), // shop rating, for the seller filter (§3)
    })
    .nullable(),
  // Badges shown on the listing (Mall, Star shop, Flash sale, Free shipping…): seller status and the trend signal.
  badges: z.array(z.string()).default([]),
  price: z.number().positive().nullable(), // what a buyer pays now (lowest SKU)
  originalPrice: z.number().positive().nullable(), // only when it is a real discount
  currency: z.literal('VND'),
  rating: z.number().min(0).max(5).nullable(),
  reviewCount: z.number().int().nonnegative().nullable(),
  sold: z.number().int().nonnegative().nullable(), // lifetime
  images: z.array(Https),
  // The seller's size chart, a picture (TikTok's size guide): the garment's real measures in cm, which set the try-on
  // picture's scale (crawl requirements 30/11 §6: 8 px/cm). Read from it later, not at crawl time.
  sizeGuideImage: Https.nullable().default(null),
  variants: z.array(Variant),
  description: z.string(),
  specifications: z.array(z.object({ name: z.string(), value: z.string() })),
  categories: z.array(z.string()),
  reviews: z.array(
    z.object({
      rating: z.number().int().min(1).max(5).nullable(), // null: read from the page's text, where stars are icons
      text: z.string(),
      variant: z.string().nullable(),
      date: z.string().nullable(),
    }),
  ),
  crawledAt: z.string(),
  source: z.enum(['crawler', 'browser-page']),
});
export type Product = z.infer<typeof Product>;

export const keyOf = (p: { region: string; marketplace: string; itemId: string }) =>
  `${p.region}:${p.marketplace}:${p.itemId}`;

// Stage results stored per product. `pass` lets it go on, `reject` stops it (with reasons), `done` is for stages
// that only add data.
export type Status = 'pass' | 'reject' | 'done' | 'error';

// A product as a step works on it: its key and its page.
export type Entry = { key: string; product: Product };
