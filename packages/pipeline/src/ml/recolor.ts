// A plain colour variant made from the product's drawing on this machine, with no tokens: the garment (everything
// not connected to the plain background) gets the variant's colour, measured on the shop's photo of that colour,
// while each pixel keeps its offset from the garment's mean colour, so the folds, seams and shadows stay as drawn.
// Only for plain garments: a contrast collar, a print or a pattern goes to the AI (render.ts). Tested 29/11 on plain
// tees: as good as an AI redraw; a dark drawing turned light comes out flat (it has no shading to keep), so the caller
// does not ask for that.
import sharp from 'sharp';
import { RENDER } from '../config.ts';
import { deltaE, fromLab, type Lab, type Look, rgbHex, toLab } from './fidelity.ts';
import { backgroundMask } from './segment.ts';

// Shading is not another colour: lightness counts half when telling the garment's colours apart.
const spread = (a: Lab, b: Lab) => Math.hypot((a[0] - b[0]) / 2, a[1] - b[1], a[2] - b[2]);

// Words in a variant's name that mean more than one colour or a pattern ("Đen Cổ Đỏ", "Kẻ Xanh", "Hoa Nhí").
const NOT_PLAIN =
  /phối|viền|cổ\s|tay\s|nẹp|kẻ|sọc|caro|hoa|chấm|bi\b|in\s|hình|họa tiết|hoạ tiết|loang|rằn|ombre|2 màu|hai màu/i;

// One colour: every colour the garment shows on at least `minShare` of it is that colour in more or less light, and
// the fabric has no fine detail (a print, checks, stripes). A collar of another colour is ~5% of a T-shirt; on a photo
// of it worn, a necklace, hair or skin at the edges take a few percent too, so the caller passes 10% there.
export function isPlain(look: Look, name = '', minShare = 0.03): boolean {
  const main = look.palette[0];
  if (!main || NOT_PLAIN.test(name)) return false;
  return (
    look.detail <= RENDER.plainDetailMax &&
    look.palette.every((c) => c.share < minShare || spread(c.lab, main.lab) <= RENDER.plainSpread)
  );
}

// The garment's main colour, weighted over the shades of it (palette entries close to the main one).
export function mainColour(look: Look): Lab {
  const main = look.palette[0]?.lab ?? [50, 0, 0];
  const near = look.palette.filter((c) => spread(c.lab, main) <= RENDER.plainSpread);
  const total = near.reduce((s, c) => s + c.share, 0) || 1;
  return [0, 1, 2].map((k) => near.reduce((s, c) => s + c.lab[k as 0 | 1 | 2] * c.share, 0) / total) as Lab;
}

// The plain neutral background for a garment of main colour `garment`: `backgroundGap` L away from it, so neither its
// shading (a light garment's) nor its highlights (a dark one's) reach the background's colour, where the cut and the
// recolour's mask would take them for background. Light garments go on a mid or dark grey, the others on light grey.
export function backgroundFor(garment: Lab): [number, number, number] {
  const l =
    garment[0] >= RENDER.lightGarmentL
      ? Math.max(20, garment[0] - RENDER.backgroundGap)
      : Math.min(94, Math.max(garment[0] + RENDER.backgroundGap, 90));
  return fromLab([l, 0, 0]).rgb;
}

// Whether a drawing of colour `from` can be recoloured to `to`: not much lighter (a dark drawing has no shading).
export const recolorable = (from: Lab, to: Lab) => to[0] - from[0] <= RENDER.recolorLighterMax;

// Writes `raw` (a drawing on a plain background) with its garment in `target`. The background is kept, shadow and
// all, unless the new colour would come close to it; then it is moved to the garment's own (backgroundFor). Returns
// the share of garment pixels whose colour fell outside sRGB (clamped), which the caller checks; null when the
// background is not plain (no clean mask).
export async function recolor(
  raw: string,
  target: Lab,
  out: string,
): Promise<{ clipped: number; background: string } | null> {
  const { garment, w, h, plain } = await backgroundMask(raw, 10);
  if (!plain) return null;
  const { data } = await sharp(raw).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (i: number) => toLab(data[i * 3] as number, data[i * 3 + 1] as number, data[i * 3 + 2] as number);

  // The rim (within 2 px of the background) is part background, from anti-aliasing: left out of the mean, and blended.
  const rim = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!garment[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    for (let dy = -2; dy <= 2 && !rim[i]; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx;
        const Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h && !garment[Y * w + X]) {
          rim[i] = 1;
          break;
        }
      }
  }
  const mean: Lab = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!garment[i] || rim[i]) continue;
    const l = at(i);
    mean[0] += l[0];
    mean[1] += l[1];
    mean[2] += l[2];
    n++;
  }
  if (!n) return null;
  for (const k of [0, 1, 2] as const) mean[k] /= n;

  const border: number[][] = [[], [], []];
  for (let i = 0; i < w * h; i++)
    if (!garment[i] && (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1))
      for (const c of [0, 1, 2]) border[c]?.push(data[i * 3 + c] as number);
  const oldBg = border.map((v) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] as number);
  const melts = deltaE(target, toLab(oldBg[0] as number, oldBg[1] as number, oldBg[2] as number)) < RENDER.minContrast;
  const newBg = melts ? backgroundFor(target) : oldBg;
  const shift = [0, 1, 2].map((c) => (newBg[c] as number) - (oldBg[c] as number));
  const oldBgLab = toLab(oldBg[0] as number, oldBg[1] as number, oldBg[2] as number);

  const px = Buffer.alloc(w * h * 3);
  let clipped = 0;
  for (let i = 0; i < w * h; i++) {
    if (!garment[i]) {
      for (const c of [0, 1, 2])
        px[i * 3 + c] = Math.max(0, Math.min(255, (data[i * 3 + c] as number) + (shift[c] as number)));
      continue;
    }
    const l = at(i);
    const lab: Lab = [
      Math.max(0, Math.min(100, target[0] + l[0] - mean[0])),
      target[1] + (l[1] - mean[1]) / 2,
      target[2] + (l[2] - mean[2]) / 2,
    ];
    const { rgb, clipped: c } = fromLab(lab);
    if (c && !rim[i]) clipped++;
    // How much of a rim pixel is garment: its distance from the old background against the garment's.
    const a = rim[i] ? Math.min(1, deltaE(l, oldBgLab) / Math.max(1, deltaE(mean, oldBgLab))) : 1;
    for (const k of [0, 1, 2] as const) px[i * 3 + k] = Math.round((newBg[k] as number) * (1 - a) + rgb[k] * a);
  }
  await sharp(px, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toFile(out);
  return { clipped: clipped / n, background: rgbHex(newBg) };
}
