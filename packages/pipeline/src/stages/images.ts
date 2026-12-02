// ③ Images (this machine, no tokens). For each product that passed the rules:
//   - download the gallery photos,
//   - SigLIP says what each photo is (product shot, person wearing it, collage, banner, close-up...): cheap, so all,
//   - SegFormer cuts the garment out of the best few (slow, ~1.5 s each, so only those),
//   - the product's vector is taken from the best cutout (the seller's real garment, never a drawing).
// Gate: a product with no photo showing the whole garment cannot be shown well, so it stops here.
// Colour photos are left for the render stage, which only sees products the agent kept.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { CLEAN_SHAPE, dataPath, IMAGES, PATHS, USABLE_SHAPE } from '../config.ts';
import { look, type Shape } from '../ml/fidelity.ts';
import { hasWatermark, readText } from '../ml/ocr.ts';
import { backgroundMask, cutout, loadSegmenter, maskIou, type Segmenter, stat } from '../ml/segment.ts';
import { loadSiglip, type Siglip } from '../ml/siglip.ts';
import { type Reason, reason } from '../reasons.ts';
import type { Category } from '../types.ts';
import { pool } from '../util.ts';

export type Photo = {
  name: string; // g0, g1...
  url: string;
  file: string; // downloaded, on white, ≤1024 px
  kind: string;
  p: number;
  person?: boolean;
  target?: number;
  cut?: string; // garment on transparent
  cutJpg?: string; // garment on white (what SigLIP embeds)
  shape?: Shape; // outline of the cutout
  mask?: string; // garment mask, full frame
  watermark?: string | null; // why the photo is not shown as is (text over the garment)
  bgIou?: number; // agreement of the cutout with a plain-background mask (0 when the background is not plain)
};
export type ImagesData = {
  category: Category;
  photos: Photo[];
  best?: string; // name of the photo the vector comes from
  clean: boolean; // best is a person-free product shot: shown as is, nothing to redraw
  reasons: Reason[];
};

const SEGMENT_MAX = 5; // photos cut out per product

export async function download(url: string, out: string): Promise<boolean> {
  if (existsSync(out)) return true;
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return false;
  try {
    await sharp(Buffer.from(await res.arrayBuffer()))
      .resize(IMAGES.downloadSize, IMAGES.downloadSize, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92 })
      .toFile(out);
    return true;
  } catch {
    return false;
  }
}

// Whole-garment photos first: a clean product shot, then one worn by a person, then anything else.
function rank(a: Photo, b: Photo) {
  const score = (x: Photo) => (x.kind === 'product' ? 2 + x.p : x.kind === 'person' ? 1 + x.p : x.p);
  return score(b) - score(a);
}

// The gallery (g0, g1…) and the first colour photos (v0, v1…): a shop often has its cleanest single-garment shot
// as a colour's photo rather than in the gallery.
export async function analyse(
  itemId: string,
  urls: string[],
  category: Category,
  m: { siglip: Siglip; segment: Segmenter },
  variantUrls: string[] = [],
): Promise<ImagesData> {
  const dir = dataPath('images', itemId);
  mkdirSync(dir, { recursive: true });
  const photos: Photo[] = [];
  const sources = [
    ...urls.slice(0, IMAGES.galleryMax).map((url, i) => ({ name: `g${i}`, url })),
    ...variantUrls.slice(0, IMAGES.variantMax).map((url, i) => ({ name: `v${i}`, url })),
  ];
  const got = await pool(sources, 4, async (s) => {
    const file = join(dir, `${s.name}.jpg`);
    return (await download(s.url, file)) ? { ...s, file } : null;
  });
  for (const g of got) {
    if (!g) continue;
    const k = await m.siglip.kind(g.file, category);
    photos.push({ ...g, kind: k.kind, p: k.p });
  }
  const candidates = photos
    .filter((x) => ['product', 'person', 'wrong_type'].includes(x.kind) || x.p < IMAGES.kindMin)
    .sort(rank)
    .slice(0, SEGMENT_MAX);
  for (const ph of candidates) {
    const parts = await m.segment(ph.file);
    const s = stat(parts, category);
    ph.person = s.person;
    ph.target = s.target;
    const cut = join(dir, `${ph.name}.cut.png`);
    const cutJpg = join(dir, `${ph.name}.cut.jpg`);
    if (await cutout(parts, category, ph.file, cut, join(dir, `${ph.name}.mask.png`))) {
      await cutout(parts, category, ph.file, cutJpg);
      ph.mask = join(dir, `${ph.name}.mask.png`);
      ph.cut = cut;
      ph.cutJpg = cutJpg;
      const sh = (await look(cut)).shape;
      ph.shape = { loose: round(sh.loose), solidity: round(sh.solidity), symmetry: round(sh.symmetry) };
    }
  }
  // Text over the garment (a shop watermark) rules a photo out of being shown as is; it can still be drawn from.
  const ocr = readText(candidates.filter((x) => x.mask).map((x) => x.file));
  for (const ph of candidates) if (ph.mask) ph.watermark = await hasWatermark(ocr.get(ph.file) ?? [], ph.mask);
  // Shops stamp every photo: one watermarked photo rules them all out of being shown as is.
  const stamped = candidates.find((x) => x.watermark)?.watermark;
  if (stamped) for (const ph of candidates) ph.watermark ??= `ảnh khác của món có watermark (${stamped})`;
  // On a plain background, the background-colour mask must agree with the segmenter's, or the cutout has lost part
  // of the garment (a dark waistband on grey) or the photo holds more than the garment (a hanger, props, text).
  for (const ph of candidates) {
    if (!ph.mask) continue;
    const bg = await backgroundMask(ph.file);
    ph.bgIou = bg.plain ? Math.round((await maskIou(ph.mask, bg.garment)) * 1000) / 1000 : 0;
  }
  // A cutout in pieces or with bites out of it (a close-up, an arm across it, a dark garment the segmenter lost)
  // can neither be shown nor stand for the shape.
  const usable = candidates.filter(
    (x) => x.cut && x.kind !== 'wrong_type' && x.shape && usableShape(x.shape, category),
  );
  const best = [...usable].sort(
    (a, b) =>
      Number(isClean(b, category)) - Number(isClean(a, category)) ||
      Number(!!a.person) - Number(!!b.person) ||
      rank(a, b),
  )[0];
  const reasons: Reason[] = [];
  if (!photos.length) reasons.push(reason('no_clean_image', 'không tải được ảnh'));
  else if (!best) reasons.push(reason('no_clean_image', 'không có ảnh nào thấy trọn món đồ'));
  return { category, photos, best: best?.name, clean: !!best && isClean(best, category), reasons };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const usableShape = (s: Shape, c: Category) =>
  s.loose <= (c === 'set' ? USABLE_SHAPE.setLooseMax : USABLE_SHAPE.looseMax) &&
  s.solidity >= USABLE_SHAPE.solidityMin &&
  s.symmetry >= USABLE_SHAPE.symmetryMin;

// Shown to shoppers as is: no person, clearly one product, and a whole garment's outline.
export function isClean(p: Photo, category: Category): boolean {
  const s = p.shape;
  return (
    !!s &&
    !p.person &&
    !p.watermark &&
    (p.bgIou ?? 0) >= IMAGES.cleanIou &&
    p.kind === 'product' &&
    p.p >= IMAGES.cleanMin &&
    s.loose <= CLEAN_SHAPE.looseMax &&
    s.solidity >= CLEAN_SHAPE.solidityMin[category] &&
    s.symmetry >= CLEAN_SHAPE.symmetryMin
  );
}

export type Models = { siglip: Siglip; segment: Segmenter };
export const loadModels = async (): Promise<Models> => ({
  siglip: await loadSiglip(PATHS.hfCache),
  segment: await loadSegmenter(PATHS.hfCache),
});

// What the photo step reads of a product: its photos, its slot and the step's settings.
