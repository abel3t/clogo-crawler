// Clothes segmentation on this machine (SegFormer trained on people in clothes, ~1.5 s per photo on a laptop CPU).
// One pass tells whether a person is in the photo and where the garment is. From faclother-be/tools/clean-images,
// extended to every outfit slot.
import { env, pipeline, type RawImage } from '@huggingface/transformers';
import sharp from 'sharp';
import type { Category } from '../types.ts';

const MODEL = 'Xenova/segformer_b2_clothes';
const BODY = new Set(['Face', 'Hair', 'Left-arm', 'Right-arm', 'Left-leg', 'Right-leg']);
const CLOTHING = new Set(['Upper-clothes', 'Skirt', 'Pants', 'Dress', 'Scarf']);
// Long tops and áo dài are often labelled Dress, so a top counts both; a set is everything it is made of.
export const TARGET: Record<Category, Set<string>> = {
  top: new Set(['Upper-clothes', 'Dress']),
  outerwear: new Set(['Upper-clothes', 'Dress']),
  bottom: new Set(['Pants', 'Skirt']),
  dress: new Set(['Dress', 'Upper-clothes', 'Skirt']),
  set: new Set(['Upper-clothes', 'Pants', 'Skirt', 'Dress']),
  shoes: new Set(['Left-shoe', 'Right-shoe']),
  bag: new Set(['Bag']),
  // The segmenter knows hats, sunglasses, belts and scarves; jewellery and watches it does not, so those products
  // have no cutout of the shop photo and are drawn from it instead.
  accessory: new Set(['Hat', 'Sunglasses', 'Belt', 'Scarf']),
};

const PERSON_MIN = 0.01; // body pixels above this share: a person (or a mannequin with skin) is in the photo
const CUTOUT_MIN = 0.03; // a cutout smaller than this is mostly hidden by arms, a bag or the crop

// Background specks the segmenter leaves inside a garment (it loses patches of black or shiny fabric) are filled when
// they are enclosed by garment and smaller than this share of it. Larger enclosed gaps (a cut-out design) stay.
const HOLE_MAX = 0.015;

// Fills enclosed non-garment regions smaller than `maxShare` of the garment. In place.
export function fillHoles(keep: Uint8Array, w: number, h: number, maxShare: number) {
  let garment = 0;
  for (const v of keep) garment += v;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (keep[s] || seen[s]) continue;
    const region: number[] = [];
    let touchesEdge = false;
    seen[s] = 1;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop() as number;
      region.push(i);
      const x = i % w;
      const y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || keep[j] || seen[j]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (!touchesEdge && region.length <= maxShare * garment) for (const i of region) keep[i] = 1;
  }
}

// For a photo on a plain background: everything not connected to the border through background-coloured pixels.
// Gives crisp edges where the segmenter is ragged, and catches what it ignores (hangers, props, watermark text on
// the background) because those are not background colour. `plain` is false when the border itself is not one
// colour (a room, a rug), and then the mask means nothing.
export async function backgroundMask(src: string, tolerance = 18) {
  const { data, info } = await sharp(src).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const px = (i: number): [number, number, number] => [
    data[i * 3] as number,
    data[i * 3 + 1] as number,
    data[i * 3 + 2] as number,
  ];
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const med = [0, 1, 2].map((c) => {
    const v = border.map((i) => px(i)[c] as number).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)] as number;
  });
  const close = (i: number) => {
    const [r, g, b] = px(i);
    return (
      Math.abs(r - (med[0] as number)) + Math.abs(g - (med[1] as number)) + Math.abs(b - (med[2] as number)) <=
      tolerance * 3
    );
  };
  const plain = border.filter(close).length / border.length >= 0.9;
  const bg = new Uint8Array(w * h);
  const stack = border.filter((i) => close(i));
  for (const i of stack) bg[i] = 1;
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= w * h || bg[j] || !close(j)) continue;
      bg[j] = 1;
      stack.push(j);
    }
  }
  const garment = bg.map((v) => (v ? 0 : 1));
  return { garment, w, h, plain };
}

// Overlap (intersection over union) of the segmenter's mask (a full-frame PNG, white = garment) with `other`.
export async function maskIou(maskPng: string, other: Uint8Array): Promise<number> {
  const { data } = await sharp(maskPng).greyscale().raw().toBuffer({ resolveWithObject: true });
  let inter = 0;
  let union = 0;
  for (let i = 0; i < other.length; i++) {
    const a = (data[i] as number) > 127;
    const b = other[i] === 1;
    if (a && b) inter++;
    if (a || b) union++;
  }
  return union ? inter / union : 0;
}

export interface Part {
  label: string;
  mask: RawImage;
}
export interface Seg {
  person: boolean;
  body: number;
  target: number; // share of the photo that is the garment sold
  clothing: number;
}

export async function loadSegmenter(cacheDir: string) {
  env.cacheDir = cacheDir;
  const seg = await pipeline('image-segmentation', MODEL, { dtype: 'fp32' });
  return async (file: string): Promise<Part[]> =>
    (await seg(file)).map((o) => ({ label: o.label ?? '', mask: o.mask }));
}
export type Segmenter = Awaited<ReturnType<typeof loadSegmenter>>;

const share = (mask: RawImage) => {
  let n = 0;
  for (const v of mask.data) if (v > 127) n++;
  return n / mask.data.length;
};

export function stat(parts: Part[], category: Category): Seg {
  let body = 0;
  let target = 0;
  let clothing = 0;
  for (const p of parts) {
    const s = share(p.mask);
    if (BODY.has(p.label)) body += s;
    if (TARGET[category].has(p.label)) target += s;
    if (CLOTHING.has(p.label)) clothing += s;
  }
  return { person: body >= PERSON_MIN, body, target, clothing };
}

// The garment's pixels on transparent (.png) or white (.jpg), cropped to it. Every pixel is the seller's; nothing is
// drawn. Returns the garment's share of the photo, or null when too little of it shows. With `maskOut` the garment
// mask is saved too (white = garment, full frame), to tell a watermark from a print.
export async function cutout(
  parts: Part[],
  category: Category,
  src: string,
  out: string,
  maskOut?: string,
): Promise<number | null> {
  const { data: px, info } = await sharp(src).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const keep = new Uint8Array(w * h);
  for (const p of parts) {
    if (!TARGET[category].has(p.label)) continue;
    if (p.mask.width !== w || p.mask.height !== h) throw new Error(`mask ${p.mask.width}x${p.mask.height} ≠ ${w}x${h}`);
    p.mask.data.forEach((v, i) => {
      if (v > 127) keep[i] = 1;
    });
  }
  return writeCutout(px, keep, w, h, out, maskOut);
}

// Writes the pixels of `px` (RGB, w×h) where `keep` is set: on transparent (.png) or white (.jpg), cropped to them,
// small enclosed holes filled. Returns the kept share of the image, or null when it is too small to be useful.
export async function writeCutout(
  px: Buffer,
  keep: Uint8Array,
  w: number,
  h: number,
  out: string,
  maskOut?: string,
): Promise<number | null> {
  fillHoles(keep, w, h, HOLE_MAX);
  let area = 0;
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!keep[y * w + x]) continue;
      area++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const frac = area / (w * h);
  if (frac < CUTOUT_MIN) return null;

  const png = out.endsWith('.png');
  const channels = png ? 4 : 3;
  const buf = Buffer.alloc(w * h * channels, png ? 0 : 255);
  for (let i = 0; i < w * h; i++) {
    if (!keep[i]) continue;
    px.copy(buf, i * channels, i * 3, i * 3 + 3);
    if (png) buf[i * 4 + 3] = 255;
  }
  const pad = Math.round(0.04 * Math.max(x1 - x0, y1 - y0));
  const box = {
    left: Math.max(0, x0 - pad),
    top: Math.max(0, y0 - pad),
    width: 0,
    height: 0,
  };
  box.width = Math.min(w, x1 + pad + 1) - box.left;
  box.height = Math.min(h, y1 + pad + 1) - box.top;
  const img = sharp(buf, { raw: { width: w, height: h, channels } }).extract(box);
  await (png ? img.png() : img.jpeg({ quality: 92 })).toFile(out);
  if (maskOut) {
    // Full frame (not cropped), so it lines up with the photo.
    const m = Buffer.from(keep.map((v) => (v ? 255 : 0)));
    await sharp(m, { raw: { width: w, height: h, channels: 1 } })
      .png()
      .toFile(maskOut);
  }
  return frac;
}
