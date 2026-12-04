import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { it, vi } from 'vitest';
import { runClaude } from '../src/claude.ts';
import { judgeStyle } from '../src/stages/style.ts';

vi.mock('../src/claude.ts', () => ({ runClaude: vi.fn() }));

it('sends each distinct image in the original three-photo window once, in gallery order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clogo-style-'));
  try {
    const photos = [join(dir, 'front.png'), join(dir, 'copy.png'), join(dir, 'back.png'), join(dir, 'extra.png')] as const;
    for (const [index, color] of [[0, 30], [2, 120], [3, 210]] as const) {
      await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: color, g: color, b: color } } })
        .png()
        .toFile(photos[index]);
    }
    copyFileSync(photos[0], photos[1]);
    vi.mocked(runClaude).mockResolvedValue({ ok: false, output: null, tokens: 0, log: 'offline fixture' });

    await judgeStyle(dir, { title: 'Áo thun', price: null, category: 'top', gender: null, trends: '', photos: [...photos] });

    assert.equal(vi.mocked(runClaude).mock.calls.length, 1);
    const images = vi.mocked(runClaude).mock.calls[0]?.[0].images ?? [];
    const intensities = await Promise.all(images.map(async (image) => (await sharp(image).raw().toBuffer())[0]));
    assert.deepEqual(intensities, [30, 120]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
