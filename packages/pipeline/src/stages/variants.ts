// Colour variants (render-v4, decided 29/11): every colour in stock gets its own picture, as cheaply as the picture
// allows. The product's drawing (render.ts) is the base; then per colour, from the shop's photo of that colour:
//   plain       recoloured on this machine (ml/recolor.ts), no tokens
//   two-tone    a contrast collar, cuffs or trim: the AI redraws the base in that colour's colours, up to a few
//               colours in one image (a layout), cropped here; a cell that fails is redrawn alone
//   pattern     checks, stripes, a print that differs per colour: drawn from its own photo, like the base
// A recolour the checks reject goes to the layout too. The colour always comes from the photo: shop names lie
// ("TÍM" was raspberry, "XANH COBAN" navy).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { dataPath, RENDER } from '../config.ts';
import { type Look, look } from '../ml/fidelity.ts';
import { isPlain } from '../ml/recolor.ts';
import { backgroundMask, cutout, type Segmenter, stat } from '../ml/segment.ts';
import type { Siglip } from '../ml/siglip.ts';
import type { Category, Variant } from '../types.ts';
import { sha } from '../util.ts';
import { download } from './images.ts';

export type VariantKind = 'plain' | 'two-tone' | 'pattern';
export type VariantPhoto = {
  key: string;
  name: string;
  file: string; // the shop's photo of this colour
  cut: string; // its garment on transparent
  cutJpg: string;
  look: Look;
  kind: VariantKind;
  person: boolean; // worn: its colour measure is rough (light, skin, jewellery)
  front: boolean; // facing the camera and large enough to draw from (a pattern needs that)
};

// The colours worth a picture: in stock (unknown counts as in stock), with a photo, one per photo.
export function variantsToDraw(variants: Variant[]): Variant[] {
  const seen = new Set<string>();
  const out: Variant[] = [];
  for (const v of variants) {
    if (!v.image || v.stock === 0 || seen.has(v.image)) continue;
    seen.add(v.image);
    out.push(v);
  }
  return out.slice(0, RENDER.variantsMax);
}

export function kindOf(l: Look, name: string, person = false): VariantKind {
  if (isPlain(l, name, person ? 0.1 : 0.03)) return 'plain';
  return l.detail > RENDER.plainDetailMax ? 'pattern' : 'two-tone';
}

// Downloads and measures each colour's photo. Left out: a photo that is the same file as another colour's (shops
// reuse one photo), a collage of several colours, one where too little of the garment shows.
export async function variantPhotos(
  m: { siglip: Siglip; segment: Segmenter },
  itemId: string,
  category: Category,
  variants: Variant[],
): Promise<VariantPhoto[]> {
  const dir = dataPath('images', itemId);
  const out: VariantPhoto[] = [];
  const files = new Set<string>();
  for (const v of variantsToDraw(variants)) {
    const file = join(dir, `c-${v.key}.jpg`);
    if (!(await download(v.image as string, file))) continue;
    const bytes = sha(readFileSync(file).toString('base64'));
    if (files.has(bytes)) continue;
    files.add(bytes);
    const [one] = await m.siglip.classify(await m.siglip.image(file), [
      category === 'set' ? 'a photo of one matching outfit set, a top and a bottom' : 'a photo of one single garment',
      'a photo of two or more garments side by side',
      'a collage of several photos with different colors',
    ]);
    if ((one as number) < 0.5) continue;
    const parts = await m.segment(file);
    const cut = join(dir, `c-${v.key}.cut.png`);
    const cutJpg = join(dir, `c-${v.key}.cut.jpg`);
    if (!(await cutout(parts, category, file, cut))) continue;
    await cutout(parts, category, file, cutJpg);
    const l = await look(cut);
    const s = stat(parts, category);
    out.push({
      key: v.key,
      name: v.name,
      file,
      cut,
      cutJpg,
      look: l,
      kind: kindOf(l, v.name, s.person),
      person: s.person,
      front: l.shape.symmetry >= RENDER.frontSymmetryMin && s.target >= RENDER.minCoverage,
    });
  }
  return out;
}

// Images the drawing tool makes, and how a layout splits one into equal cells.
export type Layout = { w: number; h: number; rows: number; cols: number };
export const LAYOUTS: Layout[] = [
  { w: 1536, h: 1024, rows: 1, cols: 2 },
  { w: 1536, h: 1024, rows: 1, cols: 3 },
  { w: 1024, h: 1536, rows: 2, cols: 2 },
  { w: 1536, h: 1024, rows: 1, cols: 4 },
  { w: 1536, h: 1024, rows: 1, cols: 5 },
];
const cells = (l: Layout) => l.rows * l.cols;

// How much a garment of this aspect (width / height) is enlarged from a cell of `l` to the card. The model leaves
// ~7% margin in a cell (measured on the 2×2 T-shirt grid: 475 px wide in a 512 px cell).
export function cardScale(aspect: number, l: Layout): number {
  const cw = (l.w / l.cols) * 0.93;
  const ch = (l.h / l.rows) * 0.93;
  const gw = Math.min(cw, ch * aspect);
  const gh = gw / aspect;
  const { w, h, fill } = RENDER.canvas;
  return Math.min((w * fill) / gw, (h * fill) / gh);
}

// The layout for exactly `count` colours of a garment of this aspect that is enlarged least, or none within
// layoutScaleMax.
export function layoutFor(aspect: number, count: number): Layout | null {
  const fit = LAYOUTS.filter((l) => cells(l) === count && cardScale(aspect, l) <= RENDER.layoutScaleMax);
  return fit.sort((a, b) => cardScale(aspect, a) - cardScale(aspect, b))[0] ?? null;
}

// Colours split into as few images as the garment's shape allows, spread evenly (9 colours at 4 a picture: 3+3+3,
// not 4+4+1, so each cell is as large as it can be). Groups of one are drawn alone.
export function groupsFor(aspect: number, n: number): number[] {
  const most = Math.max(1, ...LAYOUTS.filter((l) => layoutFor(aspect, cells(l))).map(cells));
  const g = Math.ceil(n / most);
  const sizes = Array.from({ length: g }, (_, i) => Math.floor(n / g) + (i < n % g ? 1 : 0));
  // A size with no layout of its own (a wide garment fits 2×2 but not 1×3) is split into ones.
  return sizes.flatMap((s) => (s === 1 || layoutFor(aspect, s) ? [s] : Array<number>(s).fill(1)));
}

const POSITIONS: Record<string, string[]> = {
  '1x2': ['left', 'right'],
  '1x3': ['left', 'middle', 'right'],
  '2x2': ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
  '1x4': ['first from the left', 'second', 'third', 'fourth'],
  '1x5': ['first from the left', 'second', 'third', 'fourth', 'fifth'],
};

// Image 1 is the product's drawing; images 2… are the shop's photos of the colours to draw, in cell order.
export function layoutPrompt(l: Layout, names: string[]): string {
  const at = POSITIONS[`${l.rows}x${l.cols}`] as string[];
  const orient = l.w > l.h ? 'landscape' : 'portrait';
  return `Call the built-in image_gen tool exactly once to draw ONE ${orient} image (${l.w}x${l.h}). Then reply with only
the word: done. Do not run any command, do not read or write any file.

Image 1 is our catalog drawing of a garment. Images 2 to ${names.length + 1} are the shop's photos of the same garment
in other color variants (${names.map((n, i) => `${i + 2} "${n}"`).join(', ')}). A variant may have more than one color
(a contrast collar, cuffs, trim): copy every color of that variant and where it sits. The photos may show it worn by a
person, with jewellery or a watermark: ignore all of that, draw only the garment.
Lay the image out as ${l.rows} row${l.rows > 1 ? 's' : ''} of ${l.cols} equal cells with wide, even gaps, one variant per
cell: ${names.map((_, i) => `${at[i]} image ${i + 2}`).join(', ')}. In every cell the garment is image 1 redrawn
exactly (same shape, proportions, flat-lay framing, neckline, sleeves, hem, fabric, same size and position in its cell,
as large as the cell allows without touching its edges); only its colors change, matched exactly to that photo (no
brightening, no hue shift). One plain neutral background across the whole image that contrasts with every variant,
very soft contact shadows, no lines between cells, no text, no person.`;
}

// One colour redrawn alone from the product's drawing (a cell that failed, or a group of one).
// `background`: the colour to draw it on (backgroundFor the variant's colour).
export function recolourPrompt(name: string, background = '#ebebeb'): string {
  return `Call the built-in image_gen tool exactly once to draw ONE portrait image (1024x1536). Then reply with only
the word: done. Do not run any command, do not read or write any file.

Image 1 is our catalog drawing of a garment; image 2 is the shop's photo of the same garment in the color variant
"${name}" (it may be worn by a person, with jewellery or a watermark: ignore those). Redraw image 1 with every color of
image 2 in the same places (body, collar, cuffs, trim). Keep everything else identical to image 1: shape, proportions,
flat-lay framing, neckline, sleeves, hem, fabric, light and shadow. Color exactly as in image 2, no brightening, no hue
shift. Plain ${background} background, very soft contact shadow, photorealistic, sharp. No text, no person.`;
}

// The cells of a layout drawing, each saved as its own PNG. A cell whose garment runs into its edge was not drawn
// inside it (the model moved or overlapped the garments): null, and that colour is redrawn alone.
export async function cropCells(raw: string, l: Layout, prefix: string): Promise<(string | null)[]> {
  const meta = await sharp(raw).metadata();
  const cw = Math.floor((meta.width as number) / l.cols);
  const ch = Math.floor((meta.height as number) / l.rows);
  const out: (string | null)[] = [];
  for (let r = 0; r < l.rows; r++)
    for (let c = 0; c < l.cols; c++) {
      const file = `${prefix}-${r * l.cols + c}.png`;
      await sharp(raw)
        .extract({ left: c * cw, top: r * ch, width: cw, height: ch })
        .png()
        .toFile(file);
      const bg = await backgroundMask(file, 10);
      let edge = 0;
      let all = 0;
      for (let i = 0; i < bg.w * bg.h; i++) {
        if (!bg.garment[i]) continue;
        all++;
        const x = i % bg.w;
        const y = (i - x) / bg.w;
        if (x < 2 || y < 2 || x >= bg.w - 2 || y >= bg.h - 2) edge++;
      }
      out.push(bg.plain && all > 0.05 * bg.w * bg.h && edge < 0.002 * all ? file : null);
    }
  return out;
}

// The garment's width / height in a drawing on a plain background.
export async function aspectOf(raw: string): Promise<number> {
  const { garment, w, h } = await backgroundMask(raw, 10);
  let [x0, y0, x1, y1] = [w, h, 0, 0];
  for (let i = 0; i < w * h; i++) {
    if (!garment[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  return x1 > x0 && y1 > y0 ? (x1 - x0 + 1) / (y1 - y0 + 1) : 0.75;
}
