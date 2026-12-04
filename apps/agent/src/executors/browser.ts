// pdp, refresh and search in a real Chrome: the extension (apps/extension) opens the page in this computer's Chrome
// profile, and the extractor (packages/pipeline) reads it. Captchas get three agent attempts, then a manual handover.
import { AgentFailure, type Executor } from '@clogo-crawler/agent-core';
import type { SearchResult } from '@clogo-crawler/protocol';
import { type Bridge, PageFailed, type RawPage } from '../browser/bridge.ts';
import type { Pipeline } from '../pipeline.ts';
import { pageResult } from './shared.ts';

// What TikTok shows for a product that is no longer sold (a region block is told apart by the extension first).
const GONE =
  /không còn (bán|tồn tại)|sản phẩm (này )?không (khả dụng|tồn tại)|no longer available|product (is )?unavailable|has been removed/i;

const searchUrl = (keyword: string) =>
  `https://shop.tiktok.com/vn/s?q=${encodeURIComponent(keyword).replace(/%20/g, '+')}`;

async function open(bridge: Bridge, kind: 'pdp' | 'search', url: string, signal: AbortSignal): Promise<RawPage> {
  try {
    return await bridge.open(kind, url, { signal });
  } catch (err) {
    // 'network': the chosen network was not in effect for the page (extension ensureNetwork): not the task's fault.
    // 'logged_in': the profile was signed in to TikTok when the page came up; handed back untouched, as when stopping.
    if (err instanceof PageFailed) {
      throw new AgentFailure(err.reason === 'logged_in' ? 'stopped' : err.reason, err.message);
    }
    throw err;
  }
}

export function browserPage(p: Pipeline, bridge: Bridge): Executor {
  return async ({ task, dir, log, signal }) => {
    const input = task.input as { itemId: string; url: string; dataHash: string | null };
    const raw = await open(bridge, 'pdp', input.url, signal);
    const record = raw.router
      ? p.extractTiktokProduct(JSON.parse(raw.router), { url: raw.finalUrl, pageText: raw.pageText })
      : null;
    if (!record) {
      if (GONE.test(raw.pageText.slice(0, 5000)))
        throw new AgentFailure('not_found', 'the page says the product is gone');
      throw new AgentFailure('error', 'no product data on the page');
    }
    const product = p.fromExtractor(record, new Date().toISOString());
    log(`${product.title.slice(0, 60)}: ${product.sold ?? '?'} sold, ${product.rating ?? '?'}★`);
    return pageResult(p, product, input.dataHash, dir);
  };
}

const num = (v: number | null, int = false) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? (int ? Math.round(v) : v) : undefined;

export function browserSearch(p: Pipeline, bridge: Bridge): Executor {
  return async ({ task, log, signal }) => {
    const input = task.input as { keyword: string; maxItems: number };
    const url = searchUrl(input.keyword);
    const raw = await open(bridge, 'search', url, signal);
    const router = raw.router ? (JSON.parse(raw.router) as unknown) : null;
    const { items } = p.extractTiktokSearch(router, raw.cards, url);
    // Sponsored cards are TikTok's ads, not its ranking: left out.
    const cards = items.filter((x) => !x.ad && /^\d{5,25}$/.test(x.id)).slice(0, input.maxItems);
    log(`"${input.keyword}": ${cards.length} products (${items.length - cards.length} ads or unreadable left out)`);
    const result: SearchResult = {
      items: cards.map((c) => {
        const rating = num(c.rating);
        return {
          itemId: c.id,
          url: c.url,
          ...(c.title ? { title: c.title } : {}),
          ...(rating !== undefined && rating <= 5 ? { rating } : {}),
          ...(num(c.reviews, true) !== undefined ? { reviewCount: num(c.reviews, true) } : {}),
          ...(num(c.sold, true) !== undefined ? { sold: num(c.sold, true) } : {}),
          ...(num(c.price) !== undefined ? { price: num(c.price) } : {}),
          badges: c.tags,
        };
      }),
    };
    return { result };
  };
}
