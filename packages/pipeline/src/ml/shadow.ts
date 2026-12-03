// A shadow hugging a white garment's outline, for the pictures the app shows on white (the card, the try-on
// pictures): a white or near-white garment melts into a white card without it (04/12). Other colours get none.
import sharp from 'sharp';
import { RENDER } from '../config.ts';
import { type Lab, toLab } from './fidelity.ts';

// Whether a garment reads as white on a white card: the median of its pixels light and nearly colourless. `rgba`:
// the picture with the garment opaque, the rest transparent; every third pixel is plenty.
export function isWhiteGarment(rgba: Buffer, pixels: number): boolean {
  const ls: number[] = [];
  const cs: number[] = [];
  for (let i = 0; i < pixels; i += 3) {
    if ((rgba[i * 4 + 3] as number) < 250) continue;
    const [l, a, b]: Lab = toLab(rgba[i * 4] as number, rgba[i * 4 + 1] as number, rgba[i * 4 + 2] as number);
    ls.push(l);
    cs.push(Math.hypot(a, b));
  }
  if (!ls.length) return false;
  const median = (v: number[]) => v.sort((x, y) => x - y)[Math.floor(v.length / 2)] as number;
  return median(ls) >= RENDER.card.whiteL && median(cs) <= RENDER.card.whiteChroma;
}

// `png` (a garment on transparent) with the shadow layers under it, `pad` px wider on every side for their blur. A
// try-on picture keeps its frame (pad 0): the shadow is clipped at the frame's edge, so no measurement moves.
export async function withShadow(png: Buffer, pad: number): Promise<Buffer> {
  const { data: alpha, info } = await sharp(png).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const gw = info.width;
  const gh = info.height;
  const pw = gw + 2 * pad;
  const ph = gh + 2 * pad;
  // Padded by hand: sharp's extend (and linear) give three channels back for one.
  const padded = Buffer.alloc(pw * ph, 0);
  for (let y = 0; y < gh; y++) alpha.copy(padded, (y + pad) * pw + pad, y * gw, (y + 1) * gw);
  const layers = await Promise.all(
    RENDER.card.shadows.map(async ({ blur, dy, opacity }) => {
      const a = await sharp(padded, { raw: { width: pw, height: ph, channels: 1 } })
        .blur(blur)
        .linear(opacity, 0)
        .extractChannel(0)
        .raw()
        .toBuffer();
      const layer = await sharp({ create: { width: pw, height: ph, channels: 3, background: RENDER.card.shadowRgb } })
        .joinChannel(a, { raw: { width: pw, height: ph, channels: 1 } })
        .png()
        .toBuffer();
      // Moved down by dy, cropped back to the canvas.
      return sharp({ create: { width: pw, height: ph, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: layer, left: 0, top: Math.round(dy) }])
        .png()
        .toBuffer();
    }),
  );
  return sharp({ create: { width: pw, height: ph, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([...layers.map((input) => ({ input, left: 0, top: 0 })), { input: png, left: pad, top: pad }])
    .png()
    .toBuffer();
}

// A try-on picture made before pictures had their shadow, given one when its garment is white (written to `out`).
// Returns whether it was.
export async function shadowFile(src: string, out: string): Promise<boolean> {
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (!isWhiteGarment(data, info.width * info.height)) return false;
  await sharp(await withShadow(await sharp(src).ensureAlpha().png().toBuffer(), 0)).toFile(out);
  return true;
}
