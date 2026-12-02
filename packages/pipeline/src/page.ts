// What every crawling machine needs: TikTok's pages read into products (search results, product pages) and the
// catalogue's rules. Light: no model, no AI plan, nothing beyond plain Node.

export { fromExtractor } from './sources/normalize.ts';
export { extractTiktokProduct, extractTiktokSearch } from './sources/tiktok-shop.mjs';
export { checkRules, sizesInStock } from './stages/rules.ts';
export type { Product } from './types.ts';
