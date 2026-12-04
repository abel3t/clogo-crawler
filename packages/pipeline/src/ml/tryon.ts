// Try-on pictures from a drawing (crawl requirements 30/11/2026 §6). A drawing is a flat lay on a plain background,
// so the garment comes out by colour, crisply; this removes the drawing's contact shadow, splits a set into its
// pieces, finds where each piece meets the next (neck, waistband, hem) and sets it at TRYON.pxPerCm in its frame.
// The shop's photos are never used: the app shows no shop photos.
import { writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { TRYON } from '../config.ts';
import { deltaE, type Lab, toLab } from './fidelity.ts';
import { backgroundMask } from './segment.ts';
import { isWhiteGarment, withShadow } from './shadow.ts';

export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Piece = { mask: Uint8Array; box: Box; area: number };
export type Cut = { rgb: Buffer; w: number; h: number; pieces: Piece[]; plain: number };

// A shadow is the background darkened: no lighter, about the background's hue, and close to it (the drawings' contact
// shadows are soft). The prompt asks for a background that contrasts with the garment, so a garment is not this
// close to it.
const SHADOW_DE = 18;
const SHADOW_CHROMA = 6;
const BG_DE = 6;

export async function cutPieces(raw: string): Promise<Cut> {
  const { data, info } = await sharp(raw).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const lab: Lab[] = new Array(w * h);
  for (let i = 0; i < w * h; i++)
    lab[i] = toLab(data[i * 3] as number, data[i * 3 + 1] as number, data[i * 3 + 2] as number);
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const med = [0, 1, 2].map((c) => {
    const v = border.map((i) => (lab[i] as Lab)[c] as number).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)] as number;
  }) as Lab;
  const isBg = (i: number) => {
    const l = lab[i] as Lab;
    const d = deltaE(l, med);
    if (d <= BG_DE) return true;
    return l[0] <= med[0] + 2 && d <= SHADOW_DE && Math.hypot(l[1] - med[1], l[2] - med[2]) <= SHADOW_CHROMA;
  };
  const plain = border.filter((i) => deltaE(lab[i] as Lab, med) <= BG_DE).length / border.length;

  // Background: everything reached from the border through background or shadow.
  const bg = new Uint8Array(w * h);
  const stack = border.filter(isBg);
  for (const i of stack) bg[i] = 1;
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= w * h || bg[j] || !isBg(j)) continue;
      bg[j] = 1;
      stack.push(j);
    }
  }

  // Pieces: the garment's connected parts; specks (a stray shadow edge) are dropped.
  const seen = new Uint8Array(w * h);
  const pieces: Piece[] = [];
  for (let s = 0; s < w * h; s++) {
    if (bg[s] || seen[s]) continue;
    const mask = new Uint8Array(w * h);
    const box = { x0: w, y0: h, x1: 0, y1: 0 };
    let area = 0;
    const st = [s];
    seen[s] = 1;
    while (st.length) {
      const i = st.pop() as number;
      mask[i] = 1;
      area++;
      const x = i % w;
      const y = (i - x) / w;
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y);
      box.y1 = Math.max(box.y1, y);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || bg[j] || seen[j]) continue;
        seen[j] = 1;
        st.push(j);
      }
    }
    pieces.push({ mask, box, area });
  }
  const biggest = Math.max(0, ...pieces.map((p) => p.area));
  return {
    rgb: data,
    w,
    h,
    pieces: pieces.filter((p) => p.area >= 0.1 * biggest).sort((a, b) => a.box.y0 - b.box.y0),
    plain,
  };
}

// The pieces the try-on pictures are made of: a set's top and bottom, else the biggest piece.
export function usedPieces(cut: Cut, category: string): Piece[] {
  return category === 'set' ? cut.pieces.slice(0, 2) : [...cut.pieces].sort((a, b) => b.area - a.area).slice(0, 1);
}

export type CutQuality = { share: number; kept: number; pieceKept: number; many: boolean };

// Background between the two boxes, at least `gap` px (a shirt cut in two along its placket has its halves touch).
const apart = (a: Box, b: Box, gap: number) =>
  a.x1 + gap < b.x0 || b.x1 + gap < a.x0 || a.y1 + gap < b.y0 || b.y1 + gap < a.y0;

// Whether a drawing cuts out whole. `kept`: the used pieces against everything the recolour's mask calls garment
// (not reached from the border through background-coloured pixels). The two disagree when the garment's shading comes
// close to the background: the cut takes it for shadow and keeps a ghost or a shred of the garment (a white linen
// shirt on #d4d4d4, 03/12: 0.47), and the recolour leaves a bite of the old colour at the edge. `many`: a garment drawn
// more than once (three colours of a tee side by side), so only one of them is kept. Measured on the 366 drawings on
// staging (03/12): the ones that cut whole kept 0.85 and more, the broken ones 0.47 and less.
export async function cutQuality(raw: string, category: string, cut?: Cut): Promise<CutQuality> {
  const c = cut ?? (await cutPieces(raw));
  const used = usedPieces(c, category).reduce((s, p) => s + p.area, 0);
  const bg = await backgroundMask(raw, 10);
  let garment = 0;
  for (const v of bg.garment) garment += v;
  const [first, second] = [...c.pieces].sort((a, b) => b.area - a.area);
  // A background that is not one colour (checked on its own) says nothing about the cut.
  const keptOf = (area: number) => (bg.plain && garment ? Math.min(1, area / garment) : 1);
  const all = c.pieces.reduce((s, p) => s + p.area, 0);
  // Each used piece against the garment within its own box: a set's top that lost its cream ruffle (0.83) hid
  // behind its whole shorts (0.96) in `kept` (0.87, 04/12).
  let pieceKept = 1;
  if (bg.plain)
    for (const p of usedPieces(c, category)) {
      if (!p) continue;
      let g = 0;
      for (let y = p.box.y0; y <= p.box.y1; y++)
        for (let x = p.box.x0; x <= p.box.x1; x++) g += bg.garment[y * c.w + x] as number;
      if (g) pieceKept = Math.min(pieceKept, p.area / g);
    }
  return {
    share: used / (c.w * c.h),
    kept: keptOf(used),
    pieceKept: Math.min(1, pieceKept),
    // Several garments of a size, apart from each other, that together are whole. The shreds of a garment cut
    // into pieces lie within its outline, their boxes overlapping.
    many:
      category !== 'set' &&
      !!first &&
      !!second &&
      second.area >= TRYON.manyMin * first.area &&
      apart(first.box, second.box, 0.02 * c.w) &&
      keptOf(all) >= TRYON.minKept,
  };
}

// Whether a drawing cuts out whole enough for try-on pictures.
export const cutWhole = (q: CutQuality) =>
  q.share >= TRYON.minShare && q.kept >= TRYON.minKept && q.pieceKept >= TRYON.minPieceKept;

// Where a piece meets the next garment, in the drawing's pixels.
//   topX     centre of the piece's top edge: a top's neck, a bottom's waistband (not the box's centre, which a
//            sleeve held out to one side would move)
//   shoulderY the first row as wide as 60% of the widest: where the sleeves start (an estimate)
export function anchorsOf(p: Piece, w: number) {
  const rows = Math.max(1, Math.round((p.box.y1 - p.box.y0 + 1) * 0.03));
  let lo = w;
  let hi = 0;
  for (let y = p.box.y0; y < p.box.y0 + rows; y++)
    for (let x = p.box.x0; x <= p.box.x1; x++)
      if (p.mask[y * w + x]) {
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
  const width = (y: number) => {
    let a = -1;
    let b = -1;
    for (let x = p.box.x0; x <= p.box.x1; x++)
      if (p.mask[y * w + x]) {
        if (a < 0) a = x;
        b = x;
      }
    return a < 0 ? 0 : b - a + 1;
  };
  let widest = 0;
  for (let y = p.box.y0; y <= p.box.y1; y++) widest = Math.max(widest, width(y));
  let shoulderY = p.box.y0;
  while (shoulderY < p.box.y1 && width(shoulderY) < 0.6 * widest) shoulderY++;
  // Pixel edges, not centres: a piece from x 100 to 199 is centred on 150.
  return { topX: (lo + hi + 1) / 2, shoulderY, height: p.box.y1 - p.box.y0 + 1 };
}

export type Group = keyof typeof TRYON.frames;
export type Placed = {
  pxPerCm: number;
  frame: [number, number];
  anchor: string;
  centerX: number;
  shoulderY: number | null;
  waistY: number | null;
  hemY: number;
  bbox: Box;
  // A white garment's picture has a shadow hugging it (ml/shadow.ts), so it shows on the app's white card.
  shadow: boolean;
  problems: string[];
};

// Writes one piece as a transparent PNG at `lengthCm` (its length top to hem) × pxPerCm, in its group's frame.
export async function placePiece(
  cut: Cut,
  p: Piece,
  group: Group,
  gender: 'women' | 'men',
  lengthCm: number,
  out: string,
): Promise<Placed> {
  const { w } = cut;
  const bw = p.box.x1 - p.box.x0 + 1;
  const bh = p.box.y1 - p.box.y0 + 1;
  // The piece alone on transparent, its edge softened by 1 px.
  const rgba = Buffer.alloc(bw * bh * 4);
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const i = (p.box.y0 + y) * w + p.box.x0 + x;
      const o = (y * bw + x) * 4;
      rgba[o] = cut.rgb[i * 3] as number;
      rgba[o + 1] = cut.rgb[i * 3 + 1] as number;
      rgba[o + 2] = cut.rgb[i * 3 + 2] as number;
      rgba[o + 3] = p.mask[i] ? 255 : 0;
    }
  const alpha = await sharp(rgba, { raw: { width: bw, height: bh, channels: 4 } })
    .extractChannel(3)
    .blur(0.6)
    .raw()
    .toBuffer();
  for (let k = 0; k < bw * bh; k++) rgba[k * 4 + 3] = Math.min(rgba[k * 4 + 3] as number, alpha[k] as number);

  const a = anchorsOf(p, w);
  const scale = (lengthCm * TRYON.pxPerCm) / a.height;
  const sw = Math.max(1, Math.round(bw * scale));
  const sh = Math.max(1, Math.round(bh * scale));
  const frame = TRYON.frames[group];
  const [W, H] = frame[gender] as [number, number];
  const left = Math.round(W / 2 - (a.topX - p.box.x0) * scale);
  // A top hangs from its hem line on the frame's bottom edge; a bottom and a dress from their top edge (for a dress
  // the garment's top, not the shoulder line, so a high collar is not cut off).
  const top = frame.anchor === 'hem-bottom' ? H - sh : 0;
  const problems: string[] = [];
  if (left < 0 || left + sw > W) problems.push('over_frame_width');
  if (top < 0 || top + sh > H) problems.push('over_frame_height');
  const resized = await sharp(rgba, { raw: { width: bw, height: bh, channels: 4 } })
    .resize(sw, sh, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
  // Crop what spills over the frame (and say so), so the anchor still holds.
  const cx = Math.max(0, -left);
  const cy = Math.max(0, -top);
  const vis = await sharp(resized)
    .extract({
      left: cx,
      top: cy,
      width: Math.min(sw - cx, W - Math.max(0, left)),
      height: Math.min(sh - cy, H - Math.max(0, top)),
    })
    .png()
    .toBuffer();
  const placed = await sharp({
    create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: vis, left: Math.max(0, left), top: Math.max(0, top) }])
    .png()
    .toBuffer();
  const shadow = isWhiteGarment(rgba, bw * bh);
  writeFileSync(out, shadow ? await withShadow(placed, 0) : placed);
  const y = (v: number) => Math.round(top + (v - p.box.y0) * scale);
  return {
    pxPerCm: TRYON.pxPerCm,
    frame: [W, H],
    anchor: frame.anchor,
    centerX: Math.round(W / 2),
    shoulderY: group === 'bottom' ? null : y(a.shoulderY),
    waistY: group === 'bottom' ? Math.max(0, top) : null,
    hemY: Math.min(H, top + sh) - 1, // the last row of the garment
    bbox: {
      x0: Math.max(0, left),
      y0: Math.max(0, top),
      x1: Math.min(W, left + sw) - 1,
      y1: Math.min(H, top + sh) - 1,
    },
    shadow,
    problems,
  };
}

// The garment's length in cm when the size chart gives none (TRYON.defaultLengths), by its title and slot.
// `box`: the piece as drawn, for a bottom whose title does not say how long it is.
export function defaultLength(title: string, slot: string, gender: 'women' | 'men', box?: Box): number {
  const t = title.toLowerCase();
  const hit = TRYON.defaultLengths.find((d) => (!d.slot || d.slot.split('|').includes(slot)) && d.re.test(t));
  if (hit?.byShape && box) {
    const ratio = (box.y1 - box.y0) / Math.max(1, box.x1 - box.x0);
    const shape = TRYON.bottomByShape.find((b) => ratio < b.below);
    if (shape) return shape[gender];
  }
  return (hit ?? { women: 60, men: 70 })[gender];
}
