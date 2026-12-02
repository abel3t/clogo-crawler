// Watermarks and shop text on a garment, found with macOS Vision OCR (ml/ocr.swift, compiled once into data/bin).
// A seller's photo with text over the garment is never shown as is; it goes to the redraw, which removes it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { dataPath } from '../config.ts';

const SRC = fileURLToPath(new URL('./ocr.swift', import.meta.url));
// The app's bundle carries it built (apps/agent/scripts/bundle.mjs), next to the bundled code: a friend's Mac has no
// Swift compiler.
const BUILT = fileURLToPath(new URL('./ocr', import.meta.url));

export type TextBox = { x: number; y: number; w: number; h: number; confidence: number; text: string };

function binary(): string {
  if (!existsSync(SRC) && existsSync(BUILT)) return BUILT;
  const bin = dataPath('bin', 'ocr');
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(SRC).mtimeMs) {
    mkdirSync(dataPath('bin'), { recursive: true });
    const r = spawnSync('swiftc', ['-O', SRC, '-o', bin], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`swiftc: ${r.stderr.slice(0, 300)}`);
  }
  return bin;
}

export function readText(files: string[]): Map<string, TextBox[]> {
  const out = new Map<string, TextBox[]>();
  if (!files.length) return out;
  const r = spawnSync(binary(), files, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const j = JSON.parse(line) as { file: string; boxes: [number, number, number, number, number, string][] };
    out.set(
      j.file,
      j.boxes.map(([x, y, w, h, confidence, text]) => ({ x, y, w, h, confidence, text })),
    );
  }
  return out;
}

// Text printed on the fabric (boxes lying almost wholly on the garment), top to bottom, for the drawing prompt: the
// model copies small print badly unless it is told the exact words.
export async function textOnFabric(boxes: TextBox[], maskPng: string): Promise<TextBox[]> {
  const real = boxes.filter((b) => b.confidence >= 0.5 && b.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 2);
  if (!real.length) return [];
  const { data, info } = await sharp(maskPng).greyscale().raw().toBuffer({ resolveWithObject: true });
  const inside = real.filter((b) => {
    let on = 0;
    let total = 0;
    for (
      let y = Math.max(0, Math.floor(b.y * info.height));
      y < Math.min(info.height, Math.ceil((b.y + b.h) * info.height));
      y++
    ) {
      for (
        let x = Math.max(0, Math.floor(b.x * info.width));
        x < Math.min(info.width, Math.ceil((b.x + b.w) * info.width));
        x++
      ) {
        total++;
        if ((data[y * info.width + x] as number) > 127) on++;
      }
    }
    return total > 0 && on / total >= 0.85;
  });
  return inside.sort((a, b) => a.y - b.y || a.x - b.x).map((b) => ({ ...b, text: b.text.trim() }));
}

// Whether the photo carries a watermark over the garment, given the garment mask (white = garment, full frame).
// Text printed on the fabric is a design and stays; text only on the background is dropped by the cutout anyway.
// A watermark is text that straddles the garment's edge (part on the fabric, part on the background), or the same
// words repeated across the photo (a tiled watermark).
export async function hasWatermark(boxes: TextBox[], maskPng: string): Promise<string | null> {
  const real = boxes.filter((b) => b.confidence >= 0.3 && b.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 2);
  if (!real.length) return null;
  // Tiled watermarks are read in pieces ("E Core Store", "ore Store"): two boxes sharing a word of 4+ letters count.
  const words = real.map((b) => new Set(b.text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []));
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      const shared = [...(words[i] as Set<string>)].find((w) => (words[j] as Set<string>).has(w));
      if (shared) return `chữ lặp lại: "${shared}"`;
    }
  }
  const { data, info } = await sharp(maskPng).greyscale().raw().toBuffer({ resolveWithObject: true });
  for (const b of real) {
    const x0 = Math.max(0, Math.floor(b.x * info.width));
    const y0 = Math.max(0, Math.floor(b.y * info.height));
    const x1 = Math.min(info.width, Math.ceil((b.x + b.w) * info.width));
    const y1 = Math.min(info.height, Math.ceil((b.y + b.h) * info.height));
    let on = 0;
    let total = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        total++;
        if ((data[y * info.width + x] as number) > 127) on++;
      }
    }
    const share = total ? on / total : 0;
    if (share > 0.15 && share < 0.85) return `chữ vắt qua mép món đồ: "${b.text}"`;
  }
  return null;
}
