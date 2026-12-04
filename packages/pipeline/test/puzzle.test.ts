import assert from 'node:assert/strict';
import sharp from 'sharp';
import { describe, it } from 'vitest';
import { matchPuzzle } from '../src/experiments/puzzle.ts';

async function sample(gain = 1, targets = [{ x: 56, y: 29 }], flat = false) {
  const width = 96;
  const height = 64;
  const pw = 25;
  const ph = 23;
  let seed = 183;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return 40 + (seed % 160);
  };
  const bg = Buffer.alloc(width * height * 3);
  for (let i = 0; i < bg.length; i++) bg[i] = noise();
  const piece = Buffer.alloc(pw * ph * 4);
  for (let y = 2; y < ph - 2; y++) {
    for (let x = 2; x < pw - 2; x++) {
      if (y < 6 && (x < 8 || x > 16)) continue;
      const p = (y * pw + x) * 4;
      for (let c = 0; c < 3; c++) {
        const value = flat ? 100 : noise();
        piece[p + c] = value;
        for (const target of targets) bg[((target.y + y) * width + target.x + x) * 3 + c] = value * gain + 15;
      }
      piece[p + 3] = 255;
    }
  }
  return {
    background: await sharp(bg, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer(),
    piece: await sharp(piece, { raw: { width: pw, height: ph, channels: 4 } })
      .png()
      .toBuffer(),
  };
}

describe('offline puzzle experiment', () => {
  it('finds a darkened destination and keeps the transparent canvas offset', async () => {
    const { background, piece } = await sample(0.45);
    const result = await matchPuzzle(background, piece);
    assert.ok(result);
    assert.deepEqual([result.x, result.y], [56, 29]);
    assert.ok(result.score > 0.99);
    assert.ok(result.margin > 0.4);
  });

  it('searches the final possible row and column', async () => {
    const { background, piece } = await sample(1, [{ x: 71, y: 41 }]);
    const result = await matchPuzzle(background, piece);
    assert.ok(result);
    assert.deepEqual([result.x, result.y], [71, 41]);
  });

  it('reports equal competing matches as ambiguous', async () => {
    const { background, piece } = await sample(1, [
      { x: 5, y: 10 },
      { x: 56, y: 29 },
    ]);
    const result = await matchPuzzle(background, piece);
    assert.ok(result);
    assert.ok(Math.abs(result.margin) < 1e-9);
  });

  it('does not invent a match for a featureless piece or background', async () => {
    const flatPiece = await sample(1, [{ x: 56, y: 29 }], true);
    assert.equal(await matchPuzzle(flatPiece.background, flatPiece.piece), null);
    const { piece } = await sample();
    const blank = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#888' } })
      .png()
      .toBuffer();
    assert.equal(await matchPuzzle(blank, piece), null);
  });

  it('rejects a screenshot without a transparent piece and oversized templates', async () => {
    const { background, piece } = await sample();
    const opaque = await sharp(piece).removeAlpha().png().toBuffer();
    await assert.rejects(matchPuzzle(background, opaque), /PNG/);
    await assert.rejects(matchPuzzle(piece, background), /lớn hơn/);
  });
});
