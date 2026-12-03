// What the executors share: a product's folders packed into one file between steps (one R2 write instead of dozens),
// and the pipeline's absolute paths made portable between machines.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { AgentFailure } from '@clogo-crawler/agent-core';
import type { PageResult } from '@clogo-crawler/protocol';
import type { Pipeline, Product } from '../pipeline.ts';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// A folder under the pipeline's data folder ("images/<itemId>") into `out` (.tgz), then removed: the next step,
// maybe on another machine, gets it from the hub.
export function pack(p: Pipeline, folder: string, out: string) {
  if (!existsSync(join(p.dataDir, folder))) throw new AgentFailure('error', `nothing at ${folder}`);
  const r = spawnSync('tar', ['-czf', out, '-C', p.dataDir, folder]);
  if (r.status !== 0) throw new AgentFailure('error', `tar: ${String(r.stderr).slice(0, 200)}`);
  rmSync(join(p.dataDir, folder), { recursive: true, force: true });
  return out;
}

// Only these files of the pipeline's data folder (absolute paths under it, in `folder`) into `out` (.tgz): what the
// next step or the app needs, not the step's scratch work. The caller removes the folder once everything is packed.
export function packOnly(p: Pipeline, folder: string, files: string[], out: string) {
  const names = [...new Set(files)].filter((f) => existsSync(f)).map((f) => relative(p.dataDir, f));
  if (!names.length) throw new AgentFailure('error', `nothing to keep in ${folder}`);
  if (names.some((n) => n.startsWith('..'))) throw new AgentFailure('error', `a file outside ${p.dataDir}`);
  const r = spawnSync('tar', ['-czf', out, '-C', p.dataDir, ...names]);
  if (r.status !== 0) throw new AgentFailure('error', `tar: ${String(r.stderr).slice(0, 200)}`);
  return out;
}

// A picture the app takes, copied into the task's folder under the name it is stored by (render/<colour>.webp…): the
// pipeline's own folder can then be cleared, and the upload reads it from here. Name → local path.
export function keepPicture(dir: string, name: string, from: string): [string, string] {
  const to = join(dir, 'out', name);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  return [name, to];
}

export function unpack(p: Pipeline, file: string | undefined, what: string) {
  if (!file) throw new AgentFailure('error', `missing ${what} from the earlier step`);
  const r = spawnSync('tar', ['-xzf', file, '-C', p.dataDir]);
  if (r.status !== 0) throw new AgentFailure('error', `untar ${what}: ${String(r.stderr).slice(0, 200)}`);
}

// Removes a folder an earlier step's file was unpacked into, once used.
export const tidy = (p: Pipeline, folder: string) => rmSync(join(p.dataDir, folder), { recursive: true, force: true });

// The pipeline writes absolute paths under its data folder; between machines they travel as "@DATA/…".
const MARK = '@DATA/';
export const portable = (p: Pipeline, value: unknown) =>
  JSON.stringify(value, null, 1).replaceAll(`${p.dataDir}/`, MARK);
export const local = <T>(p: Pipeline, text: string): T => JSON.parse(text.replaceAll(MARK, `${p.dataDir}/`)) as T;

export function writeJson(dir: string, name: string, text: string) {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}

// The page links TikTok's pictures at 800 px; the same picture comes at up to 1200 from its CDN by asking for that
// size. The picture steps work on these (the pipeline keeps up to 1024): sharper cutouts to judge and to draw from,
// and a size chart easier to read. The hashes (pageResult) do not see this.
export const largerPicture = (url: string) =>
  url.replace(/~tplv-([\w-]+)-resize-(webp|jpeg|png):\d+:\d+/, '~tplv-$1-resize-$2:1200:1200');

export function readProduct(inputs: Record<string, string>): Product {
  const file = inputs['page.json'];
  if (!file) throw new AgentFailure('error', 'missing page.json from the pdp step');
  const p = JSON.parse(readFileSync(file, 'utf8')) as Product;
  return {
    ...p,
    images: p.images.map(largerPicture),
    variants: p.variants.map((v) => (v.image ? { ...v, image: largerPicture(v.image) } : v)),
    sizeGuideImage: p.sizeGuideImage ? largerPicture(p.sizeGuideImage) : p.sizeGuideImage,
  };
}

export const productKey = (p: Product) => `vn:tiktok:${p.itemId}`;

// TikTok's own id for a picture (".../730d778c997441c38d31370ea1d07bff~tplv-…"): the same picture whichever CDN host,
// size or query a page links it with that day (one picture shows up under several). Another shape is taken whole.
export const pictureId = (url: string) => url.match(/\/([0-9a-f]{32})~/)?.[1] ?? url;

// Whether the pictures changed: the gallery's pictures in any order, and each colour's own. A changed hash sends the
// product through the picture steps again (a new drawing), so only a real change of picture may change it.
export const imageHashOf = (product: Product) =>
  sha256(
    JSON.stringify([
      [...new Set(product.images.map(pictureId))].sort(),
      product.variants.map((v) => [v.key ?? '', v.image ? pictureId(v.image) : null]).sort(),
    ]),
  );

// Whether the stored page.json is out of date. The numbers that move every day (price, sold, reviews, rating) travel
// in the result to the hub each time, so they are left out: the page is stored again only when something else on it
// changes (sizes, colours, pictures, wording), not every day.
export const dataHashOf = (product: Product) => {
  const { crawledAt: _when, price: _p, sold: _s, reviewCount: _c, rating: _r, ...page } = product;
  return sha256(
    JSON.stringify({
      ...page,
      images: page.images.map(pictureId),
      variants: page.variants.map((v) => ({ ...v, image: v.image ? pictureId(v.image) : null })),
    }),
  );
};

// The pipeline's rules that say "not something the catalog sells"; its number rules are the hub's to apply.
const SCOPE_CODES = new Set(['policy_flag', 'missing_tag', 'no_clean_image']);

// What pdp and refresh hand back for a product, however it was read (a real browser, or pages already crawled):
// its numbers, what it is, and hashes that tell the hub what changed. An unchanged page is not stored again.
export function pageResult(p: Pipeline, product: Product, lastHash: string | null | undefined, dir: string) {
  const dataHash = dataHashOf(product);
  const rules = p.checkRules(product);
  const result: PageResult = {
    facts: {
      title: product.title,
      ...(product.price ? { price: product.price } : {}),
      ...(product.rating != null ? { rating: product.rating } : {}),
      ...(product.reviewCount != null ? { reviewCount: Math.round(product.reviewCount) } : {}),
      ...(product.sold != null ? { sold: Math.round(product.sold) } : {}),
      sizesInStock: p.sizesInStock(product),
      // TikTok's breadcrumb ends with the product's own name: not a category.
      categoryPath: product.categories.filter((c) => !c.startsWith(product.title.slice(0, 20))),
      badges: product.badges,
    },
    profile: {
      ...(rules.category ? { category: rules.category } : {}),
      ...(rules.gender ? { gender: rules.gender } : {}),
      outOfScope: rules.reasons
        .filter((r) => SCOPE_CODES.has(r.code))
        .map((r) => `${r.code}${r.detail ? `: ${r.detail}` : ''}`),
    },
    dataHash,
    imageHash: imageHashOf(product),
  };
  const files: Record<string, string> =
    dataHash === lastHash ? {} : { 'page.json': writeJson(dir, 'page.json', JSON.stringify(product)) };
  return { result, files };
}

// What the plan said when a ChatGPT or Claude call failed for lack of uses.
export const OUT_OF_USES = /usage limit|rate limit|limit reached|quota|too many requests/i;
// Codex or Claude could not reach their servers (this machine's network, a VPN they refuse): not the product's fault,
// so not one of its attempts.
export const NO_CONNECTION =
  /reconnecting|workspace routing|stream disconnected|error sending request|connection (reset|refused|closed)|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i;
