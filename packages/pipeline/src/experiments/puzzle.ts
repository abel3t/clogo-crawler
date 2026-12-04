// Offline experiment: measures a template match only; never opens a page or submits a captcha.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

type ImageInput = string | Buffer;
export type PuzzleMatch = {
  x: number;
  y: number;
  width: number;
  height: number;
  backgroundWidth: number;
  backgroundHeight: number;
  score: number;
  // A second, spatially separate match exposes ambiguity; neither metric is a probability.
  margin: number;
};

const decode = (input: ImageInput) =>
  sharp(input, { limitInputPixels: 1_000_000 })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

const grey = (data: Buffer, index: number) =>
  0.299 * (data[index * 4] as number) +
  0.587 * (data[index * 4 + 1] as number) +
  0.114 * (data[index * 4 + 2] as number);

export async function matchPuzzle(background: ImageInput, piece: ImageInput): Promise<PuzzleMatch | null> {
  const [bg, part] = await Promise.all([decode(background), decode(piece)]);
  const { width: bw, height: bh } = bg.info;
  const { width: pw, height: ph } = part.info;
  if (pw > bw || ph > bh) throw new Error('Mảnh ghép lớn hơn ảnh nền.');
  if (!part.data.some((v, i) => i % 4 === 3 && v < 128))
    throw new Error('Bản thử cần mảnh ghép PNG có nền trong suốt.');

  const opaque = (x: number, y: number) => (part.data[(y * pw + x) * 4 + 3] as number) >= 250;
  const interior: { x: number; y: number; value: number }[] = [];
  for (let y = 2; y < ph - 2; y++) {
    for (let x = 2; x < pw - 2; x++) {
      // Exclude the outline: the movable piece and its destination have different border treatments.
      let inside = true;
      for (let dy = -2; dy <= 2 && inside; dy++)
        for (let dx = -2; dx <= 2; dx++) if (!opaque(x + dx, y + dy)) inside = false;
      if (inside) interior.push({ x, y, value: grey(part.data, y * pw + x) });
    }
  }
  if (interior.length < 16) return null;
  const step = Math.ceil(interior.length / 256);
  const points = interior.filter((_, i) => i % step === 0);
  const count = points.length;
  const mean = points.reduce((sum, p) => sum + p.value, 0) / count;
  const template = points.map((p) => ({ ...p, value: p.value - mean }));
  const energy = template.reduce((sum, p) => sum + p.value * p.value, 0);
  if (energy < count) return null;

  const bgGrey = Float32Array.from({ length: bw * bh }, (_, i) => grey(bg.data, i));
  const cols = bw - pw + 1;
  const rows = bh - ph + 1;
  if (cols * rows * count > 100_000_000) throw new Error('Ảnh quá lớn cho bản thử; hãy giảm cùng tỷ lệ hai ảnh.');
  const scores = new Float64Array(cols * rows).fill(-1);
  let best = -1;
  let bx = 0;
  let by = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sum = 0;
      let squares = 0;
      let cross = 0;
      for (const p of template) {
        const value = bgGrey[(y + p.y) * bw + x + p.x] as number;
        sum += value;
        squares += value * value;
        cross += value * p.value;
      }
      const variance = squares - (sum * sum) / count;
      if (variance < count) continue;
      // Normalized correlation tolerates the darkening used to mark the destination.
      const score = Math.max(-1, Math.min(1, cross / Math.sqrt(energy * variance)));
      scores[y * cols + x] = score;
      if (score > best) {
        best = score;
        bx = x;
        by = y;
      }
    }
  }
  if (best === -1) return null;
  let second = -1;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      if (Math.abs(x - bx) >= pw / 2 || Math.abs(y - by) >= ph / 2)
        second = Math.max(second, scores[y * cols + x] as number);
  return {
    x: bx,
    y: by,
    width: pw,
    height: ph,
    backgroundWidth: bw,
    backgroundHeight: bh,
    score: best,
    margin: best - second,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [background, piece] = process.argv.slice(2);
  if (!background || !piece) {
    console.error('Dùng: node --import tsx packages/pipeline/src/experiments/puzzle.ts <ảnh-nền> <mảnh-ghép.png>');
    process.exitCode = 1;
  } else {
    const start = performance.now();
    try {
      const match = await matchPuzzle(background, piece);
      console.log(JSON.stringify({ match, elapsedMs: Math.round(performance.now() - start) }, null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
