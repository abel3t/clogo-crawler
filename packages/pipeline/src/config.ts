// Every path and threshold of the pipeline in one place. Paths can be moved with environment variables; thresholds
// are starting points, to be tuned against the review marks.
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = (name: string, fallback: string) => process.env[name] || fallback;

export const PATHS = {
  // Where the steps keep a product's working files (photos, cut-outs, drawings): the agent points it at its work
  // folder (PIPELINE_DATA).
  data: env('PIPELINE_DATA', join(homedir(), '.clogo-crawler', 'work', 'pipeline-data')),
  // ~600 MB of models (SegFormer, Marqo-FashionSigLIP), downloaded once per machine and kept across updates.
  hfCache: env('HF_CACHE', join(homedir(), '.clogo-crawler', 'models')),
};
// Read at call time, so a test (or a second data folder) can point PIPELINE_DATA elsewhere.
export const dataPath = (...parts: string[]) => join(process.env.PIPELINE_DATA || PATHS.data, ...parts);

export const REGION = 'vn' as const;
export const MARKETPLACE = 'tiktok' as const;

// Per marketplace (requirements §8): what its terms allow with product images, and when the terms were last read.
//   store    images (and our redraws) may be kept and served from R2
//   hotlink  nothing stored: publish links to the marketplace's own image URLs only
//   exclude  the marketplace's products are not published at all
// Record the rule set in compliance.md and re-check it every quarter.
export type ImagePolicy = 'store' | 'hotlink' | 'exclude';
export const MARKETPLACES: Record<string, { label: string; imagePolicy: ImagePolicy; termsCheckedOn: string | null }> =
  {
    tiktok: { label: 'TikTok Shop VN', imagePolicy: 'store', termsCheckedOn: null },
  };

// ② Rules: exactly the Phase 1 (Tết 2027) hard filters of the crawl requirements of 30/11/2026 §3 (starting points,
// to be tuned after the first crawl): stars, review count, sales, a variant in stock (a usable picture is the render
// stage's check). Tết goods are new listings with fewer sales, and one size in stock is enough (áo dài and dresses are
// often freesize). The MVP's extra rules (shop ≥ 4.6, price ≥ 50k, 30 per shop, titles ≥ 20 characters) are gone.
// `priceMin` / `priceMax`: the crawl's optional price range in VND (§2 price_min / price_max; --price-min, --price-max).
export const RULES: {
  minSold: number;
  minRating: number;
  minReviews: number;
  minSizes: number;
  priceMin: number | null;
  priceMax: number | null;
} = {
  minSold: 100,
  minRating: 4.0,
  minReviews: 30, // rating count: 5.0★ from 3 reviews is not trust
  minSizes: 1, // sizes in stock: at least one variant can be bought
  priceMin: null,
  priceMax: null,
};

// Outside the price range the crawl asked for (none by default).
export const outsidePrice = (price: number | null) =>
  price != null &&
  ((RULES.priceMin != null && price < RULES.priceMin) || (RULES.priceMax != null && price > RULES.priceMax));

// Catalog scope. MVP (14/11/2026): the app's three tabs — two-piece: áo (top) and quần (bottom); one-piece: váy đầm
// (dress); sets: a top and bottom sold together. Phase 1 Tết (30/11/2026) adds the outer layer (blazer, áo khoác,
// cardigan: the north's Tết needs a third layer; sweaters and hoodies are tops) and skirts (chân váy, filed under bottom); áo dài is a dress.
// Shoes, bags and accessories wait. `exclude`: titles or sitemap slugs kept out although their slot is in scope.
export const MVP: { slots: readonly string[]; exclude: RegExp | null } = {
  slots: ['top', 'bottom', 'dress', 'outerwear', 'set'],
  exclude: null,
};

// ⓪ Feed gate before any page is crawled (AccessTrade feed numbers). Sales are the lever: on the first 3,900 lookups
// (14/11) 54 passed sold ≥ 500 + any commission, 30 of them sold ≥ 1,000 with commission ≥ 3% (most pay 3–7%).
// minCommission 0 (16/11): any commission is enough (a product with none has no affiliate link and is still dropped);
// 3% turned away 44 good sellers paying 0.6–2.6%.
// Best sellers also tend to clear the rating rules after the crawl, so fewer pages are crawled for the same result.
// Phase 1 (30/11): minSold follows RULES.minSold (100), so new Tết listings reach the crawl.
export const FEED_GATE = { minSold: 100, minCommission: 0 };

// ③ Images.
export const IMAGES = {
  galleryMax: 6, // gallery photos looked at per product
  variantMax: 2, // colour photos looked at too (often the cleanest single-garment shot)
  downloadSize: 1024,
  kindMin: 0.5, // "one product photo" must win the zero-shot check with at least this probability
  // A photo counts as a clean product shot (shown as is, nothing redrawn) when no person is in it, it wins as a
  // product photo with at least this probability, and its cutout has a whole garment's outline (CLEAN_SHAPE).
  cleanMin: 0.7,
  // ...and on a plain background whose mask agrees this much with the segmenter's cutout (intersection over union).
  cleanIou: 0.9,
};

// Outline of a cutout (ml/fidelity.ts shape): loose = share in pieces apart from the main one, solidity = area /
// convex hull (holes and bites lower it), symmetry = overlap with its mirror image. Trousers have a gap between the
// legs, so their solidity is naturally lower.
export const CLEAN_SHAPE = {
  looseMax: 0.03,
  // A pair of shoes is two pieces side by side; a bag's strap and some accessories leave gaps too.
  solidityMin: {
    top: 0.87,
    outerwear: 0.87,
    dress: 0.85,
    bottom: 0.75,
    shoes: 0.6,
    bag: 0.7,
    accessory: 0.6,
    set: 0.75,
  },
  symmetryMin: 0.85,
};
// A cutout good enough to give the vector and to show the model the shape (not shown to shoppers).
// A set laid flat is two pieces (top above bottom): its source photo may have a second piece apart.
export const USABLE_SHAPE = { looseMax: 0.15, setLooseMax: 0.5, solidityMin: 0.6, symmetryMin: 0.6 };

// ③ Duplicates: the same garment sold by several shops.
export const DEDUPE = { minSimilarity: 0.97 };

// ④ Agent.
export const AGENT = {
  promptVersion: 'agent-v1',
  minScore: 75,
  batch: 6, // products per Codex call
  cell: 256, // px per photo in the sheet the agent sees
  photosPerItem: 4,
  timeoutMin: 10,
};

// ⑤ Render: the pictures the app shows, one per colour (3:4, garment ~85% of the height, on the background the
// drawing chose for that garment).
export const RENDER = {
  promptVersion: 'render-v4', // style D flat lay; colour variants recoloured here or drawn several to an image
  model: 'codex-image',
  canvas: { w: 960, h: 1280, bg: '#F7F7F8', fill: 0.85 }, // bg: only where a drawing gives none
  // The card the app shows (composeDrawing): the garment cut out on white, when its drawing's background is this
  // plain (cutPieces' share of the border). A garment whose median lightness is at least `whiteL` and chroma at most
  // `whiteChroma` (white, cream, ivory) gets a shadow hugging its outline, from tight to soft, below it.
  card: {
    bg: '#ffffff',
    minPlain: 0.9,
    whiteL: 86,
    whiteChroma: 10,
    shadowRgb: { r: 40, g: 40, b: 48 },
    shadowPad: 40,
    // A thin contour all round (the sides of a white sleeve vanished with only a drop shadow, 04/12), then a soft
    // drop below.
    shadows: [
      { blur: 1.2, dy: 0, opacity: 0.4 },
      { blur: 7, dy: 5, opacity: 0.2 },
    ],
  },
  refSize: 1024, // px of the source photo sent to the model
  // The source photo must face the camera: its cutout's outline at least this symmetric (a garment turned sideways
  // or half hidden by an arm scores lower).
  frontSymmetryMin: 0.75,
  // ...and show the garment large enough to read its details: share of the photo the garment covers (requirements
  // §4: 0.35–0.85 on a source; a street photo of someone wearing it covers ~0.05–0.10).
  minCoverage: 0.25,
  colourMax: 10, // ΔE against the source photo's garment; above reads as another colour
  reviewDeltaE: 6, // a colour this far off gets Claude's review even on a plain product
  // SigLIP similarity (greyscale) to the source photo's cutout: catches another garment, not fine details. 0.65 since
  // render-v4: a flat lay drawn from a folded or worn tee scored 0.69 and was right.
  similarMin: 0.65,
  // Fine detail (mean Laplacian of lightness) of the source's cutout above which it has a print or a pattern and
  // Claude reviews the drawing. Measured: plain 0.6–1.9, stripes and prints 18–34.
  plainDetailMax: 5,
  timeoutMin: 15,
  // Colour variants (29/11): in stock, with their own photo, at most this many per product.
  variantsMax: 10,
  // A plain colour: every colour on ≥3% of the garment within this ΔE of the main one (lightness at half weight,
  // since shading is not another colour). A contrast collar or a print is not plain and goes to the AI.
  plainSpread: 15,
  // A recolour may lighten the drawing by this much L at most: a dark drawing turned light comes out flat.
  recolorLighterMax: 30,
  clippedMax: 0.02, // share of recoloured pixels outside sRGB above which the recolour is not trusted
  // ΔE between a recoloured garment and its background below which the background changes (to backgroundFor). 25,
  // not 12: a white shirt on #d4d4d4 (ΔE ~9) lost its shaded parts to the background (03/12).
  minContrast: 25,
  // The background a garment is drawn on (backgroundFor): a neutral grey this much L away from the garment's main
  // colour, darker for a garment at least `lightGarmentL`, else light. The model chose light grey for white shirts,
  // and their shading then reached the background's colour (03/12).
  backgroundGap: 35,
  lightGarmentL: 60,
  // Several colours drawn in one image are cropped and enlarged to the card: at most this much (a 2×2 T-shirt grid,
  // ×1.7, looked as sharp as a single drawing on the card; lanczos, Swin2SR gained little for ~1 min a cell).
  layoutScaleMax: 1.75,
  // A colour drawn from the product's drawing keeps its shape: SigLIP (greyscale) similarity to it at least this.
  variantSimilarMin: 0.8,
};

// ⑤b Try-on pictures (crawl requirements 30/11/2026 §6): every garment at one real scale, so a top laid on a bottom
// shows their true proportions. Transparent PNG, no shadow, 1 px soft edge; each in a fixed frame per group and
// gender, anchored where garments meet (a top's hem on the frame's bottom edge, a bottom's waistband on its top edge).
export const TRYON = {
  pxPerCm: 8,
  gapPx: 2, // between a top's frame and a bottom's when the app stacks them
  // Frames in px (8 px/cm: women 80 cm wide, men 90 cm), and where the garment is pinned.
  frames: {
    top: { women: [640, 640], men: [720, 720], anchor: 'hem-bottom' },
    outerwear: { women: [640, 960], men: [720, 1000], anchor: 'hem-bottom' },
    bottom: { women: [640, 880], men: [720, 920], anchor: 'waist-top' },
    dress: { women: [640, 1200], men: [720, 1280], anchor: 'shoulder-top' },
  },
  // Garment length in cm (size M) when the size chart gives none: the requirements' starting values, to be tuned
  // from real size charts after the first crawl. First match on the title wins.
  defaultLengths: [
    // A rule naming a top only reaches a set's top: the trousers of a "bộ sơ mi quần dài" took the shirt's 75 cm
    // and stood a quarter too short under it (04/12).
    { re: /croptop|crop top|áo lửng/i, slot: 'top', women: 42, men: 55 },
    { re: /áo dài/i, slot: 'top|dress', women: 125, men: 105 },
    { re: /măng tô|khoác dạ dài|dáng dài/i, slot: 'outerwear', women: 95, men: 100 },
    { re: /blazer|vest/i, slot: 'top|outerwear', women: 68, men: 74 },
    { re: /sơ mi|somi/i, slot: 'top|outerwear', women: 68, men: 75 },
    { re: /áo len|hoodie|sweater|nỉ|cardigan/i, slot: 'top|outerwear', women: 56, men: 70 },
    { re: /chân váy.*(maxi|dài)|maxi/i, slot: 'bottom', women: 90, men: 90 },
    { re: /chân váy.*(midi)/i, slot: 'bottom', women: 75, men: 75 },
    { re: /chân váy/i, slot: 'bottom', women: 40, men: 40 },
    { re: /short|đùi|lửng/i, slot: 'bottom', women: 35, men: 45 },
    // A bottom the title does not say the length of goes by its drawn shape (bottomByShape), then this.
    { re: /./, slot: 'bottom', women: 95, men: 100, byShape: true },
    { re: /./, slot: 'dress', women: 105, men: 105 },
    { re: /./, slot: 'outerwear', women: 68, men: 74 },
    { re: /./, women: 60, men: 70 }, // áo thun and any other top
  ] as { re: RegExp; slot?: string; women: number; men: number; byShape?: boolean }[],
  // A drawn bottom's height over its width: shorts and short skirts 0.64-1.04, trousers 1.44-2.82 (105 staging
  // drawings, 04/12). A velvet set's shorts, its title silent on length, took trousers' 95 cm and stood as wide as
  // the frame (04/12).
  bottomByShape: [
    { below: 1.2, women: 35, men: 45 },
    { below: 1.4, women: 65, men: 70 },
  ],
  minShare: 0.05, // a garment smaller than this share of its drawing is a bad cut: needs review
  // The cut must keep this much of what the recolour's mask calls garment (ml/tryon.ts cutQuality): whole cuts kept
  // ≥ 0.85, ghosts and shreds ≤ 0.47 (366 staging drawings, 03/12).
  minKept: 0.75,
  // Each used piece must keep this much of the garment in its box (ml/tryon.ts cutQuality): whole cuts 0.90 and more,
  // broken pieces 0.84 and less (83 drawings, 04/12).
  minPieceKept: 0.88,
  // A second piece at least this share of the biggest: the garment is drawn more than once (not a set).
  manyMin: 0.3,
};

// ⑥ Enrich.
// minFit: fewest products a fixed space (PCA basis + style clusters) is fitted on, unless --refit.
export const ENRICH = { clusters: 30, neighbors: 50, dims: 64, tagMin: 0.15, minFit: 200 };

// ⑦ Publish.
export const PUBLISH = {
  schemaVersion: 'item.v1',
  prefix: 'catalog',
  rendersPrefix: 'renders',
  tryonPrefix: 'tryon',
};
