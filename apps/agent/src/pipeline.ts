// What the executors call of packages/pipeline: ./page (reading TikTok pages, the rules) always, ./pictures (models,
// drawing, try-on) only on a machine that makes pictures, loaded on demand so a crawling machine never loads the
// models nor needs them installed. Only what the executors call is typed here. Working files land in `dataDir`
// (PIPELINE_DATA); the models in the agent's folder (HF_CACHE: ~/.clogo-crawler/models).
import { createRequire } from 'node:module';
import { homePath } from '@clogo-crawler/agent-core';
import type { StyleScore } from '@clogo-crawler/protocol';
import { BUNDLED, picturesModule, picturesStatus } from './pictures-install.ts';

export type Product = {
  itemId: string;
  title: string;
  images: string[];
  variants: { key?: string; image?: string | null; sizes: string[] }[];
  price: number | null;
  rating: number | null;
  reviewCount: number | null;
  sold: number | null;
  categories: string[];
  badges: string[];
  sizeGuideImage: string | null;
  specifications?: { name: string; value: string }[];
  [field: string]: unknown;
};
export type Reason = { code: string; detail?: string };
// file: the photo as downloaded (on white); cutJpg, cut: the garment cut out.
export type Photo = { name: string; file?: string; cutJpg?: string; cut?: string };
export type ImagesData = { category: string; photos: Photo[]; best?: string; clean: boolean; reasons: Reason[] };
export type RenderOut = {
  color: string;
  file: string;
  raw: string;
  ok: boolean;
  problems?: { severity: string; text: string }[];
};
export type Models = { siglip: { image(file: string): Promise<Float32Array> }; segment: unknown };
export type SizeChart = { sizes: unknown[] };
export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Cut = { w: number; h: number; plain: number; pieces: { area: number; box: Box }[] };
export type Placed = { problems: string[]; [field: string]: unknown };

// The TikTok Shop extractor (packages/pipeline/src/sources/tiktok-shop.mjs): page data in, a product record or a list
// of search cards out.
export type SearchCard = {
  id: string;
  url: string;
  title: string | null;
  sold: number | null;
  rating: number | null;
  reviews: number | null;
  // What the buyer pays now, as the card shows it (the product page's price, which AccessTrade's feed does not have).
  price: number | null;
  ad: boolean;
  tags: string[];
};

export type Pipeline = {
  dataDir: string;
  extractTiktokProduct(router: unknown, opts: { url: string; pageText: string }): unknown | null;
  extractTiktokSearch(router: unknown, cards: unknown[], url: string): { items: SearchCard[] };
  fromExtractor(record: unknown, crawledAt: string): Product;
  checkRules(p: Product): { gender?: string; category?: string; reasons: Reason[] };
  sizesInStock(p: Product): number;
  loadModels(): Promise<Models>;
  analyse(itemId: string, urls: string[], category: string, m: Models, variantUrls: string[]): Promise<ImagesData>;
  // The photo a drawing would start from (render.ts pickSource), or none: then the product cannot be drawn.
  pickSource(m: Models, d: ImagesData): Promise<Photo | undefined>;
  // The style check (stages/style.ts): Claude's scores of the garment from the shop's photos; null score when it gave
  // none (`log` says why: out of uses, no connection…).
  judgeStyle(
    dir: string,
    i: {
      title: string;
      price: number | null;
      category: string;
      gender: string | null;
      photos: string[];
      trends: string;
    },
  ): Promise<{ score: StyleScore | null; tokens: number; log: string }>;
  renderProduct(
    m: Models,
    e: { key: string; product: Product; hash: string; firstSeenAt: string; lastSeenAt: string },
    d: ImagesData,
    hints: string[],
    // ai: false draws no colour by AI (only its own and plain recoloured ones); the others come back in `left`.
    opts?: { ai?: boolean },
  ): Promise<{ base: RenderOut; colours: RenderOut[]; left?: string[] } | null>;
  readSizeChart(dir: string, url: string): Promise<{ chart: SizeChart | null; tokens: number }>;
  chartLength(chart: SizeChart | null, part: 'top' | 'bottom' | 'dress'): { cm: number; size: string } | null;
  cutPieces(raw: string): Promise<Cut>;
  // The pieces a try-on picture is made of, and whether they are the whole garment (ml/tryon.ts).
  usedPieces(cut: Cut, category: string): Cut['pieces'];
  cutQuality(
    raw: string,
    category: string,
    cut?: Cut,
  ): Promise<{ share: number; kept: number; pieceKept: number; many: boolean }>;
  placePiece(
    cut: Cut,
    piece: Cut['pieces'][number],
    group: string,
    gender: 'women' | 'men',
    lengthCm: number,
    out: string,
  ): Promise<Placed>;
  defaultLength(title: string, slot: string, gender: 'women' | 'men', box?: Box): number;
  TRYON: { frames: Record<string, unknown>; minShare: number; minKept: number; minPieceKept: number };
};

// Whether this install has the picture steps' code and libraries: the repository's packages, or (the app's bundle)
// the download pictures-install.ts made.
export function picturesInstalled(): boolean {
  if (BUNDLED) return picturesStatus().state === 'ready';
  try {
    createRequire(import.meta.url).resolve('@huggingface/transformers', {
      paths: [createRequire(import.meta.url).resolve('@clogo-crawler/pipeline/pictures')],
    });
    return true;
  } catch {
    return false;
  }
}

// `pictures`: load the picture steps too (the models themselves load on the first task that needs them).
export async function loadPipeline(dataDir: string, pictures: boolean): Promise<Pipeline> {
  // Read when the pipeline's config loads, so set before the first import.
  process.env.PIPELINE_DATA = dataDir;
  process.env.HF_CACHE ??= homePath('models');
  const page = await import('@clogo-crawler/pipeline/page');
  const pic = pictures
    ? BUNDLED
      ? ((await import(picturesModule())) as typeof import('@clogo-crawler/pipeline/pictures'))
      : await import('@clogo-crawler/pipeline/pictures')
    : null;
  return {
    dataDir,
    extractTiktokProduct: page.extractTiktokProduct,
    extractTiktokSearch: page.extractTiktokSearch,
    fromExtractor: page.fromExtractor,
    checkRules: page.checkRules,
    sizesInStock: page.sizesInStock,
    ...(pic
      ? {
          loadModels: pic.loadModels,
          analyse: pic.analyse,
          renderProduct: pic.renderProduct,
          readSizeChart: pic.readSizeChart,
          chartLength: pic.chartLength,
          cutPieces: pic.cutPieces,
          usedPieces: pic.usedPieces,
          cutQuality: pic.cutQuality,
          placePiece: pic.placePiece,
          defaultLength: pic.defaultLength,
          pickSource: pic.pickSource,
          judgeStyle: pic.judgeStyle,
          TRYON: pic.TRYON,
        }
      : {}),
  } as unknown as Pipeline;
}
