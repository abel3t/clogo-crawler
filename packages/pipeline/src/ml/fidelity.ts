// Copied from faclother-be/tools/clean-images/src/fidelity.ts (same measures on both sides).
// How close a garment picture is to the seller's own photo of it, so that a picture shown in its place (a cutout
// today, maybe a redrawn image later) can't change what the shopper receives. Poses differ between the two, so
// nothing is compared pixel by pixel; each picture is reduced to what a shopper would notice:
//   - colours: the garment's main colours (k-means in CIELAB) and their shares; the gap is in ΔE, where about 2 is
//     barely visible and above 10 reads as another colour,
//   - pattern: how much fine detail the fabric has (mean Laplacian of lightness), which drops when a print, checks
//     or a texture is smoothed away and rises when one is invented.
// Inputs are PNG cutouts: transparent pixels are the background, so white parts of the garment still count.
import sharp from 'sharp';

export type Lab = [number, number, number];

export interface Shape {
  loose: number;
  solidity: number;
  symmetry: number;
}

export interface Look {
  palette: { lab: Lab; share: number }[];
  detail: number;
  shape: Shape;
}

export interface Gap {
  colour: number; // ΔE, weighted over both palettes
  detail: number; // candidate's detail / reference's detail
}

const SIZE = 512; // both pictures are scaled to the same garment size, so pattern detail is comparable
const COLOURS = 4;
const SAMPLE = 6000;

// sRGB (D65) to CIELAB.
export function toLab(r: number, g: number, b: number): Lab {
  const lin = (c: number) => {
    const v = c / 255;
    return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export const deltaE = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// k-means with a deterministic start (lightness quantiles), so the same picture always gives the same palette.
export function palette(pixels: Lab[], k = COLOURS): Look['palette'] {
  const step = Math.max(1, Math.floor(pixels.length / SAMPLE));
  const pts = pixels.filter((_, i) => i % step === 0);
  const sorted = [...pts].sort((a, b) => a[0] - b[0]);
  let centres = Array.from({ length: k }, (_, i) => sorted[Math.floor(((i + 0.5) / k) * sorted.length)] as Lab);
  let owner = new Array<number>(pts.length).fill(0);
  for (let iter = 0; iter < 15; iter++) {
    owner = pts.map((p) =>
      centres.reduce((best, c, j) => (deltaE(p, c) < deltaE(p, centres[best] as Lab) ? j : best), 0),
    );
    centres = centres.map((c, j) => {
      const mine = pts.filter((_, i) => owner[i] === j);
      if (!mine.length) return c;
      return [0, 1, 2].map((d) => mine.reduce((s, p) => s + p[d as 0 | 1 | 2], 0) / mine.length) as Lab;
    });
  }
  return centres
    .map((lab, j) => ({ lab, share: owner.filter((o) => o === j).length / pts.length }))
    .filter((c) => c.share > 0)
    .sort((a, b) => b.share - a.share);
}

export async function look(file: string): Promise<Look> {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .resize(SIZE, SIZE, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const inside = new Uint8Array(w * h);
  const L = new Float32Array(w * h);
  const labs: Lab[] = [];
  for (let i = 0; i < w * h; i++) {
    if ((data[i * 4 + 3] as number) < 128) continue;
    inside[i] = 1;
    const lab = toLab(data[i * 4] as number, data[i * 4 + 1] as number, data[i * 4 + 2] as number);
    L[i] = lab[0];
    labs.push(lab);
  }
  // Only where the whole 3×3 neighbourhood is garment, so the garment's outline doesn't count as pattern.
  let sum = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let full = true;
      for (let dy = -1; dy <= 1 && full; dy++)
        for (let dx = -1; dx <= 1 && full; dx++) full = !!inside[i + dy * w + dx];
      if (!full) continue;
      sum += Math.abs(
        4 * (L[i] as number) -
          (L[i - 1] as number) -
          (L[i + 1] as number) -
          (L[i - w] as number) -
          (L[i + w] as number),
      );
      n++;
    }
  }
  return { palette: palette(labs), detail: n ? sum / n : 0, shape: shape(inside, w, h) };
}

// Whether the outline is that of a whole garment, which colours and pattern can't tell: a cutout with a shoulder
// hidden by hair or a sleeve cut off by an arm has the right fabric and the wrong shape.
//   loose:    share of the garment outside its largest connected piece (a sleeve floating apart)
//   solidity: garment area / its convex hull's area (bites taken out of the outline lower it)
//   symmetry: overlap of the outline with its own mirror image, about the vertical line through its centre
export function shape(inside: Uint8Array, w: number, h: number): Shape {
  const label = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!inside[s] || label[s] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop() as number;
      size++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || !inside[j] || label[j] !== -1) continue;
        label[j] = id;
        stack.push(j);
      }
    }
    sizes.push(size);
  }
  const area = sizes.reduce((a, b) => a + b, 0);
  if (!area) return { loose: 1, solidity: 0, symmetry: 0 };
  const main = sizes.indexOf(Math.max(...sizes));

  // Convex hull (monotone chain) of the main piece, from the leftmost and rightmost pixel of each row.
  const pts: [number, number][] = [];
  let cx = 0;
  for (let y = 0; y < h; y++) {
    let l = -1;
    let r = -1;
    for (let x = 0; x < w; x++) {
      if (label[y * w + x] !== main) continue;
      if (l < 0) l = x;
      r = x;
      cx += x;
    }
    if (l >= 0) pts.push([l, y], [r + 1, y], [l, y + 1], [r + 1, y + 1]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) {
      while (
        out.length >= 2 &&
        cross(out[out.length - 2] as [number, number], out[out.length - 1] as [number, number], p) <= 0
      )
        out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  let hullArea = 0;
  for (let i = 0; i < hull.length; i++) {
    const [x1, y1] = hull[i] as [number, number];
    const [x2, y2] = hull[(i + 1) % hull.length] as [number, number];
    hullArea += x1 * y2 - x2 * y1;
  }
  hullArea = Math.abs(hullArea) / 2;

  const mainSize = sizes[main] as number;
  const mid = cx / mainSize;
  let both = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (label[y * w + x] !== main) continue;
      const mx = Math.round(2 * mid - x);
      if (mx >= 0 && mx < w && label[y * w + mx] === main) both++;
    }
  }
  return { loose: 1 - mainSize / area, solidity: mainSize / hullArea, symmetry: both / mainSize };
}

// Each colour of one palette against the nearest colour of the other, weighted by its share, both ways.
const oneWay = (a: Look['palette'], b: Look['palette']) =>
  a.reduce((s, c) => s + c.share * Math.min(...b.map((d) => deltaE(c.lab, d.lab))), 0);

export function gap(reference: Look, candidate: Look): Gap {
  return {
    colour: (oneWay(reference.palette, candidate.palette) + oneWay(candidate.palette, reference.palette)) / 2,
    detail: reference.detail ? candidate.detail / reference.detail : 1,
  };
}

// Lab back to sRGB (0–255). `clipped`: the colour lies outside sRGB and was clamped (a channel off by more than 2%).
export function fromLab([l, a, b]: Lab): { rgb: [number, number, number]; clipped: boolean } {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const [x, y, z] = [inv(fx) * 0.95047, inv(fy), inv(fz) * 1.08883];
  const lin = [
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.204 * y + 1.057 * z,
  ];
  let clipped = false;
  const rgb = lin.map((v) => {
    if (v < -0.02 || v > 1.02) clipped = true;
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
  }) as [number, number, number];
  return { rgb, clipped };
}

export const rgbHex = (rgb: readonly number[]) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
export const hex = (lab: Lab) => rgbHex(fromLab(lab).rgb);
