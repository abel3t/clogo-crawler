// Types of what the agent calls in tiktok-shop.mjs (plain JavaScript).
export function extractTiktokProduct(
  router: unknown,
  opts?: { url?: string | null; pageText?: string },
): Record<string, unknown> | null;
export function extractTiktokSearch(
  router: unknown,
  cards: unknown[],
  url: string,
): { items: Record<string, unknown>[] };
export function priceFromText(text: string | null | undefined): number | null;
export function realPrices(prices: number[]): number[];
