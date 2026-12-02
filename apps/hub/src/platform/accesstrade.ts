// The AccessTrade TikTok Shop feed (developers.accesstrade.vn, "tiktokshop_product_feeds"): which products are in the
// affiliate programme, their commission, and whether they are in stock. At most 50 ids a request; a 429 means wait
// about 90 s. Its prices are the shop's list price, not what a buyer pays on TikTok (often 20–30% off): never shown.

export type FeedEntry = { rate: number; inStock: boolean };
export type FeedLookup = (ids: string[]) => Promise<Map<string, FeedEntry>>;

type FeedProduct = { id: string | number; commission?: { rate?: string | number }; has_inventory?: boolean };

const rateOf = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// itemId → commission rate (%) and stock for the ids the feed has; the others are not in the programme. Throws on any
// failure (429 included): the caller keeps those products waiting for its next run.
export function accessTradeLookup(apiKey: string): FeedLookup {
  return async (ids) => {
    const params = new URLSearchParams({ sort_field: 'BEST_SELLERS', limit: String(ids.length) });
    for (const id of ids) params.append('product_ids', id);
    const res = await fetch(`https://api.accesstrade.vn/v2/tiktokshop_product_feeds?${params}`, {
      headers: { Authorization: `Token ${apiKey}` },
    });
    if (!res.ok) throw new Error(`accesstrade: HTTP ${res.status}`);
    const body = (await res.json()) as { status?: boolean; message?: string; data?: { products?: FeedProduct[] } };
    if (body.status === false) throw new Error(`accesstrade: ${body.message ?? 'status false'}`);
    return new Map(
      (body.data?.products ?? []).map((p) => [
        String(p.id),
        { rate: rateOf(p.commission?.rate), inStock: p.has_inventory !== false },
      ]),
    );
  };
}
