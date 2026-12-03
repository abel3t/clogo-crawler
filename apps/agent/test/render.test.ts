import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LeasedTask } from '@clogo-crawler/protocol';
import { describe, expect, it } from 'vitest';
import { renderExecutor } from '../src/executors/render.ts';
import type { Pipeline, RenderOut } from '../src/pipeline.ts';

// A pipeline that draws by writing files where the real one does: renders/<itemId>/ holds the finished pictures, the
// raw drawings and the scratch work (a log, a draft).
function fakePipeline(dataDir: string, opts: { ok: boolean; left: string[] }) {
  const asked: { ai?: boolean }[] = [];
  const write = (rel: string) => {
    const f = join(dataDir, rel);
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, rel);
    return f;
  };
  const drawing = (color: string): RenderOut => ({
    color,
    file: write(`renders/1729/${color || '_'}-render-v3.webp`),
    raw: write(`renders/1729/${color || '_'}/drawing.png`),
    ok: opts.ok,
  });
  const p = {
    dataDir,
    async renderProduct(_m: unknown, _e: unknown, _d: unknown, _h: string[], o?: { ai?: boolean }) {
      asked.push(o ?? {});
      write('renders/1729/_/codex.log');
      write('renders/1729/_-render-v3.grey.jpg');
      const base = drawing('');
      return { base, colours: opts.ok ? [drawing('hồng phấn')] : [], left: opts.left };
    },
  } as unknown as Pipeline;
  return { p, asked };
}

// The inputs an earlier step handed over: the page and the cutouts.
function inputs(dataDir: string, dir: string) {
  const page = join(dir, 'page.json');
  writeFileSync(page, JSON.stringify({ itemId: '1729', title: 'Áo', images: [], variants: [] }));
  mkdirSync(join(dataDir, 'images', '1729'), { recursive: true });
  writeFileSync(join(dataDir, 'images', '1729', 'g1.cut.png'), 'x');
  const tgz = join(dir, 'images.tgz');
  spawnSync('tar', ['-czf', tgz, '-C', dataDir, 'images/1729']);
  const json = join(dir, 'images.json');
  writeFileSync(json, JSON.stringify({ category: 'top', photos: [], clean: false, reasons: [] }));
  return { 'page.json': page, 'images.tgz': tgz, 'images.json': json };
}

const task = (colours?: string) => ({ input: colours ? { colours } : {} }) as unknown as LeasedTask;

// A pipeline whose Codex gave back no picture, saying `said`.
function failingPipeline(dataDir: string, said: string) {
  return {
    dataDir,
    async renderProduct() {
      throw new Error(`codex drew nothing: ${said}`);
    },
  } as unknown as Pipeline;
}

describe('bước vẽ', () => {
  it.each([
    ['You have hit your usage limit', 'quota'],
    ['ERROR: Reconnecting... 5/5 | ERROR: workspace routing discovery failed', 'network'],
    ['stream disconnected', 'network'],
    ['the model refused to draw', 'error'],
  ])('Codex không trả ảnh (%s): việc hỏng (%s) để vẽ lại sau, không đưa món đi xem xét', async (said, reason) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const dir = mkdtempSync(join(tmpdir(), 'task-'));
    const run = renderExecutor(
      failingPipeline(dataDir, said),
      async () => ({}) as never,
    )({
      task: task('plain'),
      dir,
      inputs: inputs(dataDir, dir),
      signal: new AbortController().signal,
      log: () => {},
    });
    await expect(run).rejects.toMatchObject({ reason });
  });

  it("trước khi có người dùng ('plain'): AI chỉ vẽ màu chính; màu còn lại báo về; chỉ tải lên ảnh thành phẩm và ảnh thô", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const dir = mkdtempSync(join(tmpdir(), 'task-'));
    const { p, asked } = fakePipeline(dataDir, { ok: true, left: ['hoa-nhi'] });
    const out = await renderExecutor(
      p,
      async () => ({}) as never,
    )({
      task: task('plain'),
      dir,
      inputs: inputs(dataDir, dir),
      signal: new AbortController().signal,
      log: () => {},
    });
    expect(asked).toEqual([{ ai: false }]);
    expect(out.result).toEqual({ ok: true, left: ['hoa-nhi'] });
    expect(Object.keys(out.files ?? {}).sort()).toEqual([
      'drawings.tgz',
      'render.json',
      'render/default.webp',
      'render/hong-phan.webp',
    ]);
    const packed = spawnSync('tar', ['-tzf', out.files?.['drawings.tgz'] as string], { encoding: 'utf8' }).stdout;
    // macOS's tar lists names decomposed (NFD).
    expect(packed.normalize('NFC').trim().split('\n').sort()).toEqual([
      'renders/1729/_/drawing.png',
      'renders/1729/hồng phấn/drawing.png',
    ]);
    // The pipeline's own folders are cleared; the uploads are read from the task's folder.
    expect(existsSync(join(dataDir, 'renders', '1729'))).toBe(false);
    expect(existsSync(join(dataDir, 'images', '1729'))).toBe(false);
    for (const f of Object.values(out.files ?? {})) expect(existsSync(f)).toBe(true);
  });

  it("sau khi có người dùng ('all', hoặc không nói): vẽ đủ màu; vẽ hỏng thì gửi cả thư mục cho người xem", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const dir = mkdtempSync(join(tmpdir(), 'task-'));
    const { p, asked } = fakePipeline(dataDir, { ok: false, left: [] });
    const out = await renderExecutor(
      p,
      async () => ({}) as never,
    )({
      task: task(),
      dir,
      inputs: inputs(dataDir, dir),
      signal: new AbortController().signal,
      log: () => {},
    });
    expect(asked).toEqual([{ ai: true }]);
    expect(out.result).toMatchObject({ ok: false, left: [] });
    expect(Object.keys(out.files ?? {}).sort()).toEqual(['render.json', 'review.tgz']);
  });
});
